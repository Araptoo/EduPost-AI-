import { useState } from "react";
import { BarChart3, Loader2 } from "lucide-react";
import { getPerformanceInsights } from "../lib/gemini";
import { ApiOptimizationSettings } from "../types";

export default function PerformanceAnalytics({ siteId, optimization }: { siteId: string, optimization?: ApiOptimizationSettings }) {
  const [insights, setInsights] = useState<any>(null);
  const [isGenerating, setIsGenerating] = useState(false);

  const handleAnalyze = async () => {
    setIsGenerating(true);
    try {
      const result = await getPerformanceInsights(siteId, optimization);
      setInsights(result);
    } catch (err) {
      console.error("Failed to get insights", err);
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
      <h3 className="text-sm font-bold text-foreground mb-4 flex items-center gap-2">
        <BarChart3 className="w-4 h-4 text-emerald-500" /> Performance Analytics
      </h3>
      <button
        onClick={handleAnalyze}
        disabled={isGenerating}
        className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-emerald-50 text-emerald-700 rounded-lg text-sm font-bold hover:bg-emerald-100 transition-all disabled:opacity-50 mb-4"
      >
        {isGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : "Get Insights"}
      </button>

      {insights && (
        <div className="space-y-4 text-xs">
          <div>
            <div className="font-bold text-foreground mb-1">Insights</div>
            <ul className="list-disc list-inside text-muted-foreground space-y-1">
              {insights.insights.map((i: string, index: number) => <li key={index}>{i}</li>)}
            </ul>
          </div>
          <div>
            <div className="font-bold text-foreground mb-1">Recommendations</div>
            <ul className="list-disc list-inside text-muted-foreground space-y-1">
              {insights.recommendations.map((r: string, index: number) => <li key={index}>{r}</li>)}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
