import { useEffect, useState } from "react";
import { Sparkles, Loader2, Target, AlertCircle, Globe, Plus } from "lucide-react";
import { analyzeCompetitorGap } from "../lib/gemini";
import { ApiOptimizationSettings, Competitor } from "../types";

interface CompetitorGapAnalysisProps {
  siteUrl: string;
  optimization?: ApiOptimizationSettings;
  savedCompetitors?: Competitor[];
}

export default function CompetitorGapAnalysis({
  siteUrl,
  optimization,
  savedCompetitors = [],
}: CompetitorGapAnalysisProps) {
  const [competitors, setCompetitors] = useState(() =>
    savedCompetitors.map((c) => c.url).filter(Boolean).join(", ")
  );
  const [hasEdited, setHasEdited] = useState(false);
  const [gaps, setGaps] = useState<string[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!hasEdited && !competitors.trim() && savedCompetitors.length > 0) {
      setCompetitors(savedCompetitors.map((c) => c.url).filter(Boolean).join(", "));
    }
  }, [savedCompetitors, hasEdited, competitors]);

  const handleAddSavedCompetitor = (url: string) => {
    const existing = competitors
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    if (!existing.includes(url)) {
      const next = [...existing, url].join(", ");
      setCompetitors(next);
      setHasEdited(true);
      setError("");
    }
  };

  const handleAnalyze = async () => {
    const compList = competitors
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);

    if (compList.length === 0) {
      setError("Please enter at least one competitor URL (comma separated).");
      return;
    }

    setIsGenerating(true);
    setError("");
    try {
      const result = await analyzeCompetitorGap(siteUrl, compList, optimization);
      if (result.length === 0) {
        setError("No content gaps were returned. Try specifying a more specific competitor URL.");
      } else {
        setGaps(result);
      }
    } catch (err: any) {
      const rawMsg = err?.message || "Failed to analyze competitor gap. Please check your AI provider settings.";
      console.warn("Competitor gap analysis failed:", rawMsg);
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
            <Target className="w-5 h-5 text-info" /> Competitor Gap Analysis
          </h3>
          <p className="text-xs text-muted-foreground mt-1">
            Compare {siteUrl ? <span className="font-medium text-foreground">{siteUrl}</span> : "your publication"} against competitor domains to discover uncovered topics.
          </p>
        </div>

        <label className="block text-xs font-semibold text-foreground mb-1.5">
          Competitor URLs
        </label>
        <input
          type="text"
          className="w-full px-4 py-2.5 bg-background border border-border rounded-lg mb-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-info/40"
          placeholder="e.g. https://teacher.co.ke, https://kenyans.co.ke (comma separated)"
          value={competitors}
          onChange={(e) => {
            setCompetitors(e.target.value);
            setHasEdited(true);
            if (error) setError("");
          }}
        />

        {savedCompetitors.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Globe className="w-3.5 h-3.5" /> Saved:
            </span>
            {savedCompetitors.map((comp) => (
              <button
                key={comp.id}
                type="button"
                onClick={() => handleAddSavedCompetitor(comp.url)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-muted hover:bg-muted/80 text-foreground border border-border transition-colors"
              >
                <Plus className="w-3 h-3 text-info" />
                {comp.name || comp.url}
              </button>
            ))}
          </div>
        )}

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
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-info/15 text-info border border-info/25 rounded-lg text-sm font-bold hover:bg-info/25 transition-all disabled:opacity-50"
        >
          {isGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
          {isGenerating ? "Analyzing Competitor Gaps..." : "Analyze Gaps"}
        </button>

        {gaps.length > 0 && (
          <div className="mt-6 pt-5 border-t border-border">
            <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-3">
              Identified Topic Opportunities ({gaps.length})
            </h4>
            <ul className="space-y-2">
              {gaps.map((g, i) => (
                <li
                  key={i}
                  className="flex items-start gap-2.5 p-3 rounded-lg bg-background border border-border text-sm text-foreground"
                >
                  <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-info/15 text-info text-xs font-bold shrink-0 mt-0.5">
                    {i + 1}
                  </span>
                  <span>{g}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
