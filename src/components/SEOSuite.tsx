import { useState } from "react";
import { Sparkles, Loader2, Search, Target, Link, ShoppingBag, Gift, Briefcase, RefreshCw, Code, AlertCircle, X } from "lucide-react";
import { 
  generateSEOAnalysis, 
  generateKeywordSuggestions, 
  analyzeContentIntent, 
  suggestAffiliateLinks, 
  suggestProductRecommendations, 
  generateLeadMagnet, 
  findSponsoredOpportunities,
  suggestContentRefresh
} from "../lib/gemini";
import { generateSchemaMarkup } from "../lib/seoUtils";
import { ApiOptimizationSettings, ArticleVersion } from "../types";

export default function SEOSuite({ title, content, createdAt, optimization, activeVersion }: { title: string; content: string; createdAt?: number; optimization?: ApiOptimizationSettings; activeVersion?: ArticleVersion }) {
  const [analysis, setAnalysis] = useState<any>(null);
  const [keywords, setKeywords] = useState<any[]>([]);
  const [intent, setIntent] = useState<any>(null);
  const [affiliates, setAffiliates] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [leadMagnet, setLeadMagnet] = useState<any>(null);
  const [sponsored, setSponsored] = useState<any[]>([]);
  const [refreshSuggestions, setRefreshSuggestions] = useState<any[]>([]);
  const [schema, setSchema] = useState<any>(null);
  const [copiedSchema, setCopiedSchema] = useState(false);
  const [suiteError, setSuiteError] = useState("");
  
  const [loading, setLoading] = useState<Record<string, boolean>>({});

  const handleAction = async (action: string, fn: () => Promise<any>, setter: (data: any) => void) => {
    setSuiteError("");
    setLoading(prev => ({ ...prev, [action]: true }));
    try {
      const result = await fn();
      setter(result);
    } catch (err: any) {
      console.error(`Failed to ${action}`, err);
      setSuiteError(err?.message || `Failed to run ${action}. Please try again.`);
    } finally {
      setLoading(prev => ({ ...prev, [action]: false }));
    }
  };

  const handleGenerateSchema = () => {
    if (activeVersion) {
      const markup = generateSchemaMarkup(activeVersion);
      setSchema(markup);
    }
  };

  const analysisKeywords = Array.isArray(analysis?.keywords) ? analysis.keywords : [];
  const analysisSuggestions = Array.isArray(analysis?.suggestions) ? analysis.suggestions : [];
  const safeKeywords = Array.isArray(keywords) ? keywords : [];
  const safeIntentSuggestions = Array.isArray(intent?.suggestions) ? intent.suggestions : [];
  const safeAffiliates = Array.isArray(affiliates) ? affiliates : [];
  const safeProducts = Array.isArray(products) ? products : [];
  const safeSponsored = Array.isArray(sponsored) ? sponsored : [];
  const safeRefresh = Array.isArray(refreshSuggestions) ? refreshSuggestions : [];

  return (
    <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-6">
      <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
        <Sparkles className="w-4 h-4 text-emerald-500" /> SEO & Growth Suite
      </h3>

      {suiteError && (
        <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-xs flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{suiteError}</span>
          </div>
          <button type="button" onClick={() => setSuiteError("")} className="p-0.5 hover:opacity-70" aria-label="Dismiss error">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={() => handleAction("analyze", () => generateSEOAnalysis({ title, content }, optimization), setAnalysis)}
          disabled={loading["analyze"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-emerald-50 text-emerald-700 rounded-lg text-xs font-bold hover:bg-emerald-100 transition-all disabled:opacity-50"
        >
          {loading["analyze"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
          Analyze SEO
        </button>
        <button
          onClick={() => handleAction("keywords", () => generateKeywordSuggestions(title, optimization), (d) => setKeywords(Array.isArray(d) ? d : []))}
          disabled={loading["keywords"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-blue-50 text-blue-700 rounded-lg text-xs font-bold hover:bg-blue-100 transition-all disabled:opacity-50"
        >
          {loading["keywords"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
          Keywords
        </button>
        <button
          onClick={() => handleAction("intent", () => analyzeContentIntent(title, content, optimization), setIntent)}
          disabled={loading["intent"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-purple-50 text-purple-700 rounded-lg text-xs font-bold hover:bg-purple-100 transition-all disabled:opacity-50"
        >
          {loading["intent"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Target className="w-3 h-3" />}
          Intent
        </button>
        <button
          onClick={() => handleAction("affiliates", () => suggestAffiliateLinks(content, optimization), (d) => setAffiliates(Array.isArray(d) ? d : []))}
          disabled={loading["affiliates"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-orange-50 text-orange-700 rounded-lg text-xs font-bold hover:bg-orange-100 transition-all disabled:opacity-50"
        >
          {loading["affiliates"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Link className="w-3 h-3" />}
          Affiliates
        </button>
        <button
          onClick={() => handleAction("products", () => suggestProductRecommendations(content, optimization), (d) => setProducts(Array.isArray(d) ? d : []))}
          disabled={loading["products"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-pink-50 text-pink-700 rounded-lg text-xs font-bold hover:bg-pink-100 transition-all disabled:opacity-50"
        >
          {loading["products"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShoppingBag className="w-3 h-3" />}
          Products
        </button>
        <button
          onClick={() => handleAction("leadMagnet", () => generateLeadMagnet(title, content, optimization), setLeadMagnet)}
          disabled={loading["leadMagnet"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-indigo-50 text-indigo-700 rounded-lg text-xs font-bold hover:bg-indigo-100 transition-all disabled:opacity-50"
        >
          {loading["leadMagnet"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Gift className="w-3 h-3" />}
          Lead Magnet
        </button>
        <button
          onClick={() => handleAction("sponsored", () => findSponsoredOpportunities(title, optimization), (d) => setSponsored(Array.isArray(d) ? d : []))}
          disabled={loading["sponsored"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-amber-50 text-amber-700 rounded-lg text-xs font-bold hover:bg-amber-100 transition-all disabled:opacity-50"
        >
          {loading["sponsored"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Briefcase className="w-3 h-3" />}
          Sponsored
        </button>
        <button
          onClick={handleGenerateSchema}
          disabled={!activeVersion}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-slate-50 text-slate-700 rounded-lg text-xs font-bold hover:bg-slate-100 transition-all disabled:opacity-50"
        >
          <Code className="w-3 h-3" />
          Schema
        </button>
        {createdAt && (
          <button
            onClick={() => handleAction("refresh", () => suggestContentRefresh({ title, content, createdAt }, optimization), (d) => setRefreshSuggestions(Array.isArray(d) ? d : []))}
            disabled={loading["refresh"]}
            className="flex items-center justify-center gap-2 px-3 py-2 bg-cyan-50 text-cyan-700 rounded-lg text-xs font-bold hover:bg-cyan-100 transition-all disabled:opacity-50"
          >
            {loading["refresh"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
            Refresh
          </button>
        )}
      </div>

      <div className="space-y-4 text-xs max-h-[400px] overflow-y-auto pr-2">
        {schema && (
          <div className="p-3 bg-slate-50/30 rounded-xl space-y-2">
            <div className="font-bold text-slate-900 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2"><Code className="w-3 h-3" /> JSON-LD Schema</div>
              <button 
                onClick={() => {
                  navigator.clipboard?.writeText(JSON.stringify(schema, null, 2)).catch(() => {});
                  setCopiedSchema(true);
                  setTimeout(() => setCopiedSchema(false), 2000);
                }}
                className="text-[8px] bg-slate-200 px-1.5 py-0.5 rounded hover:bg-slate-300 transition-colors"
              >
                {copiedSchema ? "Copied" : "Copy"}
              </button>
            </div>
            <pre className="text-[8px] text-slate-600 bg-white/50 p-2 rounded border border-slate-100 overflow-x-auto">
              {JSON.stringify(schema, null, 2)}
            </pre>
          </div>
        )}
        {analysis && (
          <div className="p-3 bg-muted/50 rounded-xl space-y-2">
            <div className="font-bold text-foreground flex items-center justify-between gap-2">
              <span className="flex items-center gap-2"><Sparkles className="w-3 h-3" /> SEO Analysis</span>
              {typeof analysis.score === "number" && (
                <span className="text-emerald-600 font-bold tabular-nums">Score: {analysis.score}/100</span>
              )}
            </div>
            {analysisKeywords.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {analysisKeywords.map((k: string) => (
                  <span key={k} className="px-2 py-0.5 bg-background border border-border rounded-full text-[10px]">{k}</span>
                ))}
              </div>
            )}
            {analysis.metaDescription && (
              <p className="text-muted-foreground italic">"{analysis.metaDescription}"</p>
            )}
            <div className="font-semibold tabular-nums">Readability: {analysis.readabilityScore ?? analysis.score ?? 0}/100</div>
            {analysisSuggestions.length > 0 && (
              <ul className="list-disc list-inside text-muted-foreground space-y-1">
                {analysisSuggestions.map((s: string, i: number) => <li key={i}>{s}</li>)}
              </ul>
            )}
          </div>
        )}

        {safeKeywords.length > 0 && (
          <div className="p-3 bg-blue-50/30 rounded-xl space-y-2">
            <div className="font-bold text-blue-900 flex items-center gap-2"><Search className="w-3 h-3" /> Keyword Research</div>
            <div className="space-y-1">
              {safeKeywords.map((k, i) => (
                <div key={i} className="flex justify-between items-center text-[10px]">
                  <span className="font-medium">{k.keyword}</span>
                  <span className="text-blue-600 font-bold">{k.volume} | Diff: {k.difficulty}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {intent && (
          <div className="p-3 bg-purple-50/30 rounded-xl space-y-2">
            <div className="font-bold text-purple-900 flex items-center gap-2"><Target className="w-3 h-3" /> Content Intent</div>
            <div className="flex justify-between items-center">
              <span className="font-bold uppercase tracking-wider">{intent.intent}</span>
              <span className="text-purple-600">{((Number(intent.confidence) || 0) * 100).toFixed(0)}% Confidence</span>
            </div>
            {safeIntentSuggestions.length > 0 && (
              <ul className="list-disc list-inside text-muted-foreground space-y-1">
                {safeIntentSuggestions.map((s: string, i: number) => <li key={i}>{s}</li>)}
              </ul>
            )}
          </div>
        )}

        {safeAffiliates.length > 0 && (
          <div className="p-3 bg-orange-50/30 rounded-xl space-y-2">
            <div className="font-bold text-orange-900 flex items-center gap-2"><Link className="w-3 h-3" /> Affiliate Opportunities</div>
            {safeAffiliates.map((a, i) => (
              <div key={i} className="border-b border-orange-100 last:border-0 pb-1 mb-1">
                <div className="font-bold text-orange-700">{a.keyword}</div>
                <div className="text-[10px] text-muted-foreground">{a.suggestedProduct}</div>
              </div>
            ))}
          </div>
        )}

        {safeProducts.length > 0 && (
          <div className="p-3 bg-pink-50/30 rounded-xl space-y-2">
            <div className="font-bold text-pink-900 flex items-center gap-2"><ShoppingBag className="w-3 h-3" /> Product Recommendations</div>
            {safeProducts.map((p, i) => (
              <div key={i} className="border-b border-pink-100 last:border-0 pb-1 mb-1">
                <div className="font-bold text-pink-700">{p.productName}</div>
                <div className="text-[10px] text-muted-foreground">{p.description}</div>
              </div>
            ))}
          </div>
        )}

        {leadMagnet && (
          <div className="p-3 bg-indigo-50/30 rounded-xl space-y-2">
            <div className="font-bold text-indigo-900 flex items-center gap-2"><Gift className="w-3 h-3" /> Lead Magnet: {leadMagnet.type}</div>
            <div className="font-bold text-indigo-700">{leadMagnet.title}</div>
            <div className="text-[10px] text-muted-foreground line-clamp-3">{leadMagnet.content}</div>
          </div>
        )}

        {safeSponsored.length > 0 && (
          <div className="p-3 bg-amber-50/30 rounded-xl space-y-2">
            <div className="font-bold text-amber-900 flex items-center gap-2"><Briefcase className="w-3 h-3" /> Sponsored Opportunities</div>
            {safeSponsored.map((s, i) => (
              <div key={i} className="border-b border-amber-100 last:border-0 pb-1 mb-1">
                <div className="font-bold text-amber-700">{s.brandName}</div>
                <div className="text-[10px] text-muted-foreground">{s.relevance}</div>
              </div>
            ))}
          </div>
        )}

        {safeRefresh.length > 0 && (
          <div className="p-3 bg-cyan-50/30 rounded-xl space-y-2">
            <div className="font-bold text-cyan-900 flex items-center gap-2"><RefreshCw className="w-3 h-3" /> Content Refresh</div>
            {safeRefresh.map((s, i) => (
              <div key={i} className="border-b border-cyan-100 last:border-0 pb-1 mb-1">
                <div className="flex justify-between items-center">
                  <span className="font-bold text-cyan-700">{s.section}</span>
                  <span className={`px-1 rounded text-[8px] uppercase ${s.priority === 'high' ? 'bg-red-100 text-red-700' : s.priority === 'medium' ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'}`}>
                    {s.priority}
                  </span>
                </div>
                <div className="text-[10px] text-muted-foreground">{s.suggestion}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
