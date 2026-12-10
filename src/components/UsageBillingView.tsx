import { useState, useEffect, useMemo } from "react";
import {
  BarChart3,
  Coins,
  TrendingDown,
  Zap,
  AlertCircle,
  Filter,
  ShieldCheck,
  RefreshCw,
  CheckCircle2,
} from "lucide-react";
import { collection, query, where, limit, getDocs } from "firebase/firestore";
import { db, auth } from "../lib/firebase";
import { ApiUsage } from "../types";
import {
  QuotaSnapshot,
  calculateTokenCost,
  classifyModelBucket,
} from "../lib/aiOptimization";
import { refreshQuotaSnapshot } from "../lib/ai";

interface MergedUsageRow extends ApiUsage {
  sourceLabel?: string;
}

interface ServerUsageResponse {
  quotaStatus: QuotaSnapshot;
  creditState: {
    creditBalanceUsd: number;
    creditLimitUsd: number;
    freeDailyTokenLimit: number;
    freeDailyRequestLimit: number;
    preferFreeDailyLimit: boolean;
    spentFromCreditUsd: number;
    lastCreditDepletedAt: number | null;
    lastRateLimitedAt: number | null;
    updatedAt: number;
  };
  entries: Array<{
    id: string;
    userId: string;
    userEmail?: string;
    providerId?: string;
    model: string;
    taskType?: string;
    source: "server_proxy" | "bulk_worker" | "notes_worker" | "seo_ops" | "client";
    promptTokens: number;
    candidatesTokens: number;
    totalTokens: number;
    estimatedCost: number;
    listCost: number;
    billableTier: "free_daily" | "paid_credit" | "cached";
    timestamp: number;
  }>;
}

const SOURCE_LABELS: Record<string, string> = {
  server_proxy: "App / Editor",
  bulk_worker: "Bulk Worker",
  notes_worker: "Notes Worker",
  seo_ops: "SEO Ops",
  client: "Client",
};

export default function UsageBillingView() {
  const [usage, setUsage] = useState<MergedUsageRow[]>([]);
  const [quotaStatus, setQuotaStatus] = useState<QuotaSnapshot | null>(null);
  const [creditInput, setCreditInput] = useState<string>("");
  const [savingCredit, setSavingCredit] = useState(false);
  const [creditNotice, setCreditNotice] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [timeframe, setTimeframe] = useState<"24h" | "7d" | "30d">("7d");

  useEffect(() => {
    fetchUsage();
  }, [timeframe]);

  const fetchUsage = async () => {
    const user = auth.currentUser;
    if (!user) return;
    setLoading(true);
    try {
      const now = Date.now();
      const cutoff =
        timeframe === "24h"
          ? now - 24 * 60 * 60 * 1000
          : timeframe === "7d"
            ? now - 7 * 24 * 60 * 60 * 1000
            : now - 30 * 24 * 60 * 60 * 1000;

      const [fsSnap, serverRes] = await Promise.all([
        getDocs(
          query(
            collection(db, "api_usage"),
            where("userId", "==", user.uid),
            limit(500)
          )
        ).catch(() => null),
        fetch(
          `/api/ai/usage-summary?timeframe=${timeframe}&userId=${encodeURIComponent(
            user.uid
          )}`
        )
          .then((r) => (r.ok ? (r.json() as Promise<ServerUsageResponse>) : null))
          .catch(() => null),
      ]);

      if (serverRes?.quotaStatus) {
        setQuotaStatus(serverRes.quotaStatus);
        setCreditInput(String(serverRes.creditState?.creditBalanceUsd ?? serverRes.quotaStatus.creditBalanceUsd ?? 0));
      }

      const serverRows: MergedUsageRow[] = (serverRes?.entries || []).map((e) => ({
        id: e.id,
        userId: e.userId,
        userEmail: e.userEmail,
        providerId: e.providerId,
        model: e.model,
        taskType: e.taskType,
        billableTier: e.billableTier,
        source: e.source,
        sourceLabel: SOURCE_LABELS[e.source] || e.source,
        promptTokens: e.promptTokens || 0,
        candidatesTokens: e.candidatesTokens || 0,
        totalTokens: e.totalTokens || 0,
        estimatedCost: e.estimatedCost,
        listCost: e.listCost,
        timestamp: e.timestamp,
      }));

      const fsRows: MergedUsageRow[] = (fsSnap?.docs || [])
        .map((doc) => ({ id: doc.id, ...(doc.data() as Omit<ApiUsage, "id">) }))
        .filter((u) => (u.timestamp || 0) >= cutoff)
        .filter((fsItem) => {
          // Avoid double-counting client /api/ai calls that are already in the server ledger
          return !serverRows.some(
            (srv) =>
              srv.source === "server_proxy" &&
              srv.model === fsItem.model &&
              Math.abs((srv.totalTokens || 0) - (fsItem.totalTokens || 0)) <= 5 &&
              Math.abs((srv.timestamp || 0) - (fsItem.timestamp || 0)) <= 10_000
          );
        })
        .map((u) => ({
          ...u,
          sourceLabel: SOURCE_LABELS[u.source || "client"] || "Client",
        }));

      const merged = [...serverRows, ...fsRows].sort(
        (a, b) => (b.timestamp || 0) - (a.timestamp || 0)
      );
      setUsage(merged);
    } catch (err) {
      console.error("Failed to fetch usage data", err);
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateCredit = async (clearDepletedFlag = false) => {
    setSavingCredit(true);
    setCreditNotice("");
    try {
      const parsedCredit = Math.max(0, Number(creditInput) || 0);
      const res = await fetch("/api/ai/credit-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          creditBalanceUsd: parsedCredit,
          creditLimitUsd: parsedCredit,
          clearDepletedFlag: clearDepletedFlag || parsedCredit > 0,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.quotaStatus) {
          setQuotaStatus(data.quotaStatus);
        }
        await refreshQuotaSnapshot(true);
        setCreditNotice(
          clearDepletedFlag
            ? "Credit balance synced and 402 cooldown cleared."
            : "Available credit balance updated."
        );
      }
    } catch (err) {
      console.warn("Failed to update credit config:", err);
    } finally {
      setSavingCredit(false);
    }
  };

  const metrics = useMemo(() => {
    let totalTokens = 0;
    let freeTierTokens = 0;
    let paidTokens = 0;
    let flashTokens = 0;
    let hydrogenTokens = 0;
    let proAndOtherTokens = 0;
    let imageTokens = 0;
    let paidCostUsd = 0;
    let listCostUsd = 0;

    for (const u of usage) {
      const tokens = u.totalTokens || 0;
      totalTokens += tokens;

      const bucket = classifyModelBucket(u.model);
      if (bucket === "flash") flashTokens += tokens;
      else if (bucket === "hydrogen") hydrogenTokens += tokens;
      else if (bucket === "image") imageTokens += tokens;
      else proAndOtherTokens += tokens;

      const tier = u.billableTier;
      if (tier === "free_daily" || tier === "cached") {
        freeTierTokens += tokens;
      } else {
        paidTokens += tokens;
      }

      const calculated = calculateTokenCost({
        model: u.model,
        promptTokens: u.promptTokens,
        candidatesTokens: u.candidatesTokens,
        billableTier: tier,
      });

      paidCostUsd +=
        typeof u.estimatedCost === "number" ? u.estimatedCost : calculated.actualCost;
      listCostUsd +=
        typeof u.listCost === "number" ? u.listCost : calculated.listCost;
    }

    const savedUsd = Math.max(0, listCostUsd - paidCostUsd);
    return {
      totalTokens,
      freeTierTokens,
      paidTokens,
      flashTokens,
      hydrogenTokens,
      proAndOtherTokens,
      imageTokens,
      paidCostUsd,
      listCostUsd,
      savedUsd,
    };
  }, [usage]);

  const freePct = quotaStatus?.freeDailyTokenLimit
    ? Math.min(
        100,
        Math.round(
          (quotaStatus.freeDailyTokensUsed / quotaStatus.freeDailyTokenLimit) * 100
        )
      )
    : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-foreground">Usage & Billing</h2>
          <p className="text-sm text-muted-foreground">
            Tracks client + background server AI calls, Free Daily Tier usage, and available credits.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={fetchUsage}
            className="p-2 rounded-xl border border-border bg-card hover:bg-muted text-muted-foreground transition-colors"
            title="Refresh live usage ledger"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          </button>
          <div className="flex bg-muted p-1 rounded-xl">
            {(["24h", "7d", "30d"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTimeframe(t)}
                className={`px-4 py-1.5 text-xs font-bold rounded-lg transition-all ${
                  timeframe === t
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Free Daily Quota + Credit Balance Status */}
      {quotaStatus && (
        <div
          className={`rounded-2xl border p-5 space-y-4 ${
            quotaStatus.paidCreditDepleted
              ? "bg-destructive/10 border-destructive/30"
              : "bg-emerald-500/5 border-emerald-500/20"
          }`}
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                {quotaStatus.paidCreditDepleted ? (
                  <AlertCircle className="w-5 h-5 text-destructive shrink-0" />
                ) : (
                  <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                )}
                <h3 className="text-sm font-bold text-foreground">
                  {quotaStatus.paidCreditDepleted
                    ? "Prepaid Credit Depleted (402) — Running in Free-Tier Fallback Mode"
                    : quotaStatus.freeDailyTokensRemaining > 0
                      ? "Free Daily Limit Active (Prioritized Before Credits)"
                      : "Free Daily Limit Reached — Using Available Credit"}
                </h3>
              </div>
              <p className="text-xs text-muted-foreground">
                Today&apos;s Free Quota:{" "}
                <strong className="text-foreground">
                  {quotaStatus.freeDailyTokensUsed.toLocaleString()} /{" "}
                  {quotaStatus.freeDailyTokenLimit.toLocaleString()}
                </strong>{" "}
                tokens ({quotaStatus.freeDailyRequestsUsed} /{" "}
                {quotaStatus.freeDailyRequestLimit} requests) &bull; Remaining Credit:{" "}
                <strong className="text-foreground">
                  ${quotaStatus.creditBalanceUsd.toFixed(4)}
                </strong>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center bg-card border border-border rounded-xl px-2.5 py-1.5">
                <span className="text-xs text-muted-foreground mr-1">$</span>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={creditInput}
                  onChange={(e) => setCreditInput(e.target.value)}
                  className="w-20 text-xs font-bold bg-transparent outline-none text-foreground"
                  aria-label="Available credit balance USD"
                />
              </div>
              <button
                type="button"
                disabled={savingCredit}
                onClick={() => handleUpdateCredit(false)}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-card border border-border hover:bg-muted text-foreground transition-colors"
              >
                Update Credit
              </button>
              {quotaStatus.paidCreditDepleted && (
                <button
                  type="button"
                  disabled={savingCredit}
                  onClick={() => handleUpdateCredit(true)}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
                >
                  Reset 402 Lock
                </button>
              )}
            </div>
          </div>

          <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
            <div
              className={`h-full transition-all ${
                freePct >= 95
                  ? "bg-warning"
                  : "bg-emerald-500"
              }`}
              style={{ width: `${freePct}%` }}
            />
          </div>

          {creditNotice && (
            <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{creditNotice}</span>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-card p-6 rounded-2xl border border-border shadow-sm">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 flex items-center justify-center">
              <Coins className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
            </div>
            <h3 className="font-bold text-foreground">Paid Credit Spend</h3>
          </div>
          <p className="text-3xl font-bold text-foreground">
            ${metrics.paidCostUsd.toFixed(4)}
          </p>
          <p className="text-xs text-muted-foreground mt-1">
            Saved{" "}
            <span className="text-emerald-600 dark:text-emerald-400 font-bold">
              ${metrics.savedUsd.toFixed(4)}
            </span>{" "}
            via Free Daily Limit &amp; caching
          </p>
        </div>

        <div className="bg-card p-6 rounded-2xl border border-border shadow-sm">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-xl bg-info/10 flex items-center justify-center">
              <BarChart3 className="w-5 h-5 text-info" />
            </div>
            <h3 className="font-bold text-foreground">Total Tokens</h3>
          </div>
          <p className="text-3xl font-bold text-foreground">
            {(metrics.totalTokens / 1000).toFixed(1)}k
          </p>
          <p className="text-xs text-muted-foreground mt-1">
            Free Tier: {(metrics.freeTierTokens / 1000).toFixed(1)}k &bull; Paid:{" "}
            {(metrics.paidTokens / 1000).toFixed(1)}k
          </p>
        </div>

        <div className="bg-card p-6 rounded-2xl border border-border shadow-sm">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-xl bg-info/10 flex items-center justify-center">
              <Zap className="w-5 h-5 text-info" />
            </div>
            <h3 className="font-bold text-foreground">Model Split</h3>
          </div>
          <div className="flex items-center gap-2 mb-2">
            <div className="flex-1 h-2.5 bg-muted rounded-full overflow-hidden flex">
              <div
                className="h-full bg-emerald-400"
                style={{
                  width: `${(metrics.flashTokens / (metrics.totalTokens || 1)) * 100}%`,
                }}
              />
              <div
                className="h-full bg-info"
                style={{
                  width: `${(metrics.hydrogenTokens / (metrics.totalTokens || 1)) * 100}%`,
                }}
              />
              <div
                className="h-full bg-amber-400"
                style={{
                  width: `${(metrics.imageTokens / (metrics.totalTokens || 1)) * 100}%`,
                }}
              />
              <div
                className="h-full bg-purple-400"
                style={{
                  width: `${(metrics.proAndOtherTokens / (metrics.totalTokens || 1)) * 100}%`,
                }}
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] font-bold uppercase tracking-wider">
            <span className="text-emerald-600 dark:text-emerald-400">
              Flash Lite:{" "}
              {((metrics.flashTokens / (metrics.totalTokens || 1)) * 100).toFixed(0)}%
            </span>
            <span className="text-info">
              Hydrogen:{" "}
              {((metrics.hydrogenTokens / (metrics.totalTokens || 1)) * 100).toFixed(0)}%
            </span>
            {metrics.proAndOtherTokens > 0 && (
              <span className="text-purple-500">
                Pro/Other:{" "}
                {((metrics.proAndOtherTokens / (metrics.totalTokens || 1)) * 100).toFixed(0)}%
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="bg-emerald-500/5 border border-emerald-500/20 rounded-2xl p-6 flex items-start gap-4">
        <TrendingDown className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
        <div>
          <h4 className="font-bold text-foreground mb-1">
            Free-First Token Optimization Active
          </h4>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Utilities, research, audits, SEO ops, and short drafts route automatically to{" "}
            <strong className="text-foreground">Gemini 3.1 Flash Lite</strong>, while Gemini 4
            Hydrogen caps thinking tokens to <strong className="text-foreground">LOW</strong> unless
            Quality Mode long-form is selected. Daily free limits are utilized before prepaid credits.
          </p>
        </div>
      </div>

      <div className="bg-card rounded-2xl border border-border shadow-sm overflow-hidden">
        <div className="p-4 border-b border-border bg-background flex items-center justify-between">
          <h3 className="text-sm font-bold text-foreground">Recent AI Calls</h3>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Filter className="w-3 h-3" />
            <span>Showing {Math.min(usage.length, 100)} of {usage.length} calls</span>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest border-b border-border">
                <th className="px-6 py-3">Timestamp</th>
                <th className="px-6 py-3">Source</th>
                <th className="px-6 py-3">Model</th>
                <th className="px-6 py-3">Billing Tier</th>
                <th className="px-6 py-3 text-right">Tokens</th>
                <th className="px-6 py-3 text-right">Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                Array(5)
                  .fill(0)
                  .map((_, i) => (
                    <tr key={i} className="animate-pulse">
                      <td className="px-6 py-4">
                        <div className="h-4 bg-muted rounded w-24" />
                      </td>
                      <td className="px-6 py-4">
                        <div className="h-4 bg-muted rounded w-20" />
                      </td>
                      <td className="px-6 py-4">
                        <div className="h-4 bg-muted rounded w-32" />
                      </td>
                      <td className="px-6 py-4">
                        <div className="h-4 bg-muted rounded w-20" />
                      </td>
                      <td className="px-6 py-4">
                        <div className="h-4 bg-muted rounded w-16 ml-auto" />
                      </td>
                      <td className="px-6 py-4">
                        <div className="h-4 bg-muted rounded w-14 ml-auto" />
                      </td>
                    </tr>
                  ))
              ) : usage.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-6 py-12 text-center text-muted-foreground italic"
                  >
                    No usage data found for this period.
                  </td>
                </tr>
              ) : (
                usage.slice(0, 100).map((u) => {
                  const bucket = classifyModelBucket(u.model);
                  const cost =
                    typeof u.estimatedCost === "number"
                      ? u.estimatedCost
                      : calculateTokenCost({
                          model: u.model,
                          promptTokens: u.promptTokens,
                          candidatesTokens: u.candidatesTokens,
                          billableTier: u.billableTier,
                        }).actualCost;

                  return (
                    <tr key={u.id} className="hover:bg-background transition-colors">
                      <td className="px-6 py-4 text-xs text-muted-foreground whitespace-nowrap">
                        {new Date(u.timestamp).toLocaleString()}
                      </td>
                      <td className="px-6 py-4 text-xs font-medium text-foreground">
                        {u.sourceLabel || "Client"}
                      </td>
                      <td className="px-6 py-4">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            bucket === "flash"
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : bucket === "hydrogen"
                                ? "bg-info/15 text-info"
                                : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          }`}
                        >
                          {u.model}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            u.billableTier === "free_daily" || u.billableTier === "cached"
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {u.billableTier === "free_daily"
                            ? "Free Daily"
                            : u.billableTier === "cached"
                              ? "Cached"
                              : "Credit"}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right font-mono text-xs text-muted-foreground">
                        {(u.totalTokens || 0).toLocaleString()}
                      </td>
                      <td className="px-6 py-4 text-right font-mono text-xs text-foreground">
                        ${cost.toFixed(4)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
