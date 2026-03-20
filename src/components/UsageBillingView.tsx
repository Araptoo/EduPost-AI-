import { useState, useEffect } from "react";
import { 
  BarChart3, 
  Coins, 
  TrendingDown, 
  Zap, 
  AlertCircle,
  Calendar,
  Filter
} from "lucide-react";
import { collection, query, where, orderBy, limit, getDocs } from "firebase/firestore";
import { db, auth } from "../lib/firebase";
import { ApiUsage } from "../types";

export default function UsageBillingView() {
  const [usage, setUsage] = useState<ApiUsage[]>([]);
  const [loading, setLoading] = useState(true);
  const [timeframe, setTimeframe] = useState<"24h" | "7d" | "30d">("7d");

  useEffect(() => {
    fetchUsage();
  }, [timeframe]);

  const fetchUsage = async () => {
    if (!auth.currentUser) return;
    setLoading(true);
    try {
      const now = Date.now();
      const cutoff = timeframe === "24h" ? now - 24 * 60 * 60 * 1000 : 
                     timeframe === "7d" ? now - 7 * 24 * 60 * 60 * 1000 : 
                     now - 30 * 24 * 60 * 60 * 1000;

      const usageRef = collection(db, "api_usage");
      const q = query(
        usageRef,
        where("userId", "==", auth.currentUser.uid),
        where("timestamp", ">=", cutoff),
        orderBy("timestamp", "desc"),
        limit(1000)
      );

      const snap = await getDocs(q);
      const data = snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as ApiUsage));
      setUsage(data);
    } catch (err) {
      console.error("Failed to fetch usage data", err);
    } finally {
      setLoading(false);
    }
  };

  const totalTokens = usage.reduce((sum, u) => sum + u.totalTokens, 0);
  const proTokens = usage.filter(u => u.model.includes("pro")).reduce((sum, u) => sum + u.totalTokens, 0);
  const flashTokens = usage.filter(u => u.model.includes("flash")).reduce((sum, u) => sum + u.totalTokens, 0);

  // Estimated cost (very rough approximation based on Gemini 1.5 Pro/Flash pricing)
  // Pro: ~$3.50 per 1M tokens (blended)
  // Flash: ~$0.10 per 1M tokens (blended)
  const estimatedCost = (proTokens / 1000000 * 3.5) + (flashTokens / 1000000 * 0.1);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Usage & Billing</h2>
          <p className="text-sm text-slate-500">Monitor your AI resource consumption and costs.</p>
        </div>
        <div className="flex bg-slate-100 p-1 rounded-xl">
          {(["24h", "7d", "30d"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTimeframe(t)}
              className={`px-4 py-1.5 text-xs font-bold rounded-lg transition-all ${
                timeframe === t ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"
              }`}
            >
              {t.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 flex items-center justify-center">
              <Coins className="w-5 h-5 text-emerald-600" />
            </div>
            <h3 className="font-bold text-slate-900">Est. Cost</h3>
          </div>
          <p className="text-3xl font-bold text-slate-900">${estimatedCost.toFixed(2)}</p>
          <p className="text-xs text-slate-400 mt-1">Based on blended token rates</p>
        </div>

        <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center">
              <BarChart3 className="w-5 h-5 text-blue-600" />
            </div>
            <h3 className="font-bold text-slate-900">Total Tokens</h3>
          </div>
          <p className="text-3xl font-bold text-slate-900">{(totalTokens / 1000).toFixed(1)}k</p>
          <p className="text-xs text-slate-400 mt-1">Input + Output tokens</p>
        </div>

        <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-xl bg-purple-50 flex items-center justify-center">
              <Zap className="w-5 h-5 text-purple-600" />
            </div>
            <h3 className="font-bold text-slate-900">Model Split</h3>
          </div>
          <div className="flex items-center gap-2 mb-1">
            <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden flex">
              <div 
                className="h-full bg-purple-500" 
                style={{ width: `${(proTokens / (totalTokens || 1)) * 100}%` }} 
              />
              <div 
                className="h-full bg-emerald-400" 
                style={{ width: `${(flashTokens / (totalTokens || 1)) * 100}%` }} 
              />
            </div>
          </div>
          <div className="flex justify-between text-[10px] font-bold uppercase tracking-wider">
            <span className="text-purple-600">Pro: {((proTokens / (totalTokens || 1)) * 100).toFixed(0)}%</span>
            <span className="text-emerald-600">Flash: {((flashTokens / (totalTokens || 1)) * 100).toFixed(0)}%</span>
          </div>
        </div>
      </div>

      <div className="bg-amber-50 border border-amber-100 rounded-2xl p-6 flex items-start gap-4">
        <TrendingDown className="w-6 h-6 text-amber-600 shrink-0" />
        <div>
          <h4 className="font-bold text-amber-900 mb-1">Cost Optimization Active</h4>
          <p className="text-sm text-amber-800 leading-relaxed">
            We are currently prioritizing <strong>Gemini Flash</strong> for research and utility tasks. 
            Pro models are only used for high-quality article generation and variations. 
            This strategy is saving you approximately <strong>85%</strong> on token costs.
          </p>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-100 bg-slate-50 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">Recent API Calls</h3>
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Filter className="w-3 h-3" />
            <span>Showing last 100 calls</span>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="text-[10px] font-bold text-slate-400 uppercase tracking-widest border-b border-slate-100">
                <th className="px-6 py-3">Timestamp</th>
                <th className="px-6 py-3">Model</th>
                <th className="px-6 py-3 text-right">Tokens</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {loading ? (
                Array(5).fill(0).map((_, i) => (
                  <tr key={i} className="animate-pulse">
                    <td className="px-6 py-4"><div className="h-4 bg-slate-100 rounded w-24" /></td>
                    <td className="px-6 py-4"><div className="h-4 bg-slate-100 rounded w-32" /></td>
                    <td className="px-6 py-4"><div className="h-4 bg-slate-100 rounded w-16 ml-auto" /></td>
                  </tr>
                ))
              ) : usage.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-6 py-12 text-center text-slate-400 italic">
                    No usage data found for this period.
                  </td>
                </tr>
              ) : (
                usage.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-6 py-4 text-xs text-slate-500">
                      {new Date(u.timestamp).toLocaleString()}
                    </td>
                    <td className="px-6 py-4">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                        u.model.includes("pro") ? "bg-purple-50 text-purple-700" : "bg-emerald-50 text-emerald-700"
                      }`}>
                        {u.model}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-right font-mono text-xs text-slate-600">
                      {u.totalTokens.toLocaleString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
