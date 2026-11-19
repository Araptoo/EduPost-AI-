import { useState } from "react";
import { BarChart3, Loader2, AlertCircle, Sparkles } from "lucide-react";
import { getPerformanceInsights } from "../lib/gemini";
import { ApiOptimizationSettings } from "../types";

interface PerformanceAnalyticsProps {
  siteId: string;
  siteName?: string;
  siteUrl?: string;
  publishedCount?: number;
  optimization?: ApiOptimizationSettings;
}

export default function PerformanceAnalytics({
  siteId,
  siteName,
  siteUrl,
  publishedCount,
  optimization,
}: PerformanceAnalyticsProps) {
  const [insights, setInsights] = useState<{ insights: string[]; recommendations: string[] } | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState("");

  const handleAnalyze = async () => {
    setIsGenerating(true);
    setError("");
    try {
      const result = await getPerformanceInsights(siteId, optimization, {
        name: siteName,
        url: siteUrl,
        postCount: publishedCount,
      });
      if (result.insights.length === 0 && result.recommendations.length === 0) {
        setError("No insights were returned. Please try again.");
      } else {
        setInsights(result);
      }
    } catch (err: any) {
      const rawMsg = err?.message || "Failed to generate performance insights. Please check your AI provider settings.";
      console.warn("Performance insights failed:", rawMsg);
      const isCreditError =
        err?.isCreditDepleted ||
        err?.status === 402 ||
        rawMsg.toLowerCase().includes("prepayment credits") ||
        rawMsg.includes("402");

      if (isCreditError) {
        setError(
          "Your AI prepayment credits are depleted. Top up credits in AI Studio billing or enable an alternative AI provider in Settings."
        );
      } else {
        setError(rawMsg);
      }
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="p-6 md:p-8 max-w-4xl mx-auto">
      <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
        <div className="mb-5">
          <h3 className="text-base font-bold text-foreground flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-emerald-600" /> Performance Analytics
          </h3>
          <p className="text-xs text-muted-foreground mt-1">
            Generate traffic, CTR, and SEO growth recommendations for{" "}
            <span className="font-medium text-foreground">
              {siteUrl || siteName || "your WordPress publication"}
            </span>
            {typeof publishedCount === "number" ? ` (${publishedCount} published posts)` : ""}.
          </p>
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-destructive/10 border border-destructive/20 flex items-start gap-2 text-xs text-destructive font-medium">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="button"
          onClick={handleAnalyze}
          disabled={isGenerating}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg text-sm font-bold hover:bg-emerald-100 transition-all disabled:opacity-50"
        >
          {isGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
          {isGenerating ? "Generating Performance Insights..." : "Get Insights"}
        </button>

        {insights && (
          <div className="mt-6 pt-5 border-t border-border space-y-5">
            {insights.insights.length > 0 && (
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2.5">
                  Key Insights
                </h4>
                <ul className="space-y-2">
                  {insights.insights.map((item, index) => (
                    <li
                      key={index}
                      className="flex items-start gap-2.5 p-3 rounded-lg bg-background border border-border text-sm text-foreground"
                    >
                      <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-500/15 text-emerald-700 text-xs font-bold shrink-0 mt-0.5">
                        {index + 1}
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {insights.recommendations.length > 0 && (
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2.5">
                  Actionable Recommendations
                </h4>
                <ul className="space-y-2">
                  {insights.recommendations.map((rec, index) => (
                    <li
                      key={index}
                      className="flex items-start gap-2.5 p-3 rounded-lg bg-background border border-border text-sm text-foreground"
                    >
                      <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-info/15 text-info text-xs font-bold shrink-0 mt-0.5">
                        {index + 1}
                      </span>
                      <span>{rec}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
