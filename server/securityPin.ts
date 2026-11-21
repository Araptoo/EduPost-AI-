import crypto from "crypto";
import fs from "fs";
import path from "path";

export interface StoredPinRecord {
  userId: string;
  salt: string;
  hash: string;
  enabled: boolean;
  requireForDelete: boolean;
  requireForCriticalSettings: boolean;
  updatedAt: number;
  failedAttempts?: number;
  lockedUntil?: number;
}

export interface PinStatusResponse {
  configured: boolean;
  enabled: boolean;
  requireForDelete: boolean;
  requireForCriticalSettings: boolean;
  updatedAt?: number;
}

const DATA_ROOT = path.resolve(process.cwd(), "data");
const PINS_FILE = path.resolve(DATA_ROOT, "security-pins.json");

function ensureSafeDataPath(target: string): string {
  const resolved = path.resolve(target);
  if (resolved !== DATA_ROOT && !resolved.startsWith(DATA_ROOT + path.sep)) {
    throw new Error("Invalid storage path");
  }
  if (!fs.existsSync(DATA_ROOT)) {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
  }
  return resolved;
}

export function isValidUserId(userId: unknown): userId is string {
  return typeof userId === "string" && /^[a-zA-Z0-9_:@.\-]{1,128}$/.test(userId.trim());
}

function readPinStore(): Record<string, StoredPinRecord> {
  try {
    const file = ensureSafeDataPath(PINS_FILE);
    if (!fs.existsSync(file)) return {};
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writePinStore(store: Record<string, StoredPinRecord>): void {
  const file = ensureSafeDataPath(PINS_FILE);
  const tmpFile = ensureSafeDataPath(`${PINS_FILE}.tmp`);
  fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2), "utf8");
  fs.renameSync(tmpFile, file);
}

function hashPin(pin: string, saltHex: string): string {
  return crypto.scryptSync(pin, Buffer.from(saltHex, "hex"), 64).toString("hex");
}

function constantTimeVerify(pin: string, record: StoredPinRecord): boolean {
  const candidate = Buffer.from(hashPin(pin, record.salt), "hex");
  const expected = Buffer.from(record.hash, "hex");
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

export function getPinStatus(userId: string): PinStatusResponse {
  if (!isValidUserId(userId)) {
    return {
      configured: false,
      enabled: false,
      requireForDelete: true,
      requireForCriticalSettings: true,
    };
  }
  const store = readPinStore();
  const rec = store[userId.trim()];
  if (!rec) {
    return {
      configured: false,
      enabled: false,
      requireForDelete: true,
      requireForCriticalSettings: true,
    };
  }
  return {
    configured: true,
    enabled: Boolean(rec.enabled),
    requireForDelete: Boolean(rec.requireForDelete),
    requireForCriticalSettings: Boolean(rec.requireForCriticalSettings),
    updatedAt: rec.updatedAt,
  };
}

export function verifyUserPin(userId: string, pin: string): { ok: boolean; statusCode: number; error?: string } {
  if (!isValidUserId(userId)) {
    return { ok: false, statusCode: 400, error: "Invalid user ID." };
  }
  if (typeof pin !== "string" || pin.length < 4 || pin.length > 64) {
    return { ok: false, statusCode: 400, error: "PIN/Password must be between 4 and 64 characters." };
  }

  const key = userId.trim();
  const store = readPinStore();
  const rec = store[key];
  if (!rec) {
    return { ok: false, statusCode: 404, error: "No Security PIN configured for this account." };
  }

  const now = Date.now();
  if (rec.lockedUntil && rec.lockedUntil > now) {
    const secs = Math.ceil((rec.lockedUntil - now) / 1000);
    return { ok: false, statusCode: 429, error: `Too many failed attempts. Please wait ${secs}s before retrying.` };
  }

  const valid = constantTimeVerify(pin, rec);
  if (!valid) {
    const nextAttempts = (rec.failedAttempts || 0) + 1;
    rec.failedAttempts = nextAttempts;
    if (nextAttempts >= 5) {
      rec.lockedUntil = now + 60_000;
      rec.failedAttempts = 0;
    }
    store[key] = rec;
    writePinStore(store);
    return {
      ok: false,
      statusCode: 401,
      error: rec.lockedUntil && rec.lockedUntil > now
        ? "Incorrect PIN. Locked for 60 seconds after 5 failed attempts."
        : "Incorrect Security PIN / Password.",
    };
  }

  rec.failedAttempts = 0;
  rec.lockedUntil = undefined;
  store[key] = rec;
  writePinStore(store);
  return { ok: true, statusCode: 200 };
}

export function setupOrUpdatePin(params: {
  userId: string;
  pin: string;
  currentPin?: string;
  requireForDelete?: boolean;
  requireForCriticalSettings?: boolean;
}): { ok: boolean; statusCode: number; status?: PinStatusResponse; error?: string } {
  const { userId, pin, currentPin, requireForDelete, requireForCriticalSettings } = params;
  if (!isValidUserId(userId)) {
    return { ok: false, statusCode: 400, error: "Invalid user ID." };
  }
  if (typeof pin !== "string" || pin.trim().length < 4 || pin.trim().length > 64) {
    return { ok: false, statusCode: 400, error: "New PIN/Password must be between 4 and 64 characters." };
  }

  const key = userId.trim();
  const store = readPinStore();
  const existing = store[key];

  if (existing) {
    if (!currentPin) {
      return { ok: false, statusCode: 401, error: "Current PIN/Password is required to change your Security PIN." };
    }
    const check = verifyUserPin(key, currentPin);
    if (!check.ok) {
      return { ok: false, statusCode: check.statusCode, error: check.error };
    }
  }

  const salt = crypto.randomBytes(16).toString("hex");
  const cleanPin = pin.trim();
  const hash = hashPin(cleanPin, salt);

  const nextRecord: StoredPinRecord = {
    userId: key,
    salt,
    hash,
    enabled: true,
    requireForDelete: requireForDelete !== undefined ? Boolean(requireForDelete) : (existing?.requireForDelete ?? true),
    requireForCriticalSettings:
      requireForCriticalSettings !== undefined ? Boolean(requireForCriticalSettings) : (existing?.requireForCriticalSettings ?? true),
    updatedAt: Date.now(),
    failedAttempts: 0,
  };

  store[key] = nextRecord;
  writePinStore(store);

  return {
    ok: true,
    statusCode: 200,
    status: {
      configured: true,
      enabled: nextRecord.enabled,
      requireForDelete: nextRecord.requireForDelete,
      requireForCriticalSettings: nextRecord.requireForCriticalSettings,
      updatedAt: nextRecord.updatedAt,
    },
  };
}

export function updatePinPolicy(params: {
  userId: string;
  currentPin: string;
  enabled?: boolean;
  requireForDelete?: boolean;
  requireForCriticalSettings?: boolean;
}): { ok: boolean; statusCode: number; status?: PinStatusResponse; error?: string } {
  const { userId, currentPin, enabled, requireForDelete, requireForCriticalSettings } = params;
  if (!isValidUserId(userId)) {
    return { ok: false, statusCode: 400, error: "Invalid user ID." };
  }
  const check = verifyUserPin(userId, currentPin);
  if (!check.ok) {
    return { ok: false, statusCode: check.statusCode, error: check.error };
  }

  const key = userId.trim();
  const store = readPinStore();
  const existing = store[key];
  if (!existing) {
    return { ok: false, statusCode: 404, error: "No PIN configured." };
  }

  if (enabled !== undefined) existing.enabled = Boolean(enabled);
  if (requireForDelete !== undefined) existing.requireForDelete = Boolean(requireForDelete);
  if (requireForCriticalSettings !== undefined) existing.requireForCriticalSettings = Boolean(requireForCriticalSettings);
  existing.updatedAt = Date.now();

  store[key] = existing;
  writePinStore(store);

  return {
    ok: true,
    statusCode: 200,
    status: {
      configured: true,
      enabled: existing.enabled,
      requireForDelete: existing.requireForDelete,
      requireForCriticalSettings: existing.requireForCriticalSettings,
      updatedAt: existing.updatedAt,
    },
  };
}

export function removeUserPin(userId: string, currentPin: string): { ok: boolean; statusCode: number; error?: string } {
  if (!isValidUserId(userId)) {
    return { ok: false, statusCode: 400, error: "Invalid user ID." };
  }
  const check = verifyUserPin(userId, currentPin);
  if (!check.ok) return check;

  const store = readPinStore();
  delete store[userId.trim()];
  writePinStore(store);
  return { ok: true, statusCode: 200 };
}
