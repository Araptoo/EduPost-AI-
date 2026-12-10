import fs from "fs";
import path from "path";
import { isValidUserId } from "./securityPin";

export type ServerUploadStatus =
  | "receiving_chunks"
  | "queued_wp"
  | "uploading_wp"
  | "completed"
  | "failed"
  | "cancelled";

export interface PublicUploadSession {
  id: string;
  userId: string;
  siteId?: string;
  siteName?: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  chunkSize: number;
  totalChunks: number;
  uploadedChunks: number[];
  uploadedBytes: number;
  status: ServerUploadStatus;
  wpUrl?: string;
  wpMediaId?: number;
  error?: string;
  errorCode?: string;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  meta?: {
    title?: string;
    alt_text?: string;
    caption?: string;
    description?: string;
    tags?: string[];
  };
}

interface InternalUploadSession extends PublicUploadSession {
  targetSite: {
    wpUrl: string;
    username: string;
    appPassword: string;
  };
}

const DATA_ROOT = path.resolve(process.cwd(), "data");
const JOBS_FILE = path.resolve(DATA_ROOT, "upload-jobs.json");
const CHUNKS_ROOT = path.resolve(DATA_ROOT, "upload-chunks");

const activeTransfers = new Set<string>();

function ensurePaths(): void {
  if (!fs.existsSync(DATA_ROOT)) fs.mkdirSync(DATA_ROOT, { recursive: true });
  if (!fs.existsSync(CHUNKS_ROOT)) fs.mkdirSync(CHUNKS_ROOT, { recursive: true });
}

function isValidSessionId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{8,80}$/.test(id);
}

function getSessionChunkDir(sessionId: string): string {
  ensurePaths();
  if (!isValidSessionId(sessionId)) {
    throw new Error("Invalid upload session ID.");
  }
  const dir = path.resolve(CHUNKS_ROOT, sessionId);
  if (!dir.startsWith(CHUNKS_ROOT + path.sep)) {
    throw new Error("Invalid upload chunk directory.");
  }
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function cleanupSessionChunks(sessionId: string): void {
  try {
    if (!isValidSessionId(sessionId)) return;
    const dir = path.resolve(CHUNKS_ROOT, sessionId);
    if (dir.startsWith(CHUNKS_ROOT + path.sep) && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // non-fatal cleanup error
  }
}

function readSessions(): InternalUploadSession[] {
  ensurePaths();
  try {
    if (!fs.existsSync(JOBS_FILE)) return [];
    const raw = fs.readFileSync(JOBS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeSessions(sessions: InternalUploadSession[]): void {
  ensurePaths();
  const cutoff = Date.now() - 48 * 60 * 60 * 1000;
  const pruned = sessions
    .filter((s) => s.status !== "cancelled" && (s.updatedAt || s.createdAt) >= cutoff)
    .slice(0, 400);
  const tmp = `${JOBS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(pruned, null, 2), "utf8");
  fs.renameSync(tmp, JOBS_FILE);
}

export function toPublicUploadSession(session: InternalUploadSession): PublicUploadSession {
  const { targetSite: _creds, ...pub } = session;
  return pub;
}

function updateSessionRecord(
  sessionId: string,
  updater: (s: InternalUploadSession) => InternalUploadSession
): InternalUploadSession | null {
  const sessions = readSessions();
  const idx = sessions.findIndex((s) => s.id === sessionId);
  if (idx === -1) return null;
  const updated = updater({ ...sessions[idx] });
  updated.updatedAt = Date.now();
  sessions[idx] = updated;
  writeSessions(sessions);
  return updated;
}

export function createUploadSession(params: {
  sessionId?: string;
  userId: string;
  siteId?: string;
  siteName?: string;
  fileName: string;
  mimeType?: string;
  fileSize: number;
  chunkSize: number;
  totalChunks: number;
  wpUrl: string;
  username: string;
  appPassword: string;
  meta?: PublicUploadSession["meta"];
}): PublicUploadSession {
  if (!params.userId || !isValidUserId(params.userId)) {
    throw new Error("Missing or invalid userId.");
  }
  if (!params.wpUrl || !params.username || !params.appPassword) {
    throw new Error("Missing WordPress site credentials.");
  }
  if (!params.fileName || !Number.isFinite(params.fileSize) || params.fileSize <= 0) {
    throw new Error("Invalid file metadata.");
  }
  if (params.fileSize > 250 * 1024 * 1024) {
    throw new Error("File exceeds the 250MB chunked upload limit.");
  }

  const sessions = readSessions();
  // Resume existing session if valid sessionId provided and owned by same user
  if (params.sessionId && isValidSessionId(params.sessionId)) {
    const existing = sessions.find(
      (s) => s.id === params.sessionId && s.userId === params.userId
    );
    if (existing && existing.status !== "cancelled") {
      return toPublicUploadSession(existing);
    }
  }

  const id =
    params.sessionId && isValidSessionId(params.sessionId)
      ? params.sessionId
      : `up_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

  getSessionChunkDir(id);

  const now = Date.now();
  const created: InternalUploadSession = {
    id,
    userId: params.userId,
    siteId: params.siteId,
    siteName: params.siteName,
    fileName: path.basename(String(params.fileName)).replace(/["\r\n]/g, "_"),
    mimeType: params.mimeType || "application/octet-stream",
    fileSize: Math.round(params.fileSize),
    chunkSize: Math.max(64 * 1024, Math.round(params.chunkSize)),
    totalChunks: Math.max(1, Math.round(params.totalChunks)),
    uploadedChunks: [],
    uploadedBytes: 0,
    status: "receiving_chunks",
    createdAt: now,
    updatedAt: now,
    meta: params.meta,
    targetSite: {
      wpUrl: String(params.wpUrl).trim().replace(/\/$/, ""),
      username: String(params.username).trim(),
      appPassword: String(params.appPassword).trim(),
    },
  };

  sessions.unshift(created);
  writeSessions(sessions);
  return toPublicUploadSession(created);
}

export function writeUploadChunk(params: {
  sessionId: string;
  chunkIndex: number;
  data: Buffer;
}): PublicUploadSession {
  const { sessionId, chunkIndex, data } = params;
  const sessions = readSessions();
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) {
    throw new Error("Upload session not found.");
  }
  if (session.status === "cancelled") {
    throw new Error("Upload session was cancelled.");
  }
  if (
    !Number.isInteger(chunkIndex) ||
    chunkIndex < 0 ||
    chunkIndex >= session.totalChunks
  ) {
    throw new Error(`Invalid chunk index ${chunkIndex} (expected 0..${session.totalChunks - 1}).`);
  }

  const chunkDir = getSessionChunkDir(sessionId);
  const chunkFile = path.resolve(chunkDir, `chunk_${chunkIndex}.bin`);
  if (!chunkFile.startsWith(chunkDir + path.sep)) {
    throw new Error("Invalid chunk file path.");
  }

  fs.writeFileSync(chunkFile, data);

  // Recount received chunks safely from disk so concurrent chunk uploads never race
  const presentIndices: number[] = [];
  let totalBytesOnDisk = 0;
  for (let i = 0; i < session.totalChunks; i++) {
    const p = path.resolve(chunkDir, `chunk_${i}.bin`);
    if (fs.existsSync(p)) {
      presentIndices.push(i);
      totalBytesOnDisk += fs.statSync(p).size;
    }
  }

  const updated = updateSessionRecord(sessionId, (s) => ({
    ...s,
    uploadedChunks: presentIndices,
    uploadedBytes: Math.min(s.fileSize, totalBytesOnDisk),
    status: s.status === "completed" ? "completed" : "receiving_chunks",
    error: undefined,
    errorCode: undefined,
  }));

  return toPublicUploadSession(updated || session);
}

async function uploadBufferToWordPress(params: {
  wpUrl: string;
  username: string;
  appPassword: string;
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  meta?: PublicUploadSession["meta"];
}): Promise<{ url: string; id: number }> {
  const cleanUrl = params.wpUrl.trim().replace(/\/$/, "");
  const auth = Buffer.from(`${params.username.trim()}:${params.appPassword.trim()}`).toString("base64");
  const safeFileName = path.basename(params.fileName || "file.bin").replace(/["\r\n]/g, "_");
  const finalMimeType = params.mimeType || "application/octet-stream";

  const tryRawBinary = async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 240_000);
    try {
      return await fetch(`${cleanUrl}/wp-json/wp/v2/media`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Disposition": `attachment; filename="${safeFileName}"`,
          "Content-Type": finalMimeType,
          "Content-Length": String(params.buffer.byteLength),
        },
        body: new Uint8Array(params.buffer),
      });
    } finally {
      clearTimeout(timeoutId);
    }
  };

  const tryMultipartFormData = async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 240_000);
    try {
      const formData = new FormData();
      const blob = new Blob([new Uint8Array(params.buffer)], { type: finalMimeType });
      formData.append("file", blob, safeFileName);
      return await fetch(`${cleanUrl}/wp-json/wp/v2/media`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Basic ${auth}`,
        },
        body: formData,
      });
    } finally {
      clearTimeout(timeoutId);
    }
  };

  let uploadRes: Response | null = null;
  let lastError: any = null;

  try {
    uploadRes = await tryRawBinary();
  } catch (err) {
    lastError = err;
  }

  // Fallback to multipart/form-data if raw binary failed or hit WAF/5xx
  if (!uploadRes || (!uploadRes.ok && [403, 415, 500, 502, 503, 504].includes(uploadRes.status))) {
    try {
      const retryRes = await tryMultipartFormData();
      if (retryRes.ok || !uploadRes) {
        uploadRes = retryRes;
      } else if (uploadRes.status >= 500 && retryRes.status < 500) {
        uploadRes = retryRes;
      }
    } catch (err) {
      if (!uploadRes) lastError = err;
    }
  }

  if (!uploadRes) {
    const msg = lastError?.message || "WordPress server unreachable";
    const err: any = new Error(
      msg.toLowerCase().includes("abort")
        ? `Timed out transferring ${safeFileName} (${(params.buffer.byteLength / 1024 / 1024).toFixed(1)}MB) to WordPress.`
        : `WordPress server connection failed while uploading ${safeFileName}: ${msg}`
    );
    err.statusCode = 502;
    throw err;
  }

  const contentType = uploadRes.headers.get("content-type") || "";
  let data: any = null;
  if (contentType.includes("application/json")) {
    data = await uploadRes.json().catch(() => null);
  } else {
    const text = await uploadRes.text().catch(() => "");
    if (uploadRes.status === 413) {
      const err: any = new Error(
        `WordPress server rejected ${safeFileName} (HTTP 413 — exceeds your WordPress PHP upload_max_filesize / Nginx body limit).`
      );
      err.statusCode = 413;
      err.errorCode = "WP_413_TOO_LARGE";
      throw err;
    }
    const err: any = new Error(
      `WordPress returned status ${uploadRes.status}: ${text.slice(0, 120) || uploadRes.statusText}`
    );
    err.statusCode = uploadRes.status;
    throw err;
  }

  if (!uploadRes.ok) {
    let errMsg = data?.message || `Failed to upload to WordPress (HTTP ${uploadRes.status})`;
    if (uploadRes.status === 413) {
      errMsg = `WordPress server rejected ${safeFileName} (HTTP 413 — exceeds WordPress upload_max_filesize).`;
    } else if (uploadRes.status === 401 || uploadRes.status === 403) {
      errMsg = `${errMsg} (HTTP ${uploadRes.status}). Check that "${params.username}" has an active WordPress Application Password and upload_files capability.`;
    }
    const err: any = new Error(errMsg);
    err.statusCode = uploadRes.status;
    if (uploadRes.status === 413) err.errorCode = "WP_413_TOO_LARGE";
    throw err;
  }

  // Update media metadata if provided
  const meta = params.meta;
  if (meta && (meta.title || meta.alt_text || meta.caption || meta.description || meta.tags?.length)) {
    const tagList = Array.isArray(meta.tags) ? meta.tags.map((t) => String(t).trim()).filter(Boolean) : [];
    const tagSuffix = tagList.length > 0 ? `Tags: ${tagList.join(", ")}` : "";
    const fullDescription = meta.description
      ? tagSuffix && !meta.description.toLowerCase().includes("tags:")
        ? `${meta.description}\n\n${tagSuffix}`
        : meta.description
      : tagSuffix;

    const updateData: any = {};
    if (meta.title) updateData.title = meta.title;
    else if (meta.alt_text) updateData.title = meta.alt_text;
    if (meta.alt_text) updateData.alt_text = meta.alt_text;
    if (meta.caption) updateData.caption = meta.caption;
    if (fullDescription) updateData.description = fullDescription;

    const updateController = new AbortController();
    const updateTimeout = setTimeout(() => updateController.abort(), 30_000);
    await fetch(`${cleanUrl}/wp-json/wp/v2/media/${data.id}`, {
      method: "POST",
      signal: updateController.signal,
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(updateData),
    }).catch(() => {});
    clearTimeout(updateTimeout);
  }

  return {
    url: data.source_url,
    id: data.id,
  };
}

function assembleChunksToFile(session: InternalUploadSession): string {
  const chunkDir = getSessionChunkDir(session.id);
  const assembledPath = path.resolve(chunkDir, "assembled.bin");

  if (fs.existsSync(assembledPath) && fs.statSync(assembledPath).size === session.fileSize) {
    return assembledPath;
  }

  const buffers: Buffer[] = [];
  for (let i = 0; i < session.totalChunks; i++) {
    const chunkPath = path.resolve(chunkDir, `chunk_${i}.bin`);
    if (!fs.existsSync(chunkPath)) {
      throw new Error(`Missing chunk ${i + 1} of ${session.totalChunks} for ${session.fileName}.`);
    }
    buffers.push(fs.readFileSync(chunkPath));
  }

  const fullBuffer = Buffer.concat(buffers);
  fs.writeFileSync(assembledPath, fullBuffer);

  // Delete raw chunks immediately after assembly to halve temp disk usage
  for (let i = 0; i < session.totalChunks; i++) {
    const chunkPath = path.resolve(chunkDir, `chunk_${i}.bin`);
    if (fs.existsSync(chunkPath)) {
      fs.unlinkSync(chunkPath);
    }
  }

  return assembledPath;
}

export async function runServerWpTransfer(sessionId: string): Promise<PublicUploadSession | null> {
  if (activeTransfers.has(sessionId)) {
    const current = readSessions().find((s) => s.id === sessionId);
    return current ? toPublicUploadSession(current) : null;
  }

  const sessions = readSessions();
  const initial = sessions.find((s) => s.id === sessionId);
  if (!initial || initial.status === "cancelled") return null;
  if (initial.status === "completed" && initial.wpUrl) {
    return toPublicUploadSession(initial);
  }

  activeTransfers.add(sessionId);
  try {
    updateSessionRecord(sessionId, (s) => ({
      ...s,
      status: "uploading_wp",
      error: undefined,
      errorCode: undefined,
    }));

    const latest = readSessions().find((s) => s.id === sessionId);
    if (!latest || latest.status === "cancelled") return null;

    const assembledPath = assembleChunksToFile(latest);
    const buffer = fs.readFileSync(assembledPath);

    const wpResult = await uploadBufferToWordPress({
      wpUrl: latest.targetSite.wpUrl,
      username: latest.targetSite.username,
      appPassword: latest.targetSite.appPassword,
      buffer,
      fileName: latest.fileName,
      mimeType: latest.mimeType,
      meta: latest.meta,
    });

    const completed = updateSessionRecord(sessionId, (s) => ({
      ...s,
      status: "completed",
      uploadedBytes: s.fileSize,
      wpUrl: wpResult.url,
      wpMediaId: wpResult.id,
      completedAt: Date.now(),
      error: undefined,
      errorCode: undefined,
    }));

    cleanupSessionChunks(sessionId);
    return completed ? toPublicUploadSession(completed) : null;
  } catch (err: any) {
    const msg = err?.message || "Failed to transfer assembled file to WordPress.";
    const failed = updateSessionRecord(sessionId, (s) => ({
      ...s,
      status: "failed",
      error: msg,
      errorCode: err?.errorCode || (err?.statusCode === 413 ? "WP_413_TOO_LARGE" : undefined),
    }));
    // Keep assembled.bin on disk for retry unless cancelled
    return failed ? toPublicUploadSession(failed) : null;
  } finally {
    activeTransfers.delete(sessionId);
  }
}

export async function completeUploadSession(
  sessionId: string,
  options?: { wait?: boolean }
): Promise<PublicUploadSession> {
  const sessions = readSessions();
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) {
    throw new Error("Upload session not found.");
  }
  if (session.status === "cancelled") {
    throw new Error("Upload session was cancelled.");
  }
  if (session.status === "completed" && session.wpUrl) {
    return toPublicUploadSession(session);
  }

  // Verify chunks or assembled file exist before queuing WordPress transfer
  assembleChunksToFile(session);

  const queued = updateSessionRecord(sessionId, (s) => ({
    ...s,
    status: "queued_wp",
    uploadedBytes: s.fileSize,
    error: undefined,
    errorCode: undefined,
  }));

  if (options?.wait) {
    const done = await runServerWpTransfer(sessionId);
    return done || toPublicUploadSession(queued || session);
  }

  // Trigger background WordPress upload asynchronously so client never hits proxy HTTP timeouts
  setImmediate(() => {
    runServerWpTransfer(sessionId).catch((err) => {
      console.warn(`Background WP transfer failed for session ${sessionId}:`, err?.message || err);
    });
  });

  return toPublicUploadSession(queued || session);
}

export function getUploadSession(sessionId: string, userId?: string): PublicUploadSession | null {
  const session = readSessions().find((s) => s.id === sessionId);
  if (!session) return null;
  if (userId && session.userId !== userId) return null;
  return toPublicUploadSession(session);
}

export function listUploadSessions(userId: string): PublicUploadSession[] {
  if (!userId || !isValidUserId(userId)) return [];
  return readSessions()
    .filter((s) => s.userId === userId && s.status !== "cancelled")
    .slice(0, 60)
    .map(toPublicUploadSession);
}

export function cancelUploadSession(sessionId: string, userId: string): boolean {
  const sessions = readSessions();
  const idx = sessions.findIndex((s) => s.id === sessionId && s.userId === userId);
  if (idx === -1) return false;
  sessions[idx] = {
    ...sessions[idx],
    status: "cancelled",
    updatedAt: Date.now(),
  };
  writeSessions(sessions);
  cleanupSessionChunks(sessionId);
  return true;
}

export function resumePendingUploadJobs(): void {
  const sessions = readSessions();
  const pending = sessions.filter(
    (s) => s.status === "queued_wp" || s.status === "uploading_wp"
  );
  if (pending.length === 0) return;
  console.log(`Resuming ${pending.length} pending background WordPress upload(s)...`);
  for (const s of pending) {
    setImmediate(() => {
      runServerWpTransfer(s.id).catch(() => {});
    });
  }
}

export { uploadBufferToWordPress };
