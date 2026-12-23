import fs from "fs";
import path from "path";
import { GoogleGenAI } from "@google/genai";

export type GeminiKeyTier = "FREE" | "PAID";

interface WaterfallState {
  freeCooldownUntil: number;
  exhaustedFreeModels: Record<string, number>;
  updatedAt: number;
}

const DATA_ROOT = path.resolve(process.cwd(), "data");
const STATE_FILE = path.resolve(DATA_ROOT, "gemini-waterfall-state.json");
const RPM_TPM_COOLDOWN_MS = 60_000;

const PAID_ONLY_SUBSTRINGS = [
  "gemini-neon",
  "neon",
  "gemini-carbon",
  "carbon",
  "nano-banana",
  "imagen",
  "-image",
  "image",
];

const FREE_ELIGIBLE_MODELS = new Set([
  "gemini-helium",
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
]);

let memoryState: WaterfallState | null = null;

function readState(): WaterfallState {
  if (memoryState) return memoryState;
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      memoryState = {
        freeCooldownUntil: Number(parsed?.freeCooldownUntil || 0),
        exhaustedFreeModels:
          parsed?.exhaustedFreeModels && typeof parsed.exhaustedFreeModels === "object"
            ? parsed.exhaustedFreeModels
            : {},
        updatedAt: Number(parsed?.updatedAt || Date.now()),
      };
      return memoryState;
    }
  } catch {
    // ignore corrupt cache file
  }
  memoryState = {
    freeCooldownUntil: 0,
    exhaustedFreeModels: {},
    updatedAt: Date.now(),
  };
  return memoryState;
}

function persistState(state: WaterfallState): void {
  memoryState = state;
  try {
    if (!fs.existsSync(DATA_ROOT)) {
      fs.mkdirSync(DATA_ROOT, { recursive: true });
    }
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tmp, STATE_FILE);
  } catch {
    // non-fatal; in-memory state still guards requests
  }
}

function normalizeModelKey(model?: string): string {
  return String(model || "")
    .trim()
    .toLowerCase()
    .replace(/^models\//, "");
}

export function isModelFreeTierEligible(model?: string): boolean {
  const m = normalizeModelKey(model);
  if (!m) return false;
  if (PAID_ONLY_SUBSTRINGS.some((tok) => m.includes(tok))) {
    return false;
  }
  if (FREE_ELIGIBLE_MODELS.has(m)) return true;
  // Also allow explicit variants of eligible families (e.g., previews/dated snapshots)
  return (
    m.includes("helium") ||
    m.includes("hydrogen") ||
    m.includes("3.8-flash") ||
    m.includes("3.5-flash-lite") ||
    m.includes("3.1-flash-lite")
  );
}

export function getNextMidnightPacificMs(nowMs = Date.now()): number {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const wallMs = (utcMs: number) => {
    const parts = fmt.formatToParts(new Date(utcMs));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value || "0");
    const h = get("hour") === 24 ? 0 : get("hour");
    return Date.UTC(get("year"), get("month") - 1, get("day"), h, get("minute"), get("second"));
  };
  const nowParts = fmt.formatToParts(new Date(nowMs));
  const getN = (t: string) => Number(nowParts.find((p) => p.type === t)?.value || "0");
  const nextMidnightWallUtc = Date.UTC(getN("year"), getN("month") - 1, getN("day") + 1, 0, 0, 0);
  const offset1 = wallMs(nowMs) - nowMs;
  const approxUtc = nextMidnightWallUtc - offset1;
  const offset2 = wallMs(approxUtc) - approxUtc;
  return nextMidnightWallUtc - offset2;
}

export function resolveGeminiKeyConfig(customPaidApiKey?: string): {
  freeKey: string;
  paidKey: string;
  hasAnyKey: boolean;
} {
  const freeKey = (process.env.GEMINI_FREE_API_KEY || "").trim();
  const paidKey = (
    customPaidApiKey ||
    process.env.GEMINI_PAID_API_KEY ||
    process.env.GEMINI_API_KEY ||
    process.env.API_KEY ||
    ""
  ).trim();
  return {
    freeKey,
    paidKey,
    hasAnyKey: Boolean(freeKey || paidKey),
  };
}

export function classifyQuota429(err: any): {
  is429: boolean;
  scope: "rpd" | "rpm_tpm" | "unknown";
} {
  const status = Number(err?.status ?? err?.statusCode ?? err?.error?.code ?? 0);
  const raw = `${err?.message || ""} ${err?.statusText || ""} ${JSON.stringify(err?.details || err?.error?.details || "")}`.toLowerCase();
  const is429 =
    status === 429 ||
    raw.includes("429") ||
    raw.includes("resource_exhausted") ||
    raw.includes("too many requests") ||
    raw.includes("quota exceeded");
  if (!is429) {
    return { is429: false, scope: "unknown" };
  }
  const isDaily =
    raw.includes("perday") ||
    raw.includes("per_day") ||
    raw.includes("per day") ||
    raw.includes("requestsperday") ||
    raw.includes("tokensperday") ||
    raw.includes("daily") ||
    /\brpd\b/.test(raw) ||
    raw.includes("quota_metric") && raw.includes("day");
  if (isDaily) {
    return { is429: true, scope: "rpd" };
  }
  const isPerMinute =
    raw.includes("perminute") ||
    raw.includes("per_minute") ||
    raw.includes("per minute") ||
    raw.includes("requestsperminute") ||
    raw.includes("tokensperminute") ||
    /\brpm\b/.test(raw) ||
    /\btpm\b/.test(raw);
  return { is429: true, scope: isPerMinute ? "rpm_tpm" : "unknown" };
}

function createClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });
}

function pruneExpired(state: WaterfallState, now: number): boolean {
  let dirty = false;
  if (state.freeCooldownUntil && state.freeCooldownUntil <= now) {
    state.freeCooldownUntil = 0;
    dirty = true;
  }
  for (const [m, until] of Object.entries(state.exhaustedFreeModels)) {
    if (!until || until <= now) {
      delete state.exhaustedFreeModels[m];
      dirty = true;
    }
  }
  return dirty;
}

export function getWaterfallStatus() {
  const now = Date.now();
  const state = readState();
  if (pruneExpired(state, now)) {
    state.updatedAt = now;
    persistState(state);
  }
  const { freeKey, paidKey } = resolveGeminiKeyConfig();
  return {
    hasFreeKey: Boolean(freeKey),
    hasPaidKey: Boolean(paidKey),
    freeInCooldown: state.freeCooldownUntil > now,
    freeCooldownUntil: state.freeCooldownUntil > now ? state.freeCooldownUntil : null,
    exhaustedFreeModels: { ...state.exhaustedFreeModels },
    nextResetAtPacific: getNextMidnightPacificMs(now),
  };
}

export async function generateContentWithWaterfall<T = any>(params: {
  model: string;
  contents: any;
  config?: any;
  customPaidApiKey?: string;
  forcePaid?: boolean;
}): Promise<{
  response: T;
  keyTier: GeminiKeyTier;
  fellBackToPaid: boolean;
}> {
  const { model, contents, config, customPaidApiKey, forcePaid } = params;
  const modelKey = normalizeModelKey(model);
  const { freeKey, paidKey } = resolveGeminiKeyConfig(customPaidApiKey);
  const now = Date.now();
  const state = readState();
  if (pruneExpired(state, now)) {
    state.updatedAt = now;
    persistState(state);
  }

  const eligible = !forcePaid && isModelFreeTierEligible(modelKey);
  const rpdExhaustedUntil = state.exhaustedFreeModels[modelKey] || 0;
  const inCooldown = state.freeCooldownUntil > now;
  const canTryFree = eligible && Boolean(freeKey) && rpdExhaustedUntil <= now && !inCooldown;

  if (canTryFree) {
    try {
      const freeClient = createClient(freeKey);
      const response = (await freeClient.models.generateContent({
        model,
        contents,
        ...(config !== undefined ? { config } : {}),
      })) as T;
      return { response, keyTier: "FREE", fellBackToPaid: false };
    } catch (err: any) {
      const q = classifyQuota429(err);
      if (q.is429) {
        const hitAt = Date.now();
        if (q.scope === "rpd") {
          const resetAt = getNextMidnightPacificMs(hitAt);
          state.exhaustedFreeModels[modelKey] = resetAt;
          console.warn(
            `[GeminiWaterfall] Free RPD exhausted for "${modelKey}" until ${new Date(resetAt).toISOString()}. Routing to PAID.`
          );
        } else {
          state.freeCooldownUntil = hitAt + RPM_TPM_COOLDOWN_MS;
          console.warn(
            `[GeminiWaterfall] Free ${q.scope.toUpperCase()} 429 for "${modelKey}". Cooling down Free key 60s and retrying on PAID.`
          );
        }
        state.updatedAt = hitAt;
        persistState(state);

        if (paidKey && paidKey !== freeKey) {
          const paidClient = createClient(paidKey);
          const response = (await paidClient.models.generateContent({
            model,
            contents,
            ...(config !== undefined ? { config } : {}),
          })) as T;
          return { response, keyTier: "PAID", fellBackToPaid: true };
        }
      }
      throw err;
    }
  }

  if (!paidKey) {
    if (freeKey) {
      const msg = !eligible
        ? `Model "${model}" has no free tier and GEMINI_PAID_API_KEY is not configured.`
        : rpdExhaustedUntil > now
          ? `Free daily quota exhausted for "${model}" and GEMINI_PAID_API_KEY is not configured.`
          : `Free key is cooling down (429) and GEMINI_PAID_API_KEY is not configured.`;
      throw new Error(msg);
    }
    throw new Error("Gemini API key is missing on the server.");
  }

  const paidClient = createClient(paidKey);
  const response = (await paidClient.models.generateContent({
    model,
    contents,
    ...(config !== undefined ? { config } : {}),
  })) as T;
  return { response, keyTier: "PAID", fellBackToPaid: false };
}
