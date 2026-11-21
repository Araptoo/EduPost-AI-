import React, { useState, useEffect, useMemo } from "react";
import { collection, query, orderBy, limit, onSnapshot, where } from "firebase/firestore";
import { db, auth } from "../lib/firebase";
import { ActivityLog } from "../types";
import { History, Search, Filter, Calendar, AlertCircle } from "lucide-react";

export default function ActivityLogView({ isSuperAdmin = false }: { isSuperAdmin?: boolean }) {
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [actionFilter, setActionFilter] = useState<string>("all");
  const [dateRange, setDateRange] = useState<"all" | "24h" | "7d" | "30d">("all");
  const [showFilters, setShowFilters] = useState(false);

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;
    setErrorMsg("");

    const q = isSuperAdmin
      ? query(collection(db, "activity_logs"), orderBy("timestamp", "desc"), limit(150))
      : query(collection(db, "activity_logs"), where("userId", "==", user.uid), limit(150));

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const logsData = (snapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        })) as ActivityLog[]).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        setLogs(logsData);
        setLoading(false);
      },
      (error) => {
        console.warn("Failed to load activity logs:", error);
        setErrorMsg(error?.message || "Unable to load activity logs.");
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [isSuperAdmin]);

  const uniqueActions = useMemo(() => {
    return Array.from(new Set(logs.map((l) => l.action).filter(Boolean))).sort();
  }, [logs]);

  const filteredLogs = useMemo(() => {
    const now = Date.now();
    const cutoff =
      dateRange === "24h"
        ? now - 24 * 60 * 60 * 1000
        : dateRange === "7d"
          ? now - 7 * 24 * 60 * 60 * 1000
          : dateRange === "30d"
            ? now - 30 * 24 * 60 * 60 * 1000
            : 0;

    return logs.filter((log) => {
      if (cutoff && (log.timestamp || 0) < cutoff) return false;
      if (actionFilter !== "all" && log.action !== actionFilter) return false;
      const q = searchTerm.toLowerCase();
      if (!q) return true;
      return (
        (log.userEmail || "").toLowerCase().includes(q) ||
        (log.action || "").toLowerCase().includes(q) ||
        (log.details || "").toLowerCase().includes(q)
      );
    });
  }, [logs, searchTerm, actionFilter, dateRange]);

  const cycleDateRange = () => {
    const order: Array<"all" | "24h" | "7d" | "30d"> = ["all", "24h", "7d", "30d"];
    setDateRange(order[(order.indexOf(dateRange) + 1) % order.length]);
  };

  return (
    <div className="p-8 max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-3xl font-bold text-foreground flex items-center gap-3">
            <History className="w-8 h-8 text-emerald-500" />
            Activity Log
          </h1>
          <p className="text-muted-foreground mt-1">Track all user actions across the platform</p>
        </div>
      </div>

      {errorMsg && (
        <div className="mb-6 p-4 rounded-2xl bg-destructive/10 border border-destructive/20 text-destructive text-xs font-medium flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="bg-card rounded-3xl shadow-xl border border-border overflow-hidden">
        <div className="p-6 border-b border-border bg-background/50 space-y-4">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="relative flex-1">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
              <input
                type="text"
                placeholder="Search by user, action, or details..."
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
                  showFilters || actionFilter !== "all"
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                    : "bg-card border-border text-muted-foreground hover:bg-background"
                }`}
              >
                <Filter className="w-4 h-4" />
                {actionFilter === "all" ? "Filter" : actionFilter}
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
                onClick={() => setActionFilter("all")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  actionFilter === "all" ? "bg-primary text-white" : "bg-card border border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                All Actions ({logs.length})
              </button>
              {uniqueActions.map((act) => (
                <button
                  key={act}
                  type="button"
                  onClick={() => setActionFilter(act)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider transition-colors ${
                    actionFilter === act ? "bg-emerald-600 text-white" : "bg-card border border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {act}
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
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">User</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Action</th>
                <th className="px-6 py-4 text-xs font-bold text-muted-foreground uppercase tracking-widest border-b border-border">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredLogs.map((log) => (
                <tr key={log.id} className="hover:bg-background/50 transition-colors group">
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm text-muted-foreground">
                      {new Date(log.timestamp).toLocaleString()}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm font-medium text-foreground">{log.userEmail}</div>
                    <div className="text-[10px] text-muted-foreground font-mono">{log.userId}</div>
                  </td>
                  <td className="px-6 py-4">
                    <span className="px-2 py-1 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 rounded-lg text-xs font-bold uppercase tracking-wider">
                      {log.action}
                    </span>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm text-muted-foreground max-w-md truncate group-hover:whitespace-normal group-hover:overflow-visible group-hover:max-w-none transition-all">
                      {log.details}
                    </div>
                  </td>
                </tr>
              ))}
              {filteredLogs.length === 0 && !loading && (
                <tr>
                  <td colSpan={4} className="px-6 py-12 text-center text-muted-foreground">
                    No activity logs found matching your search.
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
