import React, { useState, useEffect, useMemo } from "react";
import { collection, query, orderBy, limit, onSnapshot, where } from "firebase/firestore";
import { db, auth } from "../lib/firebase";
import { ApiUsage } from "../types";
import { Activity, Search, Filter, Calendar, BarChart3, TrendingUp, DollarSign, AlertCircle } from "lucide-react";

export default function ApiUsageView({ isSuperAdmin = false }: { isSuperAdmin?: boolean }) {
  const [usage, setUsage] = useState<ApiUsage[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [modelFilter, setModelFilter] = useState<string>("all");
  const [dateRange, setDateRange] = useState<"all" | "24h" | "7d" | "30d">("all");
  const [showFilters, setShowFilters] = useState(false);

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;
    setErrorMsg("");

    const q = isSuperAdmin
      ? query(collection(db, "api_usage"), orderBy("timestamp", "desc"), limit(150))
      : query(collection(db, "api_usage"), where("userId", "==", user.uid), limit(150));

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const usageData = (snapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        })) as ApiUsage[]).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        setUsage(usageData);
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
      const q = searchTerm.toLowerCase();
      if (!q) return true;
      return (
        (u.model || "").toLowerCase().includes(q) ||
        (u.userId || "").toLowerCase().includes(q) ||
        (u.userEmail && u.userEmail.toLowerCase().includes(q))
      );
    });
  }, [usage, searchTerm, modelFilter, dateRange]);

  const totalTokens = filteredUsage.reduce((sum, u) => sum + (u.totalTokens || 0), 0);
  const avgTokens = filteredUsage.length > 0 ? Math.round(totalTokens / filteredUsage.length) : 0;

  const estimatedCost = filteredUsage.reduce((sum, u) => {
    if (u.estimatedCost !== undefined) return sum + u.estimatedCost;
    const isPro = (u.model || "").includes("pro") || (u.model || "").includes("hydrogen");
    const inputRate = isPro ? 3.5 / 1000000 : 0.075 / 1000000;
    const outputRate = isPro ? 10.5 / 1000000 : 0.30 / 1000000;
    return sum + ((u.promptTokens || 0) * inputRate) + ((u.candidatesTokens || 0) * outputRate);
  }, 0);

  const cycleDateRange = () => {
    const order: Array<"all" | "24h" | "7d" | "30d"> = ["all", "24h", "7d", "30d"];
    setDateRange(order[(order.indexOf(dateRange) + 1) % order.length]);
  };

  return (
    <div className="p-8 max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-3xl font-bold text-foreground flex items-center gap-3">
            <Activity className="w-8 h-8 text-emerald-500" />
            API Usage Tracking
          </h1>
          <p className="text-muted-foreground mt-1">Monitor Gemini API consumption and costs</p>
        </div>
      </div>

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
          <div className="text-4xl font-black text-foreground tabular-nums">{totalTokens.toLocaleString()}</div>
          <div className="text-xs text-muted-foreground mt-2">Across {filteredUsage.length} calls</div>
        </div>
        <div className="bg-card p-6 rounded-3xl shadow-xl border border-border">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 bg-info/10 rounded-xl flex items-center justify-center text-info">
              <BarChart3 className="w-5 h-5" />
            </div>
            <span className="text-sm font-bold text-muted-foreground uppercase tracking-widest">Avg. per Call</span>
          </div>
          <div className="text-4xl font-black text-foreground tabular-nums">{avgTokens.toLocaleString()}</div>
          <div className="text-xs text-muted-foreground mt-2">Tokens per request</div>
        </div>
        <div className="bg-card p-6 rounded-3xl shadow-xl border border-border">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 bg-warning/10 rounded-xl flex items-center justify-center text-warning">
              <DollarSign className="w-5 h-5" />
            </div>
            <span className="text-sm font-bold text-muted-foreground uppercase tracking-widest">Est. Cost</span>
          </div>
          <div className="text-4xl font-black text-foreground tabular-nums">${estimatedCost.toFixed(4)}</div>
          <div className="text-xs text-muted-foreground mt-2">Based on current rates</div>
        </div>
      </div>

      <div className="bg-card rounded-3xl shadow-xl border border-border overflow-hidden">
        <div className="p-6 border-b border-border bg-background/50 space-y-4">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="relative flex-1">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
              <input
                type="text"
                placeholder="Search by model or user ID..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-12 pr-4 py-3 bg-card border border-border rounded-2xl focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowFilters(!showFilters)}
                className={`flex items-center gap-2 px-4 py-3 border rounded-2xl transition-colors text-xs font-bold ${
                  showFilters || modelFilter !== "all"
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
            <div className="flex flex-wrap items-center gap-2 pt-2">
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
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-background/50">
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Timestamp</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Model</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Prompt</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Candidates</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Total</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">User</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredUsage.map((u) => (
                <tr key={u.id} className="hover:bg-background/50 transition-colors group">
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm text-muted-foreground">
                      {new Date(u.timestamp).toLocaleString()}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm font-bold text-foreground">{u.model}</div>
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
                    <div className="text-sm text-foreground font-medium">{u.userEmail || "Unknown"}</div>
                    <div className="text-[10px] text-muted-foreground font-mono">{u.userId}</div>
                  </td>
                </tr>
              ))}
              {filteredUsage.length === 0 && !loading && (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-muted-foreground">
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
