import { useState } from "react";
import { Sparkles, Loader2, Link } from "lucide-react";
import { generateInternalLinkSuggestions } from "../lib/gemini";
import { ArticleDraft, ApiOptimizationSettings } from "../types";

export default function InternalLinker({ 
  article, 
  allDrafts, 
  onInsertLink,
  optimization
}: { 
  article: { title: string; content: string }; 
  allDrafts: ArticleDraft[]; 
  onInsertLink: (text: string, url: string) => void;
  optimization?: ApiOptimizationSettings;
}) {
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);

  const handleGenerate = async () => {
    setIsGenerating(true);
    try {
      const allArticles = allDrafts
        .map(d => {
          const activeVersion = d.versions.find(v => v.id === d.activeVersionId) || d.versions[0];
          return { title: activeVersion?.title || "Untitled", url: activeVersion?.publishedUrl || "" };
        })
        .filter(a => a.url);
      
      const result = await generateInternalLinkSuggestions(article, allArticles, optimization);
      setSuggestions(result);
    } catch (err) {
      console.error("Failed to generate internal links", err);
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
      <h3 className="text-sm font-bold text-foreground mb-4 flex items-center gap-2">
        <Link className="w-4 h-4 text-info" /> Internal Linking
      </h3>
      <button
        onClick={handleGenerate}
        disabled={isGenerating}
        className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-info/10 text-info rounded-lg text-sm font-bold hover:bg-info/20 transition-all disabled:opacity-50 mb-4"
      >
        {isGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
        Suggest Links
      </button>
      <div className="space-y-3">
        {suggestions.map((s, i) => (
          <div
            key={i}
            className="p-3 bg-background rounded-xl border border-border text-xs space-y-2"
          >
            <div className="font-bold text-foreground">{s.text}</div>
            <div className="text-info truncate text-[10px]">{s.url}</div>
            {s.reason && <p className="text-muted-foreground italic text-[10px]">{s.reason}</p>}
            <button
              onClick={() => onInsertLink(s.text, s.url)}
              className="w-full py-1.5 bg-card border border-info/30 text-info rounded-lg font-bold hover:bg-info/10 transition-all"
            >
              Insert Link
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
