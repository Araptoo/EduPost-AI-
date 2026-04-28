import React, { useState, useEffect } from "react";
import { collection, query, orderBy, limit, onSnapshot, where } from "firebase/firestore";
import { db, auth, handleFirestoreError, OperationType } from "../lib/firebase";
import { ApiUsage } from "../types";
import { Activity, Search, Filter, Calendar, BarChart3, TrendingUp, DollarSign } from "lucide-react";

export default function ApiUsageView({ isSuperAdmin = false }: { isSuperAdmin?: boolean }) {
  const [usage, setUsage] = useState<ApiUsage[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;

    let q = query(
      collection(db, "api_usage"),
      orderBy("timestamp", "desc"),
      limit(100)
    );

    if (!isSuperAdmin) {
      q = query(
        collection(db, "api_usage"),
        where("userId", "==", user.uid),
        orderBy("timestamp", "desc"),
        limit(100)
      );
    }

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const usageData = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as ApiUsage[];
      setUsage(usageData);
      setLoading(loading => false);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "api_usage");
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const totalTokens = usage.reduce((sum, u) => sum + u.totalTokens, 0);
  const avgTokens = usage.length > 0 ? Math.round(totalTokens / usage.length) : 0;
  
  // Estimate cost (rough estimate for Gemini 1.5 Pro/Flash)
  // Pro: $3.50 / 1M input, $10.50 / 1M output
  // Flash: $0.075 / 1M input, $0.30 / 1M output
  const estimatedCost = usage.reduce((sum, u) => {
    if (u.estimatedCost !== undefined) return sum + u.estimatedCost;
    const isPro = u.model.includes("pro");
    const inputRate = isPro ? 3.5 / 1000000 : 0.075 / 1000000;
    const outputRate = isPro ? 10.5 / 1000000 : 0.30 / 1000000;
    return sum + (u.promptTokens * inputRate) + (u.candidatesTokens * outputRate);
  }, 0);

  const filteredUsage = usage.filter(u => 
    u.model.toLowerCase().includes(searchTerm.toLowerCase()) ||
    u.userId.toLowerCase().includes(searchTerm.toLowerCase()) ||
    (u.userEmail && u.userEmail.toLowerCase().includes(searchTerm.toLowerCase()))
  );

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

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
        <div className="bg-card p-6 rounded-3xl shadow-xl border border-border">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 bg-emerald-50 rounded-xl flex items-center justify-center text-emerald-500">
              <TrendingUp className="w-5 h-5" />
            </div>
            <span className="text-sm font-bold text-primary-foreground/70 uppercase tracking-widest">Total Tokens</span>
          </div>
          <div className="text-4xl font-black text-foreground">{totalTokens.toLocaleString()}</div>
          <div className="text-xs text-primary-foreground/70 mt-2">Across last {usage.length} calls</div>
        </div>
        <div className="bg-card p-6 rounded-3xl shadow-xl border border-border">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 bg-info/10 rounded-xl flex items-center justify-center text-info">
              <BarChart3 className="w-5 h-5" />
            </div>
            <span className="text-sm font-bold text-primary-foreground/70 uppercase tracking-widest">Avg. per Call</span>
          </div>
          <div className="text-4xl font-black text-foreground">{avgTokens.toLocaleString()}</div>
          <div className="text-xs text-primary-foreground/70 mt-2">Tokens per request</div>
        </div>
        <div className="bg-card p-6 rounded-3xl shadow-xl border border-border">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 bg-warning/10 rounded-xl flex items-center justify-center text-warning">
              <DollarSign className="w-5 h-5" />
            </div>
            <span className="text-sm font-bold text-primary-foreground/70 uppercase tracking-widest">Est. Cost</span>
          </div>
          <div className="text-4xl font-black text-foreground">${estimatedCost.toFixed(4)}</div>
          <div className="text-xs text-primary-foreground/70 mt-2">Based on current rates</div>
        </div>
      </div>

      <div className="bg-card rounded-3xl shadow-xl border border-border overflow-hidden">
        <div className="p-6 border-b border-border bg-background/50 flex flex-col md:flex-row gap-4">
          <div className="relative flex-1">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-primary-foreground/70" />
            <input
              type="text"
              placeholder="Search by model or user ID..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-12 pr-4 py-3 bg-card border border-border rounded-2xl focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
            />
          </div>
          <div className="flex gap-2">
            <button className="flex items-center gap-2 px-4 py-3 bg-card border border-border rounded-2xl text-muted-foreground hover:bg-background transition-colors">
              <Filter className="w-4 h-4" />
              Filter
            </button>
            <button className="flex items-center gap-2 px-4 py-3 bg-card border border-border rounded-2xl text-muted-foreground hover:bg-background transition-colors">
              <Calendar className="w-4 h-4" />
              Date Range
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-background/50">
                <th className="px-6 py-4 text-xs font-bold text-primary-foreground/70 uppercase tracking-widest border-b border-border">Timestamp</th>
                <th className="px-6 py-4 text-xs font-bold text-primary-foreground/70 uppercase tracking-widest border-b border-border">Model</th>
                <th className="px-6 py-4 text-xs font-bold text-primary-foreground/70 uppercase tracking-widest border-b border-border">Prompt</th>
                <th className="px-6 py-4 text-xs font-bold text-primary-foreground/70 uppercase tracking-widest border-b border-border">Candidates</th>
                <th className="px-6 py-4 text-xs font-bold text-primary-foreground/70 uppercase tracking-widest border-b border-border">Total</th>
                <th className="px-6 py-4 text-xs font-bold text-primary-foreground/70 uppercase tracking-widest border-b border-border">User</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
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
                    <div className="text-sm text-muted-foreground">{u.promptTokens.toLocaleString()}</div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm text-muted-foreground">{u.candidatesTokens.toLocaleString()}</div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm font-bold text-emerald-600">{u.totalTokens.toLocaleString()}</div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm text-foreground font-medium">{u.userEmail || "Unknown"}</div>
                    <div className="text-[10px] text-primary-foreground/70 font-mono">{u.userId}</div>
                  </td>
                </tr>
              ))}
              {filteredUsage.length === 0 && !loading && (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-primary-foreground/70">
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
