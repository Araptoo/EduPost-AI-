import { useState } from "react";
import { Sparkles, Loader2, CheckCircle2 } from "lucide-react";
import { generateSEOAnalysis } from "../lib/gemini";
import { ApiOptimizationSettings } from "../types";

export default function SEOSuite({ title, content, optimization }: { title: string; content: string; optimization?: ApiOptimizationSettings }) {
  const [analysis, setAnalysis] = useState<any>(null);
  const [isGenerating, setIsGenerating] = useState(false);

  const handleGenerate = async () => {
    setIsGenerating(true);
    try {
      const result = await generateSEOAnalysis({ title, content }, optimization);
      setAnalysis(result);
    } catch (err) {
      console.error("Failed to generate SEO analysis", err);
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
      <h3 className="text-sm font-bold text-foreground mb-4 flex items-center gap-2">
        <Sparkles className="w-4 h-4 text-emerald-500" /> SEO Suite
      </h3>
      <button
        onClick={handleGenerate}
        disabled={isGenerating}
        className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-emerald-50 text-emerald-700 rounded-lg text-sm font-bold hover:bg-emerald-100 transition-all disabled:opacity-50 mb-4"
      >
        {isGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
        Analyze SEO
      </button>

      {analysis && (
        <div className="space-y-4 text-xs">
          <div>
            <div className="font-bold text-foreground mb-1">Keywords</div>
            <div className="flex flex-wrap gap-1">
              {analysis.keywords.map((k: string) => (
                <span key={k} className="px-2 py-1 bg-muted rounded-full text-muted-foreground">{k}</span>
              ))}
            </div>
          </div>
          <div>
            <div className="font-bold text-foreground mb-1">Meta Description</div>
            <p className="text-muted-foreground">{analysis.metaDescription}</p>
          </div>
          <div>
            <div className="font-bold text-foreground mb-1">Readability Score: {analysis.readabilityScore}/100</div>
          </div>
          <div>
            <div className="font-bold text-foreground mb-1">Suggestions</div>
            <ul className="list-disc list-inside text-muted-foreground space-y-1">
              {analysis.suggestions.map((s: string, i: number) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
