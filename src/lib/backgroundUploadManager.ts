import { useEffect, useState } from "react";
import { ref, uploadBytesResumable, getDownloadURL } from "firebase/storage";
import { storage } from "./firebase";
import { ResourceFile, WPSite } from "../types";

export type ClientUploadStatus =
  | "queued"
  | "uploading"
  | "retrying"
  | "paused_bg"
  | "queued_wp"
  | "uploading_wp"
  | "uploading_cloud_fallback"
  | "completed"
  | "failed"
  | "cancelled";

export interface BackgroundUploadItem {
  id: string;
  userId: string;
  siteId: string;
  siteName: string;
  wpSite: {
    wpUrl: string;
    username: string;
    appPassword: string;
  };
  fileName: string;
  fileSize: number;
  mimeType: string;
  format: ResourceFile["format"];
  chunkSize: number;
  totalChunks: number;
  uploadedChunks: number[];
  uploadedBytes: number;
  progressPct: number;
  speedBps: number;
  etaSeconds: number | null;
  status: ClientUploadStatus;
  sessionId?: string;
  wpUrl?: string;
  storageFallbackUsed?: boolean;
  attachedToResource?: boolean;
  backgroundRequested?: boolean;
  allowCloudFallback?: boolean;
  error?: string;
  errorCode?: string;
  fileBlob?: Blob | null;
  createdAt: number;
  updatedAt: number;
}

export interface BatchUploadSummary {
  items: BackgroundUploadItem[];
  activeCount: number;
  completedCount: number;
  failedCount: number;
  totalBytes: number;
  uploadedBytes: number;
  remainingBytes: number;
  overallPct: number;
  combinedSpeedBps: number;
  etaSeconds: number | null;
  isSlowSpeed: boolean;
  isLargeUpload: boolean;
  backgroundActive: boolean;
  backgroundSyncSupported: boolean;
}

const DB_NAME = "eduauto_bg_uploads";
const STORE_NAME = "uploads";
const DEFAULT_CHUNK_SIZE = 1536 * 1024; // 1.5 MB binary chunks (never hits proxy body limits)
const MAX_CONCURRENT_FILES = 2;

type Listener = (items: BackgroundUploadItem[]) => void;

const listeners = new Set<Listener>();
let itemsState: BackgroundUploadItem[] = [];
const activeFileRunners = new Set<string>();
const inFlightChunkBytes = new Map<string, number>();
const speedSamples: Array<{ ts: number; bytes: number }> = [];
let activeUserId: string | null = null;
let serverPollTimer: ReturnType<typeof setInterval> | null = null;
let swRegistrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;
let lifecycleBound = false;

export function formatBytes(bytes: number): string {
  const b = Math.max(0, Number(bytes) || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatSpeed(bps: number): string {
  if (!bps || bps <= 0) return "Calculating...";
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s left`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins}m ${secs}s left`;
}

function detectFormat(fileName: string): ResourceFile["format"] {
  const ext = fileName.split(".").pop()?.toLowerCase() || "pdf";
  if (["pdf", "docx", "doc", "xlsx", "zip"].includes(ext)) {
    return ext as ResourceFile["format"];
  }
  return "pdf";
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAll(): Promise<BackgroundUploadItem[]> {
  try {
    const db = await openIdb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as BackgroundUploadItem[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

async function idbPut(item: BackgroundUploadItem): Promise<void> {
  try {
    const db = await openIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const req = tx.objectStore(STORE_NAME).put(item);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn("IndexedDB put failed:", err);
  }
}

async function idbDelete(id: string): Promise<void> {
  try {
    const db = await openIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const req = tx.objectStore(STORE_NAME).delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // ignore
  }
}

function emitState(): void {
  const snapshot = [...itemsState].sort((a, b) => b.createdAt - a.createdAt);
  for (const l of listeners) {
    try {
      l(snapshot);
    } catch {
      // ignore listener errors
    }
  }
}

function upsertMemoryItem(item: BackgroundUploadItem, persist = true): void {
  const idx = itemsState.findIndex((x) => x.id === item.id);
  if (idx === -1) {
    itemsState = [item, ...itemsState];
  } else {
    const copy = [...itemsState];
    copy[idx] = item;
    itemsState = copy;
  }
  if (persist) {
    void idbPut(item);
  }
  emitState();
}

function recordSpeedDelta(deltaBytes: number): void {
  if (deltaBytes <= 0) return;
  const now = Date.now();
  speedSamples.push({ ts: now, bytes: deltaBytes });
  const cutoff = now - 4500;
  while (speedSamples.length > 0 && speedSamples[0].ts < cutoff) {
    speedSamples.shift();
  }
}

function getRollingSpeedBps(): number {
  const now = Date.now();
  const cutoff = now - 4500;
  let bytes = 0;
  let oldest = now;
  for (const s of speedSamples) {
    if (s.ts >= cutoff) {
      bytes += s.bytes;
      if (s.ts < oldest) oldest = s.ts;
    }
  }
  const elapsedSec = Math.max(0.5, (now - oldest) / 1000);
  return bytes > 0 ? bytes / elapsedSec : 0;
}

export async function ensureUploadSyncServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return null;
  if (!swRegistrationPromise) {
    swRegistrationPromise = navigator.serviceWorker
      .register("/api/upload-sync-sw.js", { scope: "/api/upload-sessions/" })
      .catch((err) => {
        console.warn("Background upload SW registration skipped:", err);
        return null;
      });
  }
  return swRegistrationPromise;
}

export async function registerBackgroundSyncTag(): Promise<boolean> {
  try {
    const reg = await ensureUploadSyncServiceWorker();
    if (!reg) return false;
    const syncManager = (reg as any).sync;
    if (syncManager && typeof syncManager.register === "function") {
      await syncManager.register("eduauto-bg-upload");
      return true;
    }
  } catch {
    // Background Sync API not supported in this browser
  }
  return false;
}

function bindLifecycleHooks(): void {
  if (lifecycleBound || typeof window === "undefined") return;
  lifecycleBound = true;

  const scheduleBgOnLeave = () => {
    const hasPending = itemsState.some((it) =>
      ["queued", "uploading", "retrying", "paused_bg", "queued_wp", "uploading_wp"].includes(it.status)
    );
    if (hasPending) {
      void registerBackgroundSyncTag();
    }
  };

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      scheduleBgOnLeave();
    } else if (document.visibilityState === "visible" && activeUserId) {
      void syncFromServerAndResume(activeUserId);
    }
  });
  window.addEventListener("pagehide", scheduleBgOnLeave);
  window.addEventListener("online", () => {
    if (activeUserId) {
      void syncFromServerAndResume(activeUserId);
    }
  });
}

function uploadChunkWithProgress(params: {
  sessionId: string;
  chunkIndex: number;
  blob: Blob;
  onProgress: (loadedBytes: number) => void;
}): Promise<{ uploadedBytes: number }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      "PUT",
      `/api/upload-sessions/${encodeURIComponent(params.sessionId)}/chunk/${params.chunkIndex}`
    );
    xhr.timeout = 90_000;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        params.onProgress(ev.loaded);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const json = JSON.parse(xhr.responseText);
          resolve({ uploadedBytes: json?.session?.uploadedBytes ?? params.blob.size });
        } catch {
          resolve({ uploadedBytes: params.blob.size });
        }
      } else {
        let msg = `Chunk upload failed (HTTP ${xhr.status})`;
        try {
          const json = JSON.parse(xhr.responseText);
          if (json?.error) msg = json.error;
        } catch {
          // ignore
        }
        reject(new Error(msg));
      }
    };

    xhr.onerror = () => reject(new Error("Network error while sending chunk"));
    xhr.ontimeout = () => reject(new Error("Chunk upload timed out on slow connection"));
    xhr.onabort = () => reject(new Error("Chunk upload aborted"));

    xhr.send(params.blob);
  });
}

async function fallbackUploadToFirebaseStorage(item: BackgroundUploadItem): Promise<BackgroundUploadItem> {
  if (!item.fileBlob) {
    throw new Error("Original file data is no longer cached in browser for Cloud Storage fallback.");
  }

  const safeName = item.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const storageRef = ref(storage, `resources/${item.userId}/${Date.now()}_${safeName}`);
  const task = uploadBytesResumable(storageRef, item.fileBlob, {
    contentType: item.mimeType || "application/octet-stream",
  });

  let lastBytes = 0;
  return await new Promise<BackgroundUploadItem>((resolve, reject) => {
    task.on(
      "state_changed",
      (snap) => {
        const delta = snap.bytesTransferred - lastBytes;
        lastBytes = snap.bytesTransferred;
        if (delta > 0) recordSpeedDelta(delta);
        const speed = getRollingSpeedBps();
        const remaining = Math.max(0, snap.totalBytes - snap.bytesTransferred);
        const pct = Math.min(99, Math.round((snap.bytesTransferred / Math.max(1, snap.totalBytes)) * 100));
        const cur = itemsState.find((x) => x.id === item.id) || item;
        upsertMemoryItem(
          {
            ...cur,
            status: "uploading_cloud_fallback",
            uploadedBytes: snap.bytesTransferred,
            progressPct: pct,
            speedBps: speed,
            etaSeconds: speed > 0 ? remaining / speed : null,
            storageFallbackUsed: true,
            error: undefined,
            updatedAt: Date.now(),
          },
          false
        );
      },
      (err) => reject(err),
      async () => {
        try {
          const url = await getDownloadURL(task.snapshot.ref);
          const cur = itemsState.find((x) => x.id === item.id) || item;
          const completed: BackgroundUploadItem = {
            ...cur,
            status: "completed",
            wpUrl: url,
            storageFallbackUsed: true,
            uploadedBytes: item.fileSize,
            progressPct: 100,
            etaSeconds: 0,
            fileBlob: null,
            error: undefined,
            errorCode: undefined,
            updatedAt: Date.now(),
          };
          upsertMemoryItem(completed, true);
          resolve(completed);
        } catch (err) {
          reject(err);
        }
      }
    );
  });
}

async function pollSessionUntilWpFinishes(itemId: string, sessionId: string, userId: string): Promise<void> {
  const maxAttempts = 120; // up to ~4 minutes
  for (let i = 0; i < maxAttempts; i++) {
    const current = itemsState.find((x) => x.id === itemId);
    if (!current || current.status === "cancelled" || current.status === "completed") return;

    await new Promise((r) => setTimeout(r, 2000));
    try {
      const res = await fetch(
        `/api/upload-sessions/${encodeURIComponent(sessionId)}?userId=${encodeURIComponent(userId)}`
      );
      if (!res.ok) continue;
      const data = await res.json();
      const s = data?.session;
      if (!s) continue;

      if (s.status === "completed" && s.wpUrl) {
        const latest = itemsState.find((x) => x.id === itemId);
        if (!latest) return;
        upsertMemoryItem({
          ...latest,
          status: "completed",
          wpUrl: s.wpUrl,
          uploadedBytes: latest.fileSize,
          progressPct: 100,
          etaSeconds: 0,
          fileBlob: null,
          error: undefined,
          errorCode: undefined,
          updatedAt: Date.now(),
        });
        return;
      }

      if (s.status === "failed") {
        const latest = itemsState.find((x) => x.id === itemId);
        if (!latest) return;

        // Auto-fallback to Firebase Cloud Storage when WordPress PHP upload limit rejects 413
        if (s.errorCode === "WP_413_TOO_LARGE" && latest.allowCloudFallback !== false && latest.fileBlob) {
          try {
            await fallbackUploadToFirebaseStorage(latest);
            return;
          } catch (fbErr: any) {
            upsertMemoryItem({
              ...latest,
              status: "failed",
              error: `${s.error} Cloud backup also failed: ${fbErr?.message || fbErr}`,
              errorCode: s.errorCode,
              updatedAt: Date.now(),
            });
            return;
          }
        }

        upsertMemoryItem({
          ...latest,
          status: "failed",
          error: s.error || "Failed to upload to WordPress",
          errorCode: s.errorCode,
          updatedAt: Date.now(),
        });
        return;
      }

      const latest = itemsState.find((x) => x.id === itemId);
      if (latest && latest.status !== s.status) {
        upsertMemoryItem(
          {
            ...latest,
            status: s.status,
            progressPct: s.status === "uploading_wp" ? 97 : 96,
            updatedAt: Date.now(),
          },
          true
        );
      }
    } catch {
      // ignore transient poll error
    }
  }
}

async function processSingleItem(itemId: string): Promise<void> {
  if (activeFileRunners.has(itemId)) return;
  activeFileRunners.add(itemId);

  try {
    let current = itemsState.find((x) => x.id === itemId);
    if (!current || ["completed", "cancelled", "failed"].includes(current.status)) {
      return;
    }

    if (current.status === "queued_wp" || current.status === "uploading_wp") {
      if (current.sessionId) {
        await pollSessionUntilWpFinishes(itemId, current.sessionId, current.userId);
      }
      return;
    }

    if (!current.fileBlob) {
      upsertMemoryItem({
        ...current,
        status: "failed",
        error: "File binary not found in local cache. Please re-select the file.",
        updatedAt: Date.now(),
      });
      return;
    }

    // Create/resume session on server
    let sessionId = current.sessionId;
    if (!sessionId) {
      const createRes = await fetch("/api/upload-sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: current.userId,
          siteId: current.siteId,
          siteName: current.siteName,
          fileName: current.fileName,
          mimeType: current.mimeType,
          fileSize: current.fileSize,
          chunkSize: current.chunkSize,
          totalChunks: current.totalChunks,
          wpUrl: current.wpSite.wpUrl,
          username: current.wpSite.username,
          appPassword: current.wpSite.appPassword,
        }),
      });
      const created = await createRes.json().catch(() => ({}));
      if (!createRes.ok || !created?.session?.id) {
        throw new Error(created?.error || "Could not initialize chunked upload session.");
      }
      sessionId = created.session.id;
      current = {
        ...current,
        sessionId,
        uploadedChunks: created.session.uploadedChunks || [],
        status: "uploading",
        error: undefined,
        updatedAt: Date.now(),
      };
      upsertMemoryItem(current, true);
    } else {
      // Check which chunks server already has
      const checkRes = await fetch(
        `/api/upload-sessions/${encodeURIComponent(sessionId)}?userId=${encodeURIComponent(current.userId)}`
      ).catch(() => null);
      if (checkRes?.ok) {
        const checkData = await checkRes.json().catch(() => ({}));
        const srv = checkData?.session;
        if (srv?.status === "completed" && srv.wpUrl) {
          upsertMemoryItem({
            ...current,
            status: "completed",
            wpUrl: srv.wpUrl,
            uploadedBytes: current.fileSize,
            progressPct: 100,
            fileBlob: null,
            updatedAt: Date.now(),
          });
          return;
        }
        if (srv?.uploadedChunks) {
          current = {
            ...current,
            uploadedChunks: srv.uploadedChunks,
            uploadedBytes: srv.uploadedBytes || current.uploadedBytes,
            status: "uploading",
            updatedAt: Date.now(),
          };
          upsertMemoryItem(current, true);
        }
      } else {
        // Session expired on server; reset sessionId and recreate
        current = { ...current, sessionId: undefined, uploadedChunks: [], uploadedBytes: 0 };
        upsertMemoryItem(current, true);
        activeFileRunners.delete(itemId);
        return processSingleItem(itemId);
      }
    }

    const doneSet = new Set<number>(current.uploadedChunks || []);
    const pendingChunks: number[] = [];
    for (let i = 0; i < current.totalChunks; i++) {
      if (!doneSet.has(i)) pendingChunks.push(i);
    }

    let prevLoadedPerChunk = new Map<number, number>();

    const updateLiveBytes = () => {
      const latest = itemsState.find((x) => x.id === itemId);
      if (!latest || latest.status === "cancelled") return;
      let completedBytes = 0;
      for (const idx of doneSet) {
        const start = idx * latest.chunkSize;
        const end = Math.min(latest.fileSize, start + latest.chunkSize);
        completedBytes += Math.max(0, end - start);
      }
      let inflight = 0;
      for (const [key, val] of inFlightChunkBytes.entries()) {
        if (key.startsWith(`${itemId}:`)) inflight += val;
      }
      const totalLoaded = Math.min(latest.fileSize, completedBytes + inflight);
      const speed = getRollingSpeedBps();
      const remaining = Math.max(0, latest.fileSize - totalLoaded);
      const pct = Math.min(95, Math.round((totalLoaded / Math.max(1, latest.fileSize)) * 95));

      upsertMemoryItem(
        {
          ...latest,
          status: "uploading",
          uploadedChunks: Array.from(doneSet),
          uploadedBytes: totalLoaded,
          progressPct: pct,
          speedBps: speed,
          etaSeconds: speed > 0 ? remaining / speed : null,
          updatedAt: Date.now(),
        },
        false
      );
    };

    const uploadOneChunkWithRetry = async (chunkIdx: number) => {
      const latestCheck = itemsState.find((x) => x.id === itemId);
      if (!latestCheck || latestCheck.status === "cancelled") {
        throw new Error("Cancelled");
      }
      const start = chunkIdx * latestCheck.chunkSize;
      const end = Math.min(latestCheck.fileSize, start + latestCheck.chunkSize);
      const slice = latestCheck.fileBlob!.slice(start, end);

      const maxRetries = 3;
      let lastErr: any;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const checkCancelled = itemsState.find((x) => x.id === itemId);
        if (!checkCancelled || checkCancelled.status === "cancelled") {
          throw new Error("Cancelled");
        }
        try {
          if (attempt > 0) {
            upsertMemoryItem(
              {
                ...checkCancelled,
                status: "retrying",
                updatedAt: Date.now(),
              },
              false
            );
            await new Promise((r) => setTimeout(r, 1000 * Math.pow(2, attempt - 1)));
          }
          prevLoadedPerChunk.set(chunkIdx, 0);
          await uploadChunkWithProgress({
            sessionId: sessionId!,
            chunkIndex: chunkIdx,
            blob: slice,
            onProgress: (loaded) => {
              const prev = prevLoadedPerChunk.get(chunkIdx) || 0;
              const delta = Math.max(0, loaded - prev);
              prevLoadedPerChunk.set(chunkIdx, loaded);
              if (delta > 0) recordSpeedDelta(delta);
              inFlightChunkBytes.set(`${itemId}:${chunkIdx}`, loaded);
              updateLiveBytes();
            },
          });
          inFlightChunkBytes.delete(`${itemId}:${chunkIdx}`);
          doneSet.add(chunkIdx);

          const afterChunk = itemsState.find((x) => x.id === itemId);
          if (afterChunk && afterChunk.status !== "cancelled") {
            let completedBytes = 0;
            for (const idx of doneSet) {
              const s = idx * afterChunk.chunkSize;
              const e = Math.min(afterChunk.fileSize, s + afterChunk.chunkSize);
              completedBytes += Math.max(0, e - s);
            }
            upsertMemoryItem(
              {
                ...afterChunk,
                uploadedChunks: Array.from(doneSet),
                uploadedBytes: Math.min(afterChunk.fileSize, completedBytes),
                progressPct: Math.min(95, Math.round((completedBytes / Math.max(1, afterChunk.fileSize)) * 95)),
                updatedAt: Date.now(),
              },
              true
            );
          }
          return;
        } catch (err: any) {
          inFlightChunkBytes.delete(`${itemId}:${chunkIdx}`);
          lastErr = err;
          if (err?.message === "Cancelled") throw err;
        }
      }
      throw lastErr || new Error(`Chunk ${chunkIdx + 1} failed after retries`);
    };

    // Upload 2 chunks concurrently on normal speeds, 1 chunk on slow connections
    let cursor = 0;
    const chunkConcurrency = getRollingSpeedBps() > 0 && getRollingSpeedBps() < 220 * 1024 ? 1 : 2;
    const workers = Array.from({ length: Math.min(chunkConcurrency, Math.max(1, pendingChunks.length)) }).map(
      async () => {
        while (cursor < pendingChunks.length) {
          const idx = pendingChunks[cursor++];
          await uploadOneChunkWithRetry(idx);
        }
      }
    );
    await Promise.all(workers);

    const beforeComplete = itemsState.find((x) => x.id === itemId);
    if (!beforeComplete || beforeComplete.status === "cancelled") return;

    upsertMemoryItem({
      ...beforeComplete,
      status: "queued_wp",
      uploadedBytes: beforeComplete.fileSize,
      progressPct: 96,
      etaSeconds: null,
      updatedAt: Date.now(),
    });

    const compRes = await fetch(`/api/upload-sessions/${encodeURIComponent(sessionId!)}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wait: false }),
    });
    const compData = await compRes.json().catch(() => ({}));
    if (!compRes.ok) {
      throw new Error(compData?.error || "Failed to trigger WordPress transfer.");
    }

    await pollSessionUntilWpFinishes(itemId, sessionId!, beforeComplete.userId);
  } catch (err: any) {
    if (err?.message === "Cancelled") return;
    const latest = itemsState.find((x) => x.id === itemId);
    if (!latest || latest.status === "cancelled") return;

    const msg = err?.message || "Upload interrupted";
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      upsertMemoryItem({
        ...latest,
        status: "paused_bg",
        error: "Connection paused — will resume automatically when back online.",
        updatedAt: Date.now(),
      });
      void registerBackgroundSyncTag();
    } else {
      upsertMemoryItem({
        ...latest,
        status: "failed",
        error: msg,
        updatedAt: Date.now(),
      });
    }
  } finally {
    activeFileRunners.delete(itemId);
    pumpQueue();
  }
}

function pumpQueue(): void {
  const runningCount = activeFileRunners.size;
  if (runningCount >= MAX_CONCURRENT_FILES) return;

  const candidates = itemsState
    .filter((x) => ["queued", "uploading", "retrying", "paused_bg", "queued_wp", "uploading_wp"].includes(x.status))
    .filter((x) => !activeFileRunners.has(x.id))
    .sort((a, b) => a.createdAt - b.createdAt);

  const slots = MAX_CONCURRENT_FILES - runningCount;
  for (const item of candidates.slice(0, slots)) {
    void processSingleItem(item.id);
  }
}

async function syncFromServerAndResume(userId: string): Promise<void> {
  try {
    const res = await fetch(`/api/upload-sessions?userId=${encodeURIComponent(userId)}`);
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    const serverSessions = Array.isArray(data?.sessions) ? data.sessions : [];

    for (const srv of serverSessions) {
      const match = itemsState.find((x) => x.sessionId === srv.id);
      if (match) {
        if (srv.status === "completed" && srv.wpUrl && match.status !== "completed") {
          upsertMemoryItem({
            ...match,
            status: "completed",
            wpUrl: srv.wpUrl,
            uploadedBytes: match.fileSize,
            progressPct: 100,
            fileBlob: null,
            error: undefined,
            updatedAt: Date.now(),
          });
        } else if (srv.status === "failed" && match.status !== "failed" && match.status !== "completed") {
          if (srv.errorCode === "WP_413_TOO_LARGE" && match.allowCloudFallback !== false && match.fileBlob) {
            void fallbackUploadToFirebaseStorage(match).catch(() => {});
          } else {
            upsertMemoryItem({
              ...match,
              status: "failed",
              error: srv.error || "WordPress transfer failed",
              errorCode: srv.errorCode,
              updatedAt: Date.now(),
            });
          }
        }
      } else if (
        srv.status === "completed" &&
        srv.wpUrl &&
        Date.now() - (srv.completedAt || srv.updatedAt || 0) < 24 * 60 * 60 * 1000
      ) {
        // Recover server-completed upload even if IndexedDB was cleared or uploaded from another tab
        upsertMemoryItem(
          {
            id: `srv_${srv.id}`,
            userId: srv.userId,
            siteId: srv.siteId || "",
            siteName: srv.siteName || "",
            wpSite: { wpUrl: "", username: "", appPassword: "" },
            fileName: srv.fileName,
            fileSize: srv.fileSize,
            mimeType: srv.mimeType,
            format: detectFormat(srv.fileName),
            chunkSize: srv.chunkSize || DEFAULT_CHUNK_SIZE,
            totalChunks: srv.totalChunks || 1,
            uploadedChunks: srv.uploadedChunks || [],
            uploadedBytes: srv.fileSize,
            progressPct: 100,
            speedBps: 0,
            etaSeconds: 0,
            status: "completed",
            sessionId: srv.id,
            wpUrl: srv.wpUrl,
            attachedToResource: false,
            createdAt: srv.createdAt,
            updatedAt: srv.updatedAt,
          },
          true
        );
      }
    }
  } catch {
    // ignore transient poll error
  }
  pumpQueue();
}

export async function initBackgroundUploadsForUser(userId: string): Promise<void> {
  if (!userId) return;
  activeUserId = userId;
  bindLifecycleHooks();
  void ensureUploadSyncServiceWorker();

  const stored = await idbGetAll();
  const cutoff = Date.now() - 48 * 60 * 60 * 1000;
  itemsState = stored.filter(
    (it) => it.userId === userId && it.status !== "cancelled" && (it.updatedAt || it.createdAt) >= cutoff
  );
  emitState();

  await syncFromServerAndResume(userId);

  if (serverPollTimer) clearInterval(serverPollTimer);
  serverPollTimer = setInterval(() => {
    const hasPendingWp = itemsState.some((it) =>
      ["queued_wp", "uploading_wp", "paused_bg"].includes(it.status)
    );
    if (hasPendingWp && activeUserId) {
      void syncFromServerAndResume(activeUserId);
    }
  }, 5000);
}

export function enqueueBulkUploads(params: {
  files: File[];
  userId: string;
  site: WPSite;
  allowCloudFallback?: boolean;
}): BackgroundUploadItem[] {
  activeUserId = params.userId;
  bindLifecycleHooks();
  void ensureUploadSyncServiceWorker();

  const createdItems: BackgroundUploadItem[] = [];
  const now = Date.now();

  for (let i = 0; i < params.files.length; i++) {
    const file = params.files[i];
    const totalChunks = Math.max(1, Math.ceil(file.size / DEFAULT_CHUNK_SIZE));
    const item: BackgroundUploadItem = {
      id: `upl_${now}_${i}_${Math.random().toString(36).slice(2, 7)}`,
      userId: params.userId,
      siteId: params.site.id,
      siteName: params.site.name,
      wpSite: {
        wpUrl: params.site.wpUrl,
        username: params.site.username,
        appPassword: params.site.appPassword,
      },
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || "application/octet-stream",
      format: detectFormat(file.name),
      chunkSize: DEFAULT_CHUNK_SIZE,
      totalChunks,
      uploadedChunks: [],
      uploadedBytes: 0,
      progressPct: 0,
      speedBps: 0,
      etaSeconds: null,
      status: "queued",
      attachedToResource: false,
      allowCloudFallback: params.allowCloudFallback ?? true,
      fileBlob: file,
      createdAt: now + i,
      updatedAt: now + i,
    };
    createdItems.push(item);
    upsertMemoryItem(item, true);
  }

  void registerBackgroundSyncTag();
  pumpQueue();
  return createdItems;
}

export async function enableBackgroundContinuation(): Promise<{ syncRegistered: boolean }> {
  for (const item of itemsState) {
    if (["queued", "uploading", "retrying", "paused_bg", "queued_wp", "uploading_wp"].includes(item.status)) {
      upsertMemoryItem({ ...item, backgroundRequested: true, updatedAt: Date.now() }, true);
    }
  }
  if (typeof Notification !== "undefined" && Notification.permission === "default") {
    Notification.requestPermission().catch(() => {});
  }
  const syncRegistered = await registerBackgroundSyncTag();
  return { syncRegistered };
}

export function retryUploadItem(itemId: string): void {
  const item = itemsState.find((x) => x.id === itemId);
  if (!item) return;
  upsertMemoryItem({
    ...item,
    status: "queued",
    error: undefined,
    errorCode: undefined,
    updatedAt: Date.now(),
  });
  pumpQueue();
}

export async function retryWithCloudFallback(itemId: string): Promise<void> {
  const item = itemsState.find((x) => x.id === itemId);
  if (!item || !item.fileBlob) return;
  await fallbackUploadToFirebaseStorage(item);
}

export async function cancelUploadItem(itemId: string): Promise<void> {
  const item = itemsState.find((x) => x.id === itemId);
  if (!item) return;
  upsertMemoryItem({ ...item, status: "cancelled", fileBlob: null, updatedAt: Date.now() }, false);
  itemsState = itemsState.filter((x) => x.id !== itemId);
  await idbDelete(itemId);
  if (item.sessionId && item.userId) {
    fetch(
      `/api/upload-sessions/${encodeURIComponent(item.sessionId)}?userId=${encodeURIComponent(item.userId)}`,
      { method: "DELETE" }
    ).catch(() => {});
  }
  emitState();
}

export async function markUploadsAttached(itemIds: string[]): Promise<void> {
  const set = new Set(itemIds);
  for (const item of itemsState) {
    if (set.has(item.id) && !item.attachedToResource) {
      upsertMemoryItem({ ...item, attachedToResource: true, updatedAt: Date.now() }, true);
    }
  }
}

export async function clearFinishedUploads(): Promise<void> {
  const toRemove = itemsState.filter((x) => x.status === "completed" || x.status === "cancelled");
  itemsState = itemsState.filter((x) => x.status !== "completed" && x.status !== "cancelled");
  for (const it of toRemove) {
    await idbDelete(it.id);
  }
  emitState();
}

export function computeBatchSummary(items: BackgroundUploadItem[]): BatchUploadSummary {
  const visible = items.filter((x) => x.status !== "cancelled");
  const activeStatuses: ClientUploadStatus[] = [
    "queued",
    "uploading",
    "retrying",
    "paused_bg",
    "queued_wp",
    "uploading_wp",
    "uploading_cloud_fallback",
  ];
  const active = visible.filter((x) => activeStatuses.includes(x.status));
  const completed = visible.filter((x) => x.status === "completed");
  const failed = visible.filter((x) => x.status === "failed");

  const relevantForProgress = active.length > 0 ? visible.filter((x) => !x.attachedToResource || activeStatuses.includes(x.status) || x.status === "completed") : visible;
  const totalBytes = relevantForProgress.reduce((s, x) => s + (x.fileSize || 0), 0);
  const uploadedBytes = relevantForProgress.reduce(
    (s, x) => s + (x.status === "completed" ? x.fileSize : Math.min(x.fileSize, x.uploadedBytes || 0)),
    0
  );
  const remainingBytes = Math.max(0, totalBytes - uploadedBytes);
  const overallPct =
    totalBytes > 0
      ? Math.min(100, Math.round((uploadedBytes / totalBytes) * 100))
      : 0;

  const combinedSpeedBps = active.length > 0 ? getRollingSpeedBps() : 0;
  const etaSeconds =
    combinedSpeedBps > 0 && remainingBytes > 0 ? remainingBytes / combinedSpeedBps : null;

  const isSlowSpeed = active.length > 0 && combinedSpeedBps > 0 && combinedSpeedBps < 250 * 1024;
  const isLargeUpload =
    totalBytes >= 10 * 1024 * 1024 ||
    relevantForProgress.some((x) => (x.fileSize || 0) >= 8 * 1024 * 1024);

  const backgroundSyncSupported =
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "SyncManager" in window;

  return {
    items: visible,
    activeCount: active.length,
    completedCount: completed.length,
    failedCount: failed.length,
    totalBytes,
    uploadedBytes,
    remainingBytes,
    overallPct,
    combinedSpeedBps,
    etaSeconds,
    isSlowSpeed,
    isLargeUpload,
    backgroundActive: active.some((x) => x.backgroundRequested || x.status === "paused_bg"),
    backgroundSyncSupported,
  };
}

export function useBackgroundUploads(userId?: string | null): BatchUploadSummary {
  const [items, setItems] = useState<BackgroundUploadItem[]>(() =>
    userId ? itemsState.filter((x) => x.userId === userId) : itemsState
  );

  useEffect(() => {
    const handler: Listener = (next) => {
      setItems(userId ? next.filter((x) => x.userId === userId) : next);
    };
    listeners.add(handler);
    if (userId) {
      void initBackgroundUploadsForUser(userId);
    }
    return () => {
      listeners.delete(handler);
    };
  }, [userId]);

  return computeBatchSummary(items);
}
