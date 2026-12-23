import fs from "fs";
import path from "path";
import {
  AiTaskType,
  BillableTier,
  DEFAULT_FREE_DAILY_REQUEST_LIMIT,
  DEFAULT_FREE_DAILY_TOKEN_LIMIT,
  QuotaSnapshot,
  calculateTokenCost,
  classifyModelBucket,
  getModelRateCard,
} from "../src/lib/aiOptimization";

export interface LedgerUsageEntry {
  id: string;
  userId: string;
  userEmail?: string;
  providerId?: string;
  providerName?: string;
  model: string;
  taskType: AiTaskType | string;
  source: "server_proxy" | "bulk_worker" | "notes_worker" | "seo_ops" | "client";
  promptTokens: number;
  candidatesTokens: number;
  totalTokens: number;
  estimatedCost: number;
  listCost: number;
  billableTier: BillableTier;
  apiKeyTier?: "FREE" | "PAID";
  timestamp: number;
}

export interface CreditConfigState {
  creditBalanceUsd: number;
  creditLimitUsd: number;
  freeDailyTokenLimit: number;
  freeDailyRequestLimit: number;
  preferFreeDailyLimit: boolean;
  spentFromCreditUsd: number;
  lastCreditDepletedAt: number | null;
  lastRateLimitedAt: number | null;
  updatedAt: number;
}

interface UsageLedgerStore {
  creditState: CreditConfigState;
  entries: LedgerUsageEntry[];
}

const DATA_ROOT = path.resolve(process.cwd(), "data");
const LEDGER_FILE = path.resolve(DATA_ROOT, "ai-usage-ledger.json");

const DEFAULT_LEDGER_STORE: UsageLedgerStore = {
  creditState: {
    creditBalanceUsd: 0,
    creditLimitUsd: 0,
    freeDailyTokenLimit: DEFAULT_FREE_DAILY_TOKEN_LIMIT,
    freeDailyRequestLimit: DEFAULT_FREE_DAILY_REQUEST_LIMIT,
    preferFreeDailyLimit: true,
    spentFromCreditUsd: 0,
    lastCreditDepletedAt: null,
    lastRateLimitedAt: null,
    updatedAt: Date.now(),
  },
  entries: [],
};

function ensureLedgerPath(): string {
  const resolved = path.resolve(LEDGER_FILE);
  if (resolved !== DATA_ROOT && !resolved.startsWith(DATA_ROOT + path.sep)) {
    throw new Error("Invalid ledger storage path");
  }
  if (!fs.existsSync(DATA_ROOT)) {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
  }
  return resolved;
}

function readLedger(): UsageLedgerStore {
  try {
    const file = ensureLedgerPath();
    if (!fs.existsSync(file)) {
      return {
        creditState: { ...DEFAULT_LEDGER_STORE.creditState },
        entries: [],
      };
    }
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    return {
      creditState: {
        ...DEFAULT_LEDGER_STORE.creditState,
        ...(parsed?.creditState || {}),
      },
      entries: Array.isArray(parsed?.entries) ? parsed.entries : [],
    };
  } catch {
    return {
      creditState: { ...DEFAULT_LEDGER_STORE.creditState },
      entries: [],
    };
  }
}

function writeLedger(store: UsageLedgerStore): void {
  const file = ensureLedgerPath();
  const tmpFile = `${file}.tmp`;
  const trimmed: UsageLedgerStore = {
    creditState: store.creditState,
    entries: store.entries.slice(0, 1200),
  };
  fs.writeFileSync(tmpFile, JSON.stringify(trimmed, null, 2), "utf8");
  fs.renameSync(tmpFile, file);
}

function startOfTodayTimestamp(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function getQuotaStatus(override?: {
  freeDailyTokenLimit?: number;
  freeDailyRequestLimit?: number;
}): QuotaSnapshot {
  const store = readLedger();
  const cs = store.creditState;
  const todayStart = startOfTodayTimestamp();

  const freeDailyTokenLimit =
    typeof override?.freeDailyTokenLimit === "number" && override.freeDailyTokenLimit >= 0
      ? override.freeDailyTokenLimit
      : cs.freeDailyTokenLimit;
  const freeDailyRequestLimit =
    typeof override?.freeDailyRequestLimit === "number" && override.freeDailyRequestLimit >= 0
      ? override.freeDailyRequestLimit
      : cs.freeDailyRequestLimit;

  let freeDailyTokensUsed = 0;
  let freeDailyRequestsUsed = 0;

  for (const entry of store.entries) {
    if ((entry.timestamp || 0) < todayStart) continue;
    if (entry.billableTier === "free_daily") {
      freeDailyTokensUsed += entry.totalTokens || 0;
      freeDailyRequestsUsed += 1;
    }
  }

  const freeDailyTokensRemaining = Math.max(0, freeDailyTokenLimit - freeDailyTokensUsed);
  const freeDailyRequestsRemaining = Math.max(0, freeDailyRequestLimit - freeDailyRequestsUsed);

  // Depleted if 402 occurred recently (within 30 mins) and user has not updated credit balance since
  const now = Date.now();
  const depletedCooldownMs = 30 * 60 * 1000;
  const recentlyHit402 =
    Boolean(cs.lastCreditDepletedAt) &&
    now - (cs.lastCreditDepletedAt || 0) < depletedCooldownMs &&
    (cs.lastCreditDepletedAt || 0) >= (cs.updatedAt || 0) - 1000;

  const configuredEmpty = cs.creditLimitUsd > 0 && cs.creditBalanceUsd <= 0.0005;
  const paidCreditDepleted = recentlyHit402 || configuredEmpty;

  return {
    freeDailyTokenLimit,
    freeDailyRequestLimit,
    freeDailyTokensUsed,
    freeDailyRequestsUsed,
    freeDailyTokensRemaining,
    freeDailyRequestsRemaining,
    paidCreditDepleted,
    creditBalanceUsd: Math.max(0, Number((cs.creditBalanceUsd || 0).toFixed(4))),
  };
}

export function recordServerAiUsage(params: {
  userId?: string;
  userEmail?: string;
  providerId?: string;
  providerName?: string;
  model: string;
  taskType?: AiTaskType | string;
  source: LedgerUsageEntry["source"];
  promptTokens: number;
  candidatesTokens: number;
  totalTokens?: number;
  hasCustomKey?: boolean;
  forcedTier?: BillableTier;
  apiKeyTier?: "FREE" | "PAID";
}): LedgerUsageEntry {
  const store = readLedger();
  const cs = store.creditState;
  const promptTokens = Math.max(0, Number(params.promptTokens || 0));
  const candidatesTokens = Math.max(0, Number(params.candidatesTokens || 0));
  const totalTokens = Math.max(promptTokens + candidatesTokens, Number(params.totalTokens || 0));

  const todayStart = startOfTodayTimestamp();
  let freeTokensToday = 0;
  let freeReqToday = 0;
  for (const e of store.entries) {
    if ((e.timestamp || 0) >= todayStart && e.billableTier === "free_daily") {
      freeTokensToday += e.totalTokens || 0;
      freeReqToday += 1;
    }
  }

  const rates = getModelRateCard(params.model);
  const withinFreeDaily =
    !params.hasCustomKey &&
    rates.freeTierEligible &&
    cs.preferFreeDailyLimit &&
    freeTokensToday + totalTokens <= cs.freeDailyTokenLimit &&
    freeReqToday + 1 <= cs.freeDailyRequestLimit;

  const billableTier: BillableTier =
    params.apiKeyTier === "FREE"
      ? "free_daily"
      : params.apiKeyTier === "PAID"
        ? "paid_credit"
        : params.forcedTier ||
          (rates.inputPerMillion === 0 && rates.outputPerMillion === 0
            ? "free_daily"
            : withinFreeDaily
              ? "free_daily"
              : "paid_credit");

  const { actualCost: computedCost, listCost } = calculateTokenCost({
    model: params.model,
    promptTokens,
    candidatesTokens,
    billableTier,
  });
  const actualCost = params.apiKeyTier === "FREE" ? 0 : computedCost;

  if (billableTier === "paid_credit" && actualCost > 0) {
    cs.spentFromCreditUsd = Number(((cs.spentFromCreditUsd || 0) + actualCost).toFixed(6));
    if (cs.creditBalanceUsd > 0) {
      cs.creditBalanceUsd = Math.max(0, Number((cs.creditBalanceUsd - actualCost).toFixed(6)));
    }
  }

  const entry: LedgerUsageEntry = {
    id: `usage_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    userId: params.userId || "system",
    userEmail: params.userEmail,
    providerId: params.providerId || "gemini-default",
    providerName: params.providerName || "Google Gemini",
    model: params.model,
    taskType: params.taskType || "utility",
    source: params.source,
    promptTokens,
    candidatesTokens,
    totalTokens,
    estimatedCost: actualCost,
    listCost,
    billableTier,
    ...(params.apiKeyTier ? { apiKeyTier: params.apiKeyTier } : {}),
    timestamp: Date.now(),
  };

  store.entries.unshift(entry);
  writeLedger(store);
  return entry;
}

export function markServerCreditDepleted(): void {
  const store = readLedger();
  const now = Date.now();
  store.creditState.lastCreditDepletedAt = now;
  store.creditState.creditBalanceUsd = 0;
  writeLedger(store);
}

export function markServerRateLimited(): void {
  const store = readLedger();
  store.creditState.lastRateLimitedAt = Date.now();
  writeLedger(store);
}

export function updateCreditConfig(updates: {
  creditBalanceUsd?: number;
  creditLimitUsd?: number;
  freeDailyTokenLimit?: number;
  freeDailyRequestLimit?: number;
  preferFreeDailyLimit?: boolean;
  clearDepletedFlag?: boolean;
}): CreditConfigState {
  const store = readLedger();
  const cs = store.creditState;

  if (typeof updates.creditBalanceUsd === "number" && updates.creditBalanceUsd >= 0) {
    cs.creditBalanceUsd = Number(updates.creditBalanceUsd.toFixed(4));
    if (cs.creditBalanceUsd > 0) {
      cs.lastCreditDepletedAt = null;
    }
  }
  if (typeof updates.creditLimitUsd === "number" && updates.creditLimitUsd >= 0) {
    cs.creditLimitUsd = Number(updates.creditLimitUsd.toFixed(4));
  }
  if (typeof updates.freeDailyTokenLimit === "number" && updates.freeDailyTokenLimit >= 0) {
    cs.freeDailyTokenLimit = Math.round(updates.freeDailyTokenLimit);
  }
  if (typeof updates.freeDailyRequestLimit === "number" && updates.freeDailyRequestLimit >= 0) {
    cs.freeDailyRequestLimit = Math.round(updates.freeDailyRequestLimit);
  }
  if (typeof updates.preferFreeDailyLimit === "boolean") {
    cs.preferFreeDailyLimit = updates.preferFreeDailyLimit;
  }
  if (updates.clearDepletedFlag) {
    cs.lastCreditDepletedAt = null;
    cs.lastRateLimitedAt = null;
  }

  cs.updatedAt = Date.now();
  writeLedger(store);
  return cs;
}

export function getUsageSummary(params?: {
  timeframe?: "24h" | "7d" | "30d" | "all";
  userId?: string;
}) {
  const store = readLedger();
  const timeframe = params?.timeframe || "7d";
  const now = Date.now();
  const cutoff =
    timeframe === "24h"
      ? now - 24 * 60 * 60 * 1000
      : timeframe === "7d"
        ? now - 7 * 24 * 60 * 60 * 1000
        : timeframe === "30d"
          ? now - 30 * 24 * 60 * 60 * 1000
          : 0;

  const filtered = store.entries.filter((e) => {
    if (cutoff && (e.timestamp || 0) < cutoff) return false;
    if (params?.userId && e.userId !== params.userId && e.userId !== "system") return false;
    return true;
  });

  const buckets = {
    flash: 0,
    hydrogen: 0,
    pro: 0,
    image: 0,
    other: 0,
  };

  let totalTokens = 0;
  let freeTierTokens = 0;
  let paidCreditTokens = 0;
  let totalPaidCostUsd = 0;
  let totalListCostUsd = 0;

  for (const e of filtered) {
    const tokens = e.totalTokens || 0;
    totalTokens += tokens;
    const bucket = classifyModelBucket(e.model);
    buckets[bucket] += tokens;

    if (e.billableTier === "free_daily" || e.billableTier === "cached") {
      freeTierTokens += tokens;
    } else {
      paidCreditTokens += tokens;
    }

    totalPaidCostUsd += Number(e.estimatedCost || 0);
    totalListCostUsd += Number(e.listCost ?? e.estimatedCost ?? 0);
  }

  const savedByFreeTierUsd = Math.max(0, totalListCostUsd - totalPaidCostUsd);

  return {
    quotaStatus: getQuotaStatus(),
    creditState: store.creditState,
    summary: {
      totalTokens,
      freeTierTokens,
      paidCreditTokens,
      totalCalls: filtered.length,
      totalPaidCostUsd: Number(totalPaidCostUsd.toFixed(4)),
      totalListCostUsd: Number(totalListCostUsd.toFixed(4)),
      savedByFreeTierUsd: Number(savedByFreeTierUsd.toFixed(4)),
      buckets,
    },
    entries: filtered.slice(0, 150),
  };
}
