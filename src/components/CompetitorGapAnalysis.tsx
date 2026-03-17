import { useState } from "react";
import { Sparkles, Loader2, Target } from "lucide-react";
import { analyzeCompetitorGap } from "../lib/gemini";

export default function CompetitorGapAnalysis({ siteUrl }: { siteUrl: string }) {
  const [competitors, setCompetitors] = useState("");
  const [gaps, setGaps] = useState<string[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);

  const handleAnalyze = async () => {
    setIsGenerating(true);
    try {
      const compList = competitors.split(",").map(c => c.trim());
      const result = await analyzeCompetitorGap(siteUrl, compList);
      setGaps(result);
    } catch (err) {
      console.error("Failed to analyze competitor gap", err);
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
        className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-lg mb-4 text-sm"
        placeholder="Competitor URLs (comma separated)"
        value={competitors}
        onChange={(e) => setCompetitors(e.target.value)}
      />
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
