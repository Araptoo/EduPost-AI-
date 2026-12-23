import { useCallback, useEffect, useRef, useState } from "react";
import {
  NotesExtractionSession,
  NotesGenerationJob,
  NotesGenerationUnitResult,
  NotesInputMode,
  NotesLessonUnit,
} from "../types";

const DB_NAME = "eduauto_notes_workspace";
const DB_VERSION = 1;
const STORE_SLOTS = "subject_slots";
const STORE_OUTLINES = "saved_outlines";
const STORE_JOBS = "resumable_jobs";

export type SubjectSlotStatus = "Idle" | "Parsing" | "Parsed" | "Generating" | "Completed" | "Error";

export interface PersistedSubjectSlot {
  slotIndex: 0 | 1 | 2;
  subjectLabel: string;
  gradeLabel: string;
  status: SubjectSlotStatus;
  notesFileNames: string[];
  curriculumFileNames: string[];
  inputMode?: NotesInputMode;
  sessionId?: string;
  session?: NotesExtractionSession | null;
  jobId?: string;
  errorMsg?: string;
  updatedAt: number;
}

export interface PersistedSavedOutline {
  id: string;
  userId: string;
  slotIndex?: 0 | 1 | 2;
  subject: string;
  grade: string;
  fileName: string;
  inputMode?: NotesInputMode;
  session: NotesExtractionSession;
  lastJobId?: string;
  lastJobStatus?: NotesGenerationJob["status"];
  completedStrands?: number;
  totalStrands?: number;
  savedAt: number;
  updatedAt: number;
}

export interface PersistedResumableJob {
  jobId: string;
  userId: string;
  sessionId: string;
  subject: string;
  grade: string;
  fileName: string;
  status: NotesGenerationJob["status"];
  completedStrands: number;
  totalStrands: number;
  erroredStrands: number;
  outline: Array<{
    unitId: string;
    code: string;
    title: string;
    status: NotesGenerationUnitResult["status"];
    completedSections?: number;
    totalSections?: number;
  }>;
  generatedContent: NotesGenerationUnitResult[];
  job: NotesGenerationJob;
  updatedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openNotesWorkspaceDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB unavailable"));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SLOTS)) {
        db.createObjectStore(STORE_SLOTS, { keyPath: "slotIndex" });
      }
      if (!db.objectStoreNames.contains(STORE_OUTLINES)) {
        db.createObjectStore(STORE_OUTLINES, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_JOBS)) {
        db.createObjectStore(STORE_JOBS, { keyPath: "jobId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  try {
    const db = await openNotesWorkspaceDb();
    return await new Promise<T[]>((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve((req.result as T[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

async function idbPut<T>(storeName: string, record: T): Promise<void> {
  try {
    const db = await openNotesWorkspaceDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const req = tx.objectStore(storeName).put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // ignore IndexedDB quota/private mode errors gracefully
  }
}

async function idbDelete(storeName: string, key: IDBValidKey): Promise<void> {
  try {
    const db = await openNotesWorkspaceDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const req = tx.objectStore(storeName).delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // ignore
  }
}

export function defaultEmptySubjectSlots(): PersistedSubjectSlot[] {
  return ([0, 1, 2] as const).map((slotIndex) => ({
    slotIndex,
    subjectLabel: "",
    gradeLabel: "",
    status: "Idle",
    notesFileNames: [],
    curriculumFileNames: [],
    session: null,
    updatedAt: 0,
  }));
}

export async function loadPersistedSubjectSlots(): Promise<PersistedSubjectSlot[]> {
  const rows = await idbGetAll<PersistedSubjectSlot>(STORE_SLOTS);
  const byIdx = new Map(rows.map((r) => [r.slotIndex, r]));
  return ([0, 1, 2] as const).map((idx) => {
    const found = byIdx.get(idx);
    if (!found) {
      return {
        slotIndex: idx,
        subjectLabel: "",
        gradeLabel: "",
        status: "Idle",
        notesFileNames: [],
        curriculumFileNames: [],
        session: null,
        updatedAt: 0,
      };
    }
    return {
      ...found,
      // Never leave stale "Parsing" stuck after a reload
      status: found.status === "Parsing" ? (found.session ? "Parsed" : "Idle") : found.status,
    };
  });
}

export async function savePersistedSubjectSlot(slot: PersistedSubjectSlot): Promise<void> {
  await idbPut(STORE_SLOTS, { ...slot, updatedAt: Date.now() });
}

export async function loadSavedOutlinesFromIdb(userId?: string): Promise<PersistedSavedOutline[]> {
  const all = await idbGetAll<PersistedSavedOutline>(STORE_OUTLINES);
  return all
    .filter((o) => Boolean(o?.id && o?.session) && (!userId || !o.userId || o.userId === userId))
    .sort((a, b) => (b.updatedAt || b.savedAt || 0) - (a.updatedAt || a.savedAt || 0));
}

export async function saveOutlineToIdb(
  session: NotesExtractionSession,
  extra?: {
    slotIndex?: 0 | 1 | 2;
    lastJobId?: string;
    lastJobStatus?: NotesGenerationJob["status"];
    completedStrands?: number;
    totalStrands?: number;
  }
): Promise<void> {
  if (!session?.id) return;
  const record: PersistedSavedOutline = {
    id: session.id,
    userId: session.userId || "",
    slotIndex: extra?.slotIndex,
    subject: session.hierarchy?.subject || session.subject || "Curriculum Notes",
    grade: session.hierarchy?.grade || session.level || "Grade 11",
    fileName: session.fileName || "curriculum-notes",
    inputMode: session.inputMode,
    session,
    lastJobId: extra?.lastJobId,
    lastJobStatus: extra?.lastJobStatus,
    completedStrands: extra?.completedStrands,
    totalStrands: extra?.totalStrands ?? session.units.filter((u: NotesLessonUnit) => u.selected).length,
    savedAt: session.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
  await idbPut(STORE_OUTLINES, record);
}

export async function deleteOutlineFromIdb(sessionId: string): Promise<void> {
  await idbDelete(STORE_OUTLINES, sessionId);
}

export function buildResumableJobSnapshot(job: NotesGenerationJob): PersistedResumableJob {
  const completedStrands = job.results.filter((r) => r.status === "done" || r.status === "skipped").length;
  const erroredStrands = job.results.filter((r) => r.status === "error").length;
  return {
    jobId: job.id,
    userId: job.userId,
    sessionId: job.sessionId,
    subject: job.hierarchy?.subject || job.subject || "Curriculum Notes",
    grade: job.hierarchy?.grade || job.level || "Grade 11",
    fileName: job.fileName,
    status: job.status,
    completedStrands,
    totalStrands: job.results.length,
    erroredStrands,
    outline: job.results.map((r) => ({
      unitId: r.unitId,
      code: r.subStrandCode,
      title: r.title,
      status: r.status,
      completedSections: r.completedSectionsCount,
      totalSections: r.totalSectionsCount,
    })),
    generatedContent: job.results,
    job,
    updatedAt: job.updatedAt || Date.now(),
  };
}

export async function saveJobToIdb(job: NotesGenerationJob): Promise<void> {
  if (!job?.id) return;
  await idbPut(STORE_JOBS, buildResumableJobSnapshot(job));
}

export async function syncJobsToIdb(jobs: NotesGenerationJob[]): Promise<void> {
  for (const job of jobs.slice(0, 30)) {
    if (job?.id) {
      await idbPut(STORE_JOBS, buildResumableJobSnapshot(job));
    }
  }
}

export async function loadResumableJobsFromIdb(userId?: string): Promise<PersistedResumableJob[]> {
  const all = await idbGetAll<PersistedResumableJob>(STORE_JOBS);
  return all
    .filter((j) => Boolean(j?.jobId) && (!userId || !j.userId || j.userId === userId))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function deleteJobFromIdb(jobId: string): Promise<void> {
  await idbDelete(STORE_JOBS, jobId);
}

export function isJobResumableSnapshot(job: Pick<NotesGenerationJob, "status" | "results" | "updatedAt" | "createdAt">): boolean {
  const hasPending = job.results.some((r) => r.status === "pending" || r.status === "processing");
  const hasErrored = job.results.some((r) => r.status === "error");
  if (job.status === "pending" || job.status === "processing") {
    return hasPending || hasErrored;
  }
  if (job.status === "failed" || job.status === "cancelled") {
    return hasPending || hasErrored;
  }
  if (job.status === "completed" && hasErrored) {
    return true;
  }
  return false;
}

/**
 * Wake Lock Hook: automatically acquires `navigator.wakeLock.request("screen")`
 * whenever generation/parsing is active, re-acquires on `visibilitychange`,
 * and releases cleanly when all jobs finish.
 */
export function useScreenWakeLock(active: boolean): { supported: boolean; locked: boolean } {
  const [locked, setLocked] = useState(false);
  const sentinelRef = useRef<any>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  const supported = typeof navigator !== "undefined" && "wakeLock" in navigator;

  const acquire = useCallback(async () => {
    if (!supported || !activeRef.current) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    if (sentinelRef.current && !sentinelRef.current.released) return;
    try {
      const sentinel = await (navigator as any).wakeLock.request("screen");
      sentinelRef.current = sentinel;
      setLocked(true);
      sentinel.addEventListener?.("release", () => {
        if (sentinelRef.current === sentinel) {
          sentinelRef.current = null;
        }
        setLocked(false);
      });
    } catch {
      setLocked(false);
    }
  }, [supported]);

  const release = useCallback(async () => {
    const sentinel = sentinelRef.current;
    sentinelRef.current = null;
    if (sentinel && !sentinel.released) {
      try {
        await sentinel.release();
      } catch {
        // ignore
      }
    }
    setLocked(false);
  }, []);

  useEffect(() => {
    if (active) {
      acquire();
    } else {
      release();
    }
  }, [active, acquire, release]);

  useEffect(() => {
    if (!supported || typeof document === "undefined") return;
    const onVisibility = () => {
      if (document.visibilityState === "visible" && activeRef.current) {
        acquire();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      release();
    };
  }, [supported, acquire, release]);

  return { supported, locked };
}

/**
 * Subtle two-tone completion chime using Web Audio API (no external audio assets).
 */
export function playCompletionChime(isError = false): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = isError ? [392, 311.13] : [587.33, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, ctx.currentTime + idx * 0.14);
      gain.gain.setValueAtTime(0.001, ctx.currentTime + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + idx * 0.14 + 0.34);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + idx * 0.14);
      osc.stop(ctx.currentTime + idx * 0.14 + 0.36);
    });
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 900);
  } catch {
    // ignore browser audio restrictions
  }
}

export function useCompletionAlerts() {
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(() => {
    if (typeof Notification === "undefined") return "unsupported";
    return Notification.permission;
  });
  const swRegRef = useRef<ServiceWorkerRegistration | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => {
        swRegRef.current = reg;
      })
      .catch(() => {
        // SW registration optional fallback
      });
  }, []);

  const requestPermission = useCallback(async (): Promise<NotificationPermission | "unsupported"> => {
    if (typeof Notification === "undefined") {
      setPermission("unsupported");
      return "unsupported";
    }
    try {
      const res = await Notification.requestPermission();
      setPermission(res);
      if ("serviceWorker" in navigator && !swRegRef.current) {
        swRegRef.current = await navigator.serviceWorker.register("/sw.js").catch(() => null);
      }
      return res;
    } catch {
      return Notification.permission;
    }
  }, []);

  const fireSystemNotification = useCallback(
    async (params: { title: string; body: string; isError?: boolean; tag?: string }) => {
      playCompletionChime(Boolean(params.isError));
      if (typeof Notification === "undefined" || Notification.permission !== "granted") {
        return;
      }
      const tag = params.tag || "eduauto-notes-complete";
      try {
        const reg =
          swRegRef.current ||
          ("serviceWorker" in navigator
            ? await navigator.serviceWorker.getRegistration("/sw.js").catch(() => null)
            : null);
        if (reg && typeof reg.showNotification === "function") {
          await reg.showNotification(params.title, {
            body: params.body,
            icon: "/pwa-192x192.png",
            badge: "/pwa-192x192.png",
            tag,
            data: { url: "/" },
          });
          return;
        }
        if (reg?.active) {
          reg.active.postMessage({
            type: "EDUAUTO_NOTIFY",
            title: params.title,
            body: params.body,
            tag,
            url: "/",
          });
          return;
        }
        new Notification(params.title, {
          body: params.body,
          icon: "/pwa-192x192.png",
          tag,
        });
      } catch {
        try {
          new Notification(params.title, {
            body: params.body,
            icon: "/pwa-192x192.png",
            tag,
          });
        } catch {
          // ignore mobile direct Notification restriction when SW handles it
        }
      }
    },
    []
  );

  return {
    permission,
    requestPermission,
    fireSystemNotification,
  };
}
