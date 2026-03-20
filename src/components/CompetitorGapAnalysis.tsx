import { useState } from "react";
import { Sparkles, Loader2, Target } from "lucide-react";
import { analyzeCompetitorGap } from "../lib/gemini";
import { ApiOptimizationSettings } from "../types";

export default function CompetitorGapAnalysis({ siteUrl, optimization }: { siteUrl: string, optimization?: ApiOptimizationSettings }) {
  const [competitors, setCompetitors] = useState("");
  const [gaps, setGaps] = useState<string[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState("");

  const handleAnalyze = async () => {
    setIsGenerating(true);
    setError("");
    try {
      const compList = competitors.split(",").map(c => c.trim()).filter(Boolean);
      if (compList.length === 0) {
        throw new Error("Please enter at least one competitor URL");
      }
      const result = await analyzeCompetitorGap(siteUrl, compList, optimization);
      if (result.length === 0) {
        setError("No gaps found or API limit reached. Please try again later.");
      } else {
        setGaps(result);
      }
    } catch (err: any) {
      console.error("Failed to analyze competitor gap", err);
      setError(err.message || "Failed to analyze competitor gap. Please check your API quota.");
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
      <h3 className="text-sm font-bold text-slate-900 mb-4 flex items-center gap-2">
        <Target className="w-4 h-4 text-purple-500" /> Competitor Gap Analysis
      </h3>
      <input
        type="text"
        className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-lg mb-2 text-sm"
        placeholder="Competitor URLs (comma separated)"
        value={competitors}
        onChange={(e) => setCompetitors(e.target.value)}
      />
      {error && <p className="text-[10px] text-red-500 mb-4 font-medium">{error}</p>}
      <button
        onClick={handleAnalyze}
        disabled={isGenerating}
        className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-purple-50 text-purple-700 rounded-lg text-sm font-bold hover:bg-purple-100 transition-all disabled:opacity-50 mb-4"
      >
        {isGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
        Analyze Gaps
      </button>

      {gaps.length > 0 && (
        <ul className="list-disc list-inside text-xs text-slate-600 space-y-1">
          {gaps.map((g, i) => (
            <li key={i}>{g}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
