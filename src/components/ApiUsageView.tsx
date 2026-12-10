import React, { useState, useEffect, useMemo } from "react";
import { collection, query, orderBy, limit, onSnapshot, where } from "firebase/firestore";
import { db, auth } from "../lib/firebase";
import { ApiUsage } from "../types";
import {
  Activity,
  Search,
  Filter,
  Calendar,
  BarChart3,
  TrendingUp,
  DollarSign,
  AlertCircle,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import {
  QuotaSnapshot,
  calculateTokenCost,
  classifyModelBucket,
} from "../lib/aiOptimization";

interface MergedApiUsage extends ApiUsage {
  sourceLabel?: string;
}

const SOURCE_LABELS: Record<string, string> = {
  server_proxy: "App / Editor",
  bulk_worker: "Bulk Worker",
  notes_worker: "Notes Worker",
  seo_ops: "SEO Ops",
  client: "Client",
};

export default function ApiUsageView({ isSuperAdmin = false }: { isSuperAdmin?: boolean }) {
  const [firestoreUsage, setFirestoreUsage] = useState<ApiUsage[]>([]);
  const [serverEntries, setServerEntries] = useState<MergedApiUsage[]>([]);
  const [quotaStatus, setQuotaStatus] = useState<QuotaSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshingServer, setRefreshingServer] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [modelFilter, setModelFilter] = useState<string>("all");
  const [tierFilter, setTierFilter] = useState<"all" | "free_daily" | "paid_credit">("all");
  const [dateRange, setDateRange] = useState<"all" | "24h" | "7d" | "30d">("all");
  const [showFilters, setShowFilters] = useState(false);

  const loadServerSummary = async () => {
    const user = auth.currentUser;
    if (!user) return;
    setRefreshingServer(true);
    try {
      const qs = new URLSearchParams({
        timeframe: dateRange,
        ...(isSuperAdmin ? {} : { userId: user.uid }),
      });
      const res = await fetch(`/api/ai/usage-summary?${qs.toString()}`);
      if (res.ok) {
        const data = await res.json();
        if (data?.quotaStatus) {
          setQuotaStatus(data.quotaStatus);
        }
        const rows: MergedApiUsage[] = (data?.entries || []).map((e: any) => ({
          id: e.id,
          userId: e.userId || "system",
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
        setServerEntries(rows);
      }
    } catch (err) {
      console.warn("Failed to fetch server AI usage ledger:", err);
    } finally {
      setRefreshingServer(false);
    }
  };

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;
    setErrorMsg("");

    const q = isSuperAdmin
      ? query(collection(db, "api_usage"), orderBy("timestamp", "desc"), limit(200))
      : query(collection(db, "api_usage"), where("userId", "==", user.uid), limit(200));

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const usageData = (snapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        })) as ApiUsage[]).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        setFirestoreUsage(usageData);
        setLoading(false);
      },
      (error) => {
        console.warn("Failed to load API usage:", error);
        setErrorMsg(error?.message || "Unable to load API usage records.");
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [isSuperAdmin]);

  useEffect(() => {
    loadServerSummary();
  }, [dateRange, isSuperAdmin]);

  const usage = useMemo<MergedApiUsage[]>(() => {
    const fsOnly = firestoreUsage
      .filter(
        (fsItem) =>
          !serverEntries.some(
            (srv) =>
              srv.source === "server_proxy" &&
              srv.model === fsItem.model &&
              Math.abs((srv.totalTokens || 0) - (fsItem.totalTokens || 0)) <= 5 &&
              Math.abs((srv.timestamp || 0) - (fsItem.timestamp || 0)) <= 10_000
          )
      )
      .map((u) => ({
        ...u,
        sourceLabel: SOURCE_LABELS[u.source || "client"] || "Client",
      }));

    return [...serverEntries, ...fsOnly].sort(
      (a, b) => (b.timestamp || 0) - (a.timestamp || 0)
    );
  }, [firestoreUsage, serverEntries]);

  const uniqueModels = useMemo(() => {
    return Array.from(new Set(usage.map((u) => u.model).filter(Boolean))).sort();
  }, [usage]);

  const filteredUsage = useMemo(() => {
    const now = Date.now();
    const cutoff =
      dateRange === "24h"
        ? now - 24 * 60 * 60 * 1000
        : dateRange === "7d"
          ? now - 7 * 24 * 60 * 60 * 1000
          : dateRange === "30d"
            ? now - 30 * 24 * 60 * 60 * 1000
            : 0;

    return usage.filter((u) => {
      if (cutoff && (u.timestamp || 0) < cutoff) return false;
      if (modelFilter !== "all" && u.model !== modelFilter) return false;
      if (tierFilter === "free_daily" && u.billableTier !== "free_daily" && u.billableTier !== "cached") {
        return false;
      }
      if (tierFilter === "paid_credit" && (u.billableTier === "free_daily" || u.billableTier === "cached")) {
        return false;
      }
      const q = searchTerm.toLowerCase();
      if (!q) return true;
      return (
        (u.model || "").toLowerCase().includes(q) ||
        (u.userId || "").toLowerCase().includes(q) ||
        (u.sourceLabel || "").toLowerCase().includes(q) ||
        (u.taskType || "").toLowerCase().includes(q) ||
        (u.userEmail && u.userEmail.toLowerCase().includes(q))
      );
    });
  }, [usage, searchTerm, modelFilter, tierFilter, dateRange]);

  const stats = useMemo(() => {
    let totalTokens = 0;
    let freeTierTokens = 0;
    let paidCost = 0;
    let listCost = 0;

    for (const u of filteredUsage) {
      totalTokens += u.totalTokens || 0;
      if (u.billableTier === "free_daily" || u.billableTier === "cached") {
        freeTierTokens += u.totalTokens || 0;
      }
      const calc = calculateTokenCost({
        model: u.model,
        promptTokens: u.promptTokens,
        candidatesTokens: u.candidatesTokens,
        billableTier: u.billableTier,
      });
      paidCost += typeof u.estimatedCost === "number" ? u.estimatedCost : calc.actualCost;
      listCost += typeof u.listCost === "number" ? u.listCost : calc.listCost;
    }

    return {
      totalTokens,
      freeTierTokens,
      avgTokens: filteredUsage.length > 0 ? Math.round(totalTokens / filteredUsage.length) : 0,
      paidCost,
      savedUsd: Math.max(0, listCost - paidCost),
    };
  }, [filteredUsage]);

  const cycleDateRange = () => {
    const order: Array<"all" | "24h" | "7d" | "30d"> = ["all", "24h", "7d", "30d"];
    setDateRange(order[(order.indexOf(dateRange) + 1) % order.length]);
  };

  return (
    <div className="p-8 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold text-foreground flex items-center gap-3">
            <Activity className="w-8 h-8 text-emerald-500" />
            API Usage Tracking
          </h1>
          <p className="text-muted-foreground mt-1">
            Monitor Gemini &amp; provider tokens, Free Daily Quota consumption, and paid credit usage
          </p>
        </div>
        <button
          type="button"
          onClick={loadServerSummary}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-foreground transition-colors"
        >
          <RefreshCw className={`w-4 h-4 ${refreshingServer ? "animate-spin" : ""}`} />
          Sync Server Ledger
        </button>
      </div>

      {quotaStatus && (
        <div
          className={`mb-6 p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            quotaStatus.paidCreditDepleted
              ? "bg-destructive/10 border-destructive/25 text-destructive"
              : "bg-emerald-500/10 border-emerald-500/20 text-foreground"
          }`}
        >
          <div className="flex items-center gap-2.5 text-xs font-medium">
            {quotaStatus.paidCreditDepleted ? (
              <AlertCircle className="w-4 h-4 shrink-0" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            )}
            <span>
              <strong>Free Daily Remaining:</strong>{" "}
              {quotaStatus.freeDailyTokensRemaining.toLocaleString()} /{" "}
              {quotaStatus.freeDailyTokenLimit.toLocaleString()} tokens &bull;{" "}
              {quotaStatus.freeDailyRequestsRemaining} /{" "}
              {quotaStatus.freeDailyRequestLimit} requests &bull;{" "}
              <strong>Available Credit:</strong> ${quotaStatus.creditBalanceUsd.toFixed(4)}
              {quotaStatus.paidCreditDepleted && " (402 Lock Active — using Free Tier fallback)"}
            </span>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="mb-6 p-4 rounded-2xl bg-destructive/10 border border-destructive/20 text-destructive text-xs font-medium flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
        <div className="bg-card p-6 rounded-3xl shadow-xl border border-border">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 bg-emerald-500/15 rounded-xl flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <TrendingUp className="w-5 h-5" />
            </div>
            <span className="text-sm font-bold text-muted-foreground uppercase tracking-widest">Total Tokens</span>
          </div>
          <div className="text-4xl font-black text-foreground tabular-nums">{stats.totalTokens.toLocaleString()}</div>
          <div className="text-xs text-muted-foreground mt-2">
            Across {filteredUsage.length} calls ({stats.freeTierTokens.toLocaleString()} free tier)
          </div>
        </div>
        <div className="bg-card p-6 rounded-3xl shadow-xl border border-border">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 bg-info/10 rounded-xl flex items-center justify-center text-info">
              <BarChart3 className="w-5 h-5" />
            </div>
            <span className="text-sm font-bold text-muted-foreground uppercase tracking-widest">Avg. per Call</span>
          </div>
          <div className="text-4xl font-black text-foreground tabular-nums">{stats.avgTokens.toLocaleString()}</div>
          <div className="text-xs text-muted-foreground mt-2">Tokens per request</div>
        </div>
        <div className="bg-card p-6 rounded-3xl shadow-xl border border-border">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 bg-warning/10 rounded-xl flex items-center justify-center text-warning">
              <DollarSign className="w-5 h-5" />
            </div>
            <span className="text-sm font-bold text-muted-foreground uppercase tracking-widest">Paid Credit Cost</span>
          </div>
          <div className="text-4xl font-black text-foreground tabular-nums">${stats.paidCost.toFixed(4)}</div>
          <div className="text-xs text-muted-foreground mt-2">
            Saved <span className="text-emerald-600 dark:text-emerald-400 font-bold">${stats.savedUsd.toFixed(4)}</span> via free quota
          </div>
        </div>
      </div>

      <div className="bg-card rounded-3xl shadow-xl border border-border overflow-hidden">
        <div className="p-6 border-b border-border bg-background/50 space-y-4">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="relative flex-1">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
              <input
                type="text"
                placeholder="Search by model, source, task, or user ID..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-12 pr-4 py-3 bg-card border border-border rounded-2xl focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setShowFilters(!showFilters)}
                className={`flex items-center gap-2 px-4 py-3 border rounded-2xl transition-colors text-xs font-bold ${
                  showFilters || modelFilter !== "all" || tierFilter !== "all"
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                    : "bg-card border-border text-muted-foreground hover:bg-background"
                }`}
              >
                <Filter className="w-4 h-4" />
                {modelFilter === "all" ? "Filter" : modelFilter}
              </button>
              <button
                type="button"
                onClick={cycleDateRange}
                className={`flex items-center gap-2 px-4 py-3 border rounded-2xl transition-colors text-xs font-bold ${
                  dateRange !== "all"
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                    : "bg-card border-border text-muted-foreground hover:bg-background"
                }`}
              >
                <Calendar className="w-4 h-4" />
                {dateRange === "all" ? "All Time" : `Last ${dateRange}`}
              </button>
            </div>
          </div>

          {showFilters && (
            <div className="space-y-2 pt-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mr-1">
                  Tier:
                </span>
                {(
                  [
                    { id: "all", label: "All Tiers" },
                    { id: "free_daily", label: "Free Daily" },
                    { id: "paid_credit", label: "Paid Credit" },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTierFilter(t.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                      tierFilter === t.id
                        ? "bg-emerald-600 text-white"
                        : "bg-card border border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setModelFilter("all")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                    modelFilter === "all" ? "bg-primary text-white" : "bg-card border border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  All Models ({usage.length})
                </button>
                {uniqueModels.map((mod) => (
                  <button
                    key={mod}
                    type="button"
                    onClick={() => setModelFilter(mod)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                      modelFilter === mod ? "bg-emerald-600 text-white" : "bg-card border border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {mod}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-background/50">
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Timestamp</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Model</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Source / Tier</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Prompt</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Candidates</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Total</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Cost</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">User</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredUsage.map((u) => {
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
                  <tr key={u.id} className="hover:bg-background/50 transition-colors group">
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm text-muted-foreground">
                        {new Date(u.timestamp).toLocaleString()}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="text-sm font-bold text-foreground">{u.model}</div>
                      {u.taskType && (
                        <div className="text-[10px] text-muted-foreground uppercase">{u.taskType}</div>
                      )}
                    </td>
                    <td className="px-6 py-4">
                      <div className="text-xs font-medium text-foreground">{u.sourceLabel || "Client"}</div>
                      <span
                        className={`inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                          u.billableTier === "free_daily" || u.billableTier === "cached"
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : bucket === "hydrogen"
                              ? "bg-info/15 text-info"
                              : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {u.billableTier === "free_daily"
                          ? "Free Daily"
                          : u.billableTier === "cached"
                            ? "Cached"
                            : "Paid Credit"}
                      </span>
                    </td>
                    <td className="px-6 py-4">
                      <div className="text-sm text-muted-foreground">{(u.promptTokens || 0).toLocaleString()}</div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="text-sm text-muted-foreground">{(u.candidatesTokens || 0).toLocaleString()}</div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="text-sm font-bold text-emerald-600">{(u.totalTokens || 0).toLocaleString()}</div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="text-sm font-mono text-foreground">${cost.toFixed(4)}</div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="text-sm text-foreground font-medium">{u.userEmail || (u.userId === "system" ? "Background Worker" : "Unknown")}</div>
                      <div className="text-[10px] text-muted-foreground font-mono">{u.userId}</div>
                    </td>
                  </tr>
                );
              })}
              {filteredUsage.length === 0 && !loading && (
                <tr>
                  <td colSpan={8} className="px-6 py-12 text-center text-muted-foreground">
                    No API usage records found matching your search.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
