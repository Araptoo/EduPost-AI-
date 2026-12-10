import { useState, useEffect } from "react";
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
import { generateSchemaMarkup, resolveEffectiveSchemaType } from "../lib/seoUtils";
import { ApiOptimizationSettings, ArticleVersion, SchemaMarkupType } from "../types";

export default function SEOSuite({
  title,
  content,
  createdAt,
  optimization,
  activeVersion,
  onSchemaTypeChange,
}: {
  title: string;
  content: string;
  createdAt?: number;
  optimization?: ApiOptimizationSettings;
  activeVersion?: ArticleVersion;
  onSchemaTypeChange?: (schemaType: SchemaMarkupType) => void;
}) {
  const [analysis, setAnalysis] = useState<any>(null);
  const [keywords, setKeywords] = useState<any[]>([]);
  const [intent, setIntent] = useState<any>(null);
  const [affiliates, setAffiliates] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [leadMagnet, setLeadMagnet] = useState<any>(null);
  const [sponsored, setSponsored] = useState<any[]>([]);
  const [refreshSuggestions, setRefreshSuggestions] = useState<any[]>([]);
  const [selectedSchemaType, setSelectedSchemaType] = useState<SchemaMarkupType>(() =>
    activeVersion ? resolveEffectiveSchemaType(activeVersion) : "Article"
  );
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
      const msg = err?.message || `Failed to run ${action}. Please try again.`;
      console.warn(`SEO Suite ${action} notice:`, msg);
      setSuiteError(msg);
    } finally {
      setLoading(prev => ({ ...prev, [action]: false }));
    }
  };

  useEffect(() => {
    if (activeVersion) {
      setSelectedSchemaType(resolveEffectiveSchemaType(activeVersion));
    }
  }, [activeVersion?.id, activeVersion?.schemaType, activeVersion?.title]);

  const handleGenerateSchema = (override?: SchemaMarkupType) => {
    if (activeVersion) {
      const targetType = override || selectedSchemaType;
      const markup = generateSchemaMarkup(activeVersion, targetType);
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
            <div className="space-y-1">
              <span>{suiteError}</span>
              {(suiteError.toLowerCase().includes("prepayment credits") || suiteError.toLowerCase().includes("billing")) && (
                <div className="flex flex-wrap items-center gap-3 pt-1 font-semibold">
                  <a
                    href="https://ai.studio/projects"
                    target="_blank"
                    rel="noreferrer"
                    className="underline hover:opacity-80"
                  >
                    Open AI Studio Billing
                  </a>
                  <a
                    href="https://ai.google.dev/gemini-api/docs/billing#prepay"
                    target="_blank"
                    rel="noreferrer"
                    className="underline hover:opacity-80"
                  >
                    Prepay Guide
                  </a>
                </div>
              )}
            </div>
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
          className="flex items-center justify-center gap-2 px-3 py-2 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 rounded-lg text-xs font-bold hover:bg-emerald-500/25 transition-all disabled:opacity-50"
        >
          {loading["analyze"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
          Analyze SEO
        </button>
        <button
          onClick={() => handleAction("keywords", () => generateKeywordSuggestions(title, optimization), (d) => setKeywords(Array.isArray(d) ? d : []))}
          disabled={loading["keywords"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-blue-500/15 text-blue-700 dark:text-blue-300 rounded-lg text-xs font-bold hover:bg-blue-500/25 transition-all disabled:opacity-50"
        >
          {loading["keywords"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
          Keywords
        </button>
        <button
          onClick={() => handleAction("intent", () => analyzeContentIntent(title, content, optimization), setIntent)}
          disabled={loading["intent"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-purple-500/15 text-purple-700 dark:text-purple-300 rounded-lg text-xs font-bold hover:bg-purple-500/25 transition-all disabled:opacity-50"
        >
          {loading["intent"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Target className="w-3 h-3" />}
          Intent
        </button>
        <button
          onClick={() => handleAction("affiliates", () => suggestAffiliateLinks(content, optimization), (d) => setAffiliates(Array.isArray(d) ? d : []))}
          disabled={loading["affiliates"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-orange-500/15 text-orange-700 dark:text-orange-300 rounded-lg text-xs font-bold hover:bg-orange-500/25 transition-all disabled:opacity-50"
        >
          {loading["affiliates"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Link className="w-3 h-3" />}
          Affiliates
        </button>
        <button
          onClick={() => handleAction("products", () => suggestProductRecommendations(content, optimization), (d) => setProducts(Array.isArray(d) ? d : []))}
          disabled={loading["products"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-pink-500/15 text-pink-700 dark:text-pink-300 rounded-lg text-xs font-bold hover:bg-pink-500/25 transition-all disabled:opacity-50"
        >
          {loading["products"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShoppingBag className="w-3 h-3" />}
          Products
        </button>
        <button
          onClick={() => handleAction("leadMagnet", () => generateLeadMagnet(title, content, optimization), setLeadMagnet)}
          disabled={loading["leadMagnet"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 rounded-lg text-xs font-bold hover:bg-indigo-500/25 transition-all disabled:opacity-50"
        >
          {loading["leadMagnet"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Gift className="w-3 h-3" />}
          Lead Magnet
        </button>
        <button
          onClick={() => handleAction("sponsored", () => findSponsoredOpportunities(title, optimization), (d) => setSponsored(Array.isArray(d) ? d : []))}
          disabled={loading["sponsored"]}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-amber-500/15 text-amber-700 dark:text-amber-300 rounded-lg text-xs font-bold hover:bg-amber-500/25 transition-all disabled:opacity-50"
        >
          {loading["sponsored"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Briefcase className="w-3 h-3" />}
          Sponsored
        </button>
        <button
          onClick={() => handleGenerateSchema()}
          disabled={!activeVersion}
          className="flex items-center justify-center gap-2 px-3 py-2 bg-muted text-foreground rounded-lg text-xs font-bold hover:bg-muted/80 transition-all disabled:opacity-50"
        >
          <Code className="w-3 h-3" />
          Schema ({selectedSchemaType})
        </button>
        {createdAt && (
          <button
            onClick={() => handleAction("refresh", () => suggestContentRefresh({ title, content, createdAt }, optimization), (d) => setRefreshSuggestions(Array.isArray(d) ? d : []))}
            disabled={loading["refresh"]}
            className="flex items-center justify-center gap-2 px-3 py-2 bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 rounded-lg text-xs font-bold hover:bg-cyan-500/25 transition-all disabled:opacity-50"
          >
            {loading["refresh"] ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
            Refresh
          </button>
        )}
      </div>

      <div className="space-y-4 text-xs max-h-[400px] overflow-y-auto pr-2">
        {schema && (
          <div className="p-3 bg-muted/50 rounded-xl space-y-2">
            <div className="font-bold text-foreground flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Code className="w-3 h-3" /> JSON-LD Schema
              </div>
              <div className="flex items-center gap-1.5">
                <select
                  value={selectedSchemaType}
                  onChange={(e) => {
                    const nextType = e.target.value as SchemaMarkupType;
                    setSelectedSchemaType(nextType);
                    onSchemaTypeChange?.(nextType);
                    handleGenerateSchema(nextType);
                  }}
                  className="text-[10px] bg-card border border-border px-1.5 py-0.5 rounded text-foreground"
                >
                  <option value="Article">Article</option>
                  <option value="LearningResource">LearningResource</option>
                  <option value="Course">Course</option>
                </select>
                <button 
                  onClick={() => {
                    navigator.clipboard?.writeText(JSON.stringify(schema, null, 2)).catch(() => {});
                    setCopiedSchema(true);
                    setTimeout(() => setCopiedSchema(false), 2000);
                  }}
                  className="text-[10px] bg-card border border-border px-1.5 py-0.5 rounded hover:bg-muted transition-colors"
                >
                  {copiedSchema ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
            <pre className="text-[10px] text-muted-foreground bg-background p-2 rounded border border-border overflow-x-auto">
              {JSON.stringify(schema, null, 2)}
            </pre>
          </div>
        )}
        {analysis && (
          <div className="p-3 bg-muted/50 rounded-xl space-y-2">
            <div className="font-bold text-foreground flex items-center justify-between gap-2">
              <span className="flex items-center gap-2"><Sparkles className="w-3 h-3" /> SEO Analysis</span>
              {typeof analysis.score === "number" && (
                <span className="text-emerald-600 dark:text-emerald-400 font-bold tabular-nums">Score: {analysis.score}/100</span>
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
          <div className="p-3 bg-blue-500/10 rounded-xl space-y-2 border border-blue-500/20">
            <div className="font-bold text-blue-700 dark:text-blue-300 flex items-center gap-2"><Search className="w-3 h-3" /> Keyword Research</div>
            <div className="space-y-1">
              {safeKeywords.map((k, i) => (
                <div key={i} className="flex justify-between items-center text-[10px]">
                  <span className="font-medium text-foreground">{k.keyword}</span>
                  <span className="text-blue-600 dark:text-blue-400 font-bold">{k.volume} | Diff: {k.difficulty}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {intent && (
          <div className="p-3 bg-purple-500/10 rounded-xl space-y-2 border border-purple-500/20">
            <div className="font-bold text-purple-700 dark:text-purple-300 flex items-center gap-2"><Target className="w-3 h-3" /> Content Intent</div>
            <div className="flex justify-between items-center">
              <span className="font-bold uppercase tracking-wider text-foreground">{intent.intent}</span>
              <span className="text-purple-600 dark:text-purple-400">{((Number(intent.confidence) || 0) * 100).toFixed(0)}% Confidence</span>
            </div>
            {safeIntentSuggestions.length > 0 && (
              <ul className="list-disc list-inside text-muted-foreground space-y-1">
                {safeIntentSuggestions.map((s: string, i: number) => <li key={i}>{s}</li>)}
              </ul>
            )}
          </div>
        )}

        {safeAffiliates.length > 0 && (
          <div className="p-3 bg-orange-500/10 rounded-xl space-y-2 border border-orange-500/20">
            <div className="font-bold text-orange-700 dark:text-orange-300 flex items-center gap-2"><Link className="w-3 h-3" /> Affiliate Opportunities</div>
            {safeAffiliates.map((a, i) => (
              <div key={i} className="border-b border-orange-500/20 last:border-0 pb-1 mb-1">
                <div className="font-bold text-orange-600 dark:text-orange-400">{a.keyword}</div>
                <div className="text-[10px] text-muted-foreground">{a.suggestedProduct}</div>
              </div>
            ))}
          </div>
        )}

        {safeProducts.length > 0 && (
          <div className="p-3 bg-pink-500/10 rounded-xl space-y-2 border border-pink-500/20">
            <div className="font-bold text-pink-700 dark:text-pink-300 flex items-center gap-2"><ShoppingBag className="w-3 h-3" /> Product Recommendations</div>
            {safeProducts.map((p, i) => (
              <div key={i} className="border-b border-pink-500/20 last:border-0 pb-1 mb-1">
                <div className="font-bold text-pink-600 dark:text-pink-400">{p.productName}</div>
                <div className="text-[10px] text-muted-foreground">{p.description}</div>
              </div>
            ))}
          </div>
        )}

        {leadMagnet && (
          <div className="p-3 bg-indigo-500/10 rounded-xl space-y-2 border border-indigo-500/20">
            <div className="font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-2"><Gift className="w-3 h-3" /> Lead Magnet: {leadMagnet.type}</div>
            <div className="font-bold text-indigo-600 dark:text-indigo-400">{leadMagnet.title}</div>
            <div className="text-[10px] text-muted-foreground line-clamp-3">{leadMagnet.content}</div>
          </div>
        )}

        {safeSponsored.length > 0 && (
          <div className="p-3 bg-amber-500/10 rounded-xl space-y-2 border border-amber-500/20">
            <div className="font-bold text-amber-700 dark:text-amber-300 flex items-center gap-2"><Briefcase className="w-3 h-3" /> Sponsored Opportunities</div>
            {safeSponsored.map((s, i) => (
              <div key={i} className="border-b border-amber-500/20 last:border-0 pb-1 mb-1">
                <div className="font-bold text-amber-600 dark:text-amber-400">{s.brandName}</div>
                <div className="text-[10px] text-muted-foreground">{s.relevance}</div>
              </div>
            ))}
          </div>
        )}

        {safeRefresh.length > 0 && (
          <div className="p-3 bg-cyan-500/10 rounded-xl space-y-2 border border-cyan-500/20">
            <div className="font-bold text-cyan-700 dark:text-cyan-300 flex items-center gap-2"><RefreshCw className="w-3 h-3" /> Content Refresh</div>
            {safeRefresh.map((s, i) => (
              <div key={i} className="border-b border-cyan-500/20 last:border-0 pb-1 mb-1">
                <div className="flex justify-between items-center">
                  <span className="font-bold text-cyan-600 dark:text-cyan-400">{s.section}</span>
                  <span className={`px-1 rounded text-[8px] uppercase ${s.priority === 'high' ? 'bg-red-500/15 text-red-600 dark:text-red-400' : s.priority === 'medium' ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400' : 'bg-green-500/15 text-green-600 dark:text-green-400'}`}>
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
