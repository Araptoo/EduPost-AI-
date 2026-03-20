import { useState, useEffect } from "react";
import { 
  Plus, 
  RefreshCw, 
  FileText, 
  CheckCircle, 
  Clock, 
  TrendingUp, 
  Globe, 
  ExternalLink,
  Search,
  Zap,
  ArrowRight,
  History,
  Filter,
  MapPin,
  Calendar,
  Bell
} from "lucide-react";
import { ArticleDraft, TrendingTopic, Competitor, ApiOptimizationSettings } from "../types";
import { generateEducationArticle, getTrendingTopics, generateArticleFromUrl, getCompetitorAlerts } from "../lib/gemini";
import { doc, setDoc, getDoc } from "firebase/firestore";
import { auth, db, handleFirestoreError, OperationType } from "../lib/firebase";

export default function Dashboard({
  drafts,
  setDrafts,
  onEdit,
  competitors = [],
  isSuperAdmin = false,
  optimization,
}: {
  drafts: ArticleDraft[];
  setDrafts: (d: ArticleDraft[]) => void;
  onEdit: (d: ArticleDraft) => void;
  competitors?: Competitor[];
  isSuperAdmin?: boolean;
  optimization?: ApiOptimizationSettings;
}) {
  const [topic, setTopic] = useState("");
  const [url, setUrl] = useState("");
  const [genMode, setGenMode] = useState<"topic" | "url">("topic");
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState("");
  const [trending, setTrending] = useState<TrendingTopic[]>([]);
  const [isLoadingTrending, setIsLoadingTrending] = useState(false);
  const [trendingFilters, setTrendingFilters] = useState({
    period: "24h",
    location: "Kenya",
    keywords: "",
    sortBy: "recent" as "recent" | "hits" | "traffic"
  });
  const [showFilters, setShowFilters] = useState(false);
  const [competitorAlerts, setCompetitorAlerts] = useState<any[]>([]);
  const [isLoadingAlerts, setIsLoadingAlerts] = useState(false);
  const [alertsError, setAlertsError] = useState("");

  useEffect(() => {
    loadCachedData();
  }, [competitors]);

  const loadCachedData = async () => {
    if (!auth.currentUser) return;

    // Load Trending Cache
    const trendingRef = doc(db, "cache", "trending");
    const trendingSnap = await getDoc(trendingRef);
    if (trendingSnap.exists()) {
      const data = trendingSnap.data();
      // Cache valid for 12 hours
      if (Date.now() - data.timestamp < 12 * 60 * 60 * 1000) {
        setTrending(data.topics);
      } else {
        fetchTrending();
      }
    } else {
      fetchTrending();
    }

    // Load Alerts Cache
    if (competitors && competitors.length > 0) {
      const alertsRef = doc(db, "cache", "alerts");
      const alertsSnap = await getDoc(alertsRef);
      if (alertsSnap.exists()) {
        const data = alertsSnap.data();
        // Cache valid for 6 hours
        if (Date.now() - data.timestamp < 6 * 60 * 60 * 1000) {
          setCompetitorAlerts(data.alerts);
        } else {
          fetchCompetitorAlerts();
        }
      } else {
        fetchCompetitorAlerts();
      }
    }
  };

  const fetchCompetitorAlerts = async () => {
    if (!competitors || competitors.length === 0) return;
    setIsLoadingAlerts(true);
    setAlertsError("");
    try {
      const alerts = await getCompetitorAlerts(competitors, optimization);
      setCompetitorAlerts(alerts);
      
      // Save to cache
      await setDoc(doc(db, "cache", "alerts"), {
        alerts,
        timestamp: Date.now()
      });
    } catch (err) {
      console.error("Failed to fetch competitor alerts", err);
      setAlertsError("Failed to load competitor alerts. API quota might be exceeded.");
    } finally {
      setIsLoadingAlerts(false);
    }
  };

  const fetchTrending = async () => {
    setIsLoadingTrending(true);
    try {
      const data = await getTrendingTopics(trendingFilters, optimization);
      setTrending(data);

      // Save to cache
      await setDoc(doc(db, "cache", "trending"), {
        topics: data,
        timestamp: Date.now()
      });
    } catch (err) {
      console.error("Failed to fetch trending topics", err);
    } finally {
      setIsLoadingTrending(false);
    }
  };

  const handleGenerate = async () => {
    setIsGenerating(true);
    setError("");
    try {
      let result;
      if (genMode === "topic") {
        result = await generateEducationArticle(topic, undefined, optimization);
      } else {
        if (!url) throw new Error("Please enter a valid URL");
        result = await generateArticleFromUrl(url, undefined, optimization);
      }

      const versionId = crypto.randomUUID();
      const draftId = crypto.randomUUID();
      const newDraft: ArticleDraft = {
        id: draftId,
        userId: auth.currentUser?.uid || "",
        activeVersionId: versionId,
        versions: [
          {
            id: versionId,
            draftId: draftId,
            userId: auth.currentUser?.uid || "",
            versionNumber: 1,
            title: result.title,
            content: result.content,
            excerpt: result.excerpt,
            seoKeywords: result.seoKeywords,
            tags: result.tags || [],
            categories: result.categories || [],
            scores: result.scores || { seo: 0, plagiarism: 0, aiSearch: 0 },
            createdAt: Date.now(),
          },
        ],
        imageSuggestions: result.imageSuggestions || [],
        uploadedImages: [],
        status: "draft",
        createdAt: Date.now(),
      };

      if (auth.currentUser) {
        try {
          await setDoc(doc(db, "drafts", draftId), {
            id: draftId,
            userId: auth.currentUser.uid,
            activeVersionId: versionId,
            status: "draft",
            createdAt: newDraft.createdAt,
            imageSuggestions: newDraft.imageSuggestions,
            uploadedImages: newDraft.uploadedImages
          });

          await setDoc(doc(db, "drafts", draftId, "versions", versionId), {
            ...newDraft.versions[0]
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, `drafts/${draftId}`);
          throw error;
        }
      }

      onEdit(newDraft);
      setTopic("");
      setUrl("");
    } catch (err: any) {
      setError(err.message || "Failed to generate article.");
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto py-8 px-6">
      <div className="flex flex-col lg:flex-row gap-8">
        {/* Main Content */}
        <div className="flex-1">
            <div className="mb-8 flex items-center justify-between">
              <div>
                <h2 className="text-3xl font-bold text-slate-900 tracking-tight">
                  {isSuperAdmin ? "Global Content Pipeline" : "Content Pipeline"}
                </h2>
                <p className="text-slate-500 mt-2">
                  {isSuperAdmin 
                    ? "Monitor and manage all articles across the platform" 
                    : "Generate, review, and publish articles to teacher.co.ke"}
                </p>
              </div>
              {isSuperAdmin && (
                <div className="px-4 py-2 bg-emerald-50 text-emerald-700 rounded-2xl text-xs font-bold uppercase tracking-widest border border-emerald-100">
                  Superadmin View
                </div>
              )}
            </div>

          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden mb-8">
            <div className="flex border-b border-slate-100">
              <button
                onClick={() => setGenMode("topic")}
                className={`flex-1 flex items-center justify-center gap-2 py-4 text-sm font-bold transition-all ${genMode === "topic" ? "bg-slate-50 text-slate-900 border-b-2 border-emerald-500" : "text-slate-400 hover:text-slate-600"}`}
              >
                <Search className="w-4 h-4" /> Research Topic
              </button>
              <button
                onClick={() => setGenMode("url")}
                className={`flex-1 flex items-center justify-center gap-2 py-4 text-sm font-bold transition-all ${genMode === "url" ? "bg-slate-50 text-slate-900 border-b-2 border-emerald-500" : "text-slate-400 hover:text-slate-600"}`}
              >
                <Globe className="w-4 h-4" /> Rewrite from URL
              </button>
            </div>

            <div className="p-6">
              <div className="flex flex-col md:flex-row gap-4">
                {genMode === "topic" ? (
                  <input
                    type="text"
                    placeholder="Topic (e.g., 'CBC curriculum updates 2026')"
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    className="flex-1 px-4 py-3 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all"
                    disabled={isGenerating}
                  />
                ) : (
                  <input
                    type="url"
                    placeholder="Enter article URL to rewrite (e.g., https://example.com/news)"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    className="flex-1 px-4 py-3 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all"
                    disabled={isGenerating}
                  />
                )}
                <button
                  onClick={handleGenerate}
                  disabled={isGenerating}
                  className="flex items-center justify-center gap-2 bg-slate-900 hover:bg-slate-800 text-white px-8 py-3 rounded-xl font-bold transition-all disabled:opacity-50 shadow-lg shadow-slate-900/10"
                >
                  {isGenerating ? (
                    <>
                      <RefreshCw className="w-5 h-5 animate-spin" />
                      Processing...
                    </>
                  ) : (
                    <>
                      <Zap className="w-5 h-5 text-emerald-400" />
                      Generate
                    </>
                  )}
                </button>
              </div>
              {error && <p className="text-sm text-red-600 mt-3 font-medium">{error}</p>}
              {isGenerating && (
                <div className="mt-4 p-4 bg-emerald-50 rounded-xl border border-emerald-100">
                  <p className="text-sm text-emerald-800 flex items-center gap-2 font-medium">
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    {genMode === "topic" 
                      ? "The AI is searching the web, verifying facts, and writing your article..." 
                      : "The AI is reading the source article and crafting a unique rewrite..."}
                  </p>
                  <p className="text-[10px] text-emerald-600 mt-1 ml-6">
                    This typically takes 20-40 seconds for high-quality research.
                  </p>
                </div>
              )}
            </div>
          </div>

          <div className="space-y-4">
            {/* Competitor Alerts Section */}
            {competitors && competitors.length > 0 && (
              <div className="mb-8">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-amber-100 flex items-center justify-center">
                      <Bell className="w-4 h-4 text-amber-600" />
                    </div>
                    <h3 className="text-xl font-bold text-slate-900">Competitor Counter-Content Alerts</h3>
                  </div>
                  <button 
                    onClick={fetchCompetitorAlerts}
                    disabled={isLoadingAlerts}
                    className="p-2 hover:bg-slate-100 rounded-lg transition-colors disabled:opacity-50"
                  >
                    <RefreshCw className={`w-4 h-4 text-slate-400 ${isLoadingAlerts ? "animate-spin" : ""}`} />
                  </button>
                </div>

                {alertsError && (
                  <div className="mb-4 p-3 bg-red-50 border border-red-100 rounded-xl">
                    <p className="text-xs text-red-600 font-medium">{alertsError}</p>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {isLoadingAlerts ? (
                    Array(2).fill(0).map((_, i) => (
                      <div key={i} className="bg-white border border-slate-200 rounded-2xl p-5 animate-pulse">
                        <div className="h-4 bg-slate-100 rounded w-3/4 mb-4" />
                        <div className="h-3 bg-slate-100 rounded w-full mb-2" />
                        <div className="h-3 bg-slate-100 rounded w-5/6" />
                      </div>
                    ))
                  ) : competitorAlerts.length > 0 ? (
                    competitorAlerts.map((alert, i) => (
                      <div key={i} className="bg-white border border-slate-200 rounded-2xl p-5 hover:shadow-md transition-all group border-l-4 border-l-amber-500">
                        <div className="flex items-start justify-between mb-3">
                          <span className="text-[10px] font-bold text-amber-600 bg-amber-50 px-2 py-1 rounded uppercase tracking-wider">
                            Impact: {alert.impactScore}/10
                          </span>
                          <span className="text-[10px] font-medium text-slate-400 truncate max-w-[150px]">{alert.competitorName}</span>
                        </div>
                        <h4 className="font-bold text-slate-900 text-sm mb-2 group-hover:text-emerald-600 transition-colors">
                          {alert.topic}
                        </h4>
                        <p className="text-xs text-slate-500 mb-4 line-clamp-2 italic">
                          "{alert.competitorArticleTitle}"
                        </p>
                        <div className="bg-slate-50 p-3 rounded-xl mb-4">
                          <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">Gap Analysis</p>
                          <p className="text-[11px] text-slate-600 leading-relaxed">{alert.gapAnalysis}</p>
                        </div>
                        <div className="pt-4 border-t border-slate-100 flex items-center justify-between">
                          <button 
                            onClick={() => {
                              setTopic(alert.suggestedTitle);
                              setGenMode("topic");
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            className="text-xs font-bold text-emerald-600 hover:text-emerald-700 flex items-center gap-1"
                          >
                            Counter Now <ArrowRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="col-span-full py-8 bg-slate-50 rounded-2xl border-2 border-dashed border-slate-200 text-center">
                      <p className="text-slate-500 text-xs">No new competitor alerts. You're ahead of the game!</p>
                    </div>
                  )}
                </div>
              </div>
            )}

            <h3 className="text-xl font-bold text-slate-900 mb-4 flex items-center gap-2">
              <History className="w-5 h-5 text-slate-400" /> Recent Activity
            </h3>

            {drafts.length === 0 ? (
              <div className="text-center py-16 bg-white rounded-2xl border border-slate-200 border-dashed">
                <FileText className="w-12 h-12 text-slate-200 mx-auto mb-3" />
                <p className="text-slate-400 font-medium">
                  Your content pipeline is empty.
                </p>
              </div>
            ) : (
              drafts.map((draft) => {
                const activeVersion = (draft.versions || []).find(v => v.id === draft.activeVersionId) || (draft.versions || [])[0];
                if (!activeVersion) return null;
                return (
                  <div
                    key={draft.id}
                    className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 flex items-center justify-between hover:border-emerald-300 transition-all cursor-pointer group"
                    onClick={() => onEdit(draft)}
                  >
                    <div className="flex-1 pr-6">
                      <div className="flex items-center gap-3 mb-2">
                        {draft.status === "published" ? (
                          <span className="flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded uppercase tracking-wider">
                            <CheckCircle className="w-3 h-3" /> Published
                          </span>
                        ) : draft.status === "scheduled" ? (
                          <span className="flex items-center gap-1 text-[10px] font-bold text-blue-700 bg-blue-100 px-2 py-0.5 rounded uppercase tracking-wider">
                            <Clock className="w-3 h-3" /> Scheduled
                          </span>
                        ) : (
                          <span className="flex items-center gap-1 text-[10px] font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded uppercase tracking-wider">
                            <Clock className="w-3 h-3" /> Draft
                          </span>
                        )}
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                          {new Date(draft.createdAt).toLocaleDateString()}
                        </span>
                        {draft.scheduledAt && (
                          <span className="text-[10px] font-bold text-blue-500 uppercase tracking-wider">
                            📅 {new Date(draft.scheduledAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
                          </span>
                        )}
                        <span className="text-[10px] font-bold text-slate-300 uppercase">
                          {(draft.versions || []).length} {(draft.versions || []).length === 1 ? 'Version' : 'Versions'}
                        </span>
                      </div>
                      <h4 className="text-lg font-bold text-slate-900 mb-1 group-hover:text-emerald-600 transition-colors break-words">
                        {activeVersion.title}
                      </h4>
                      <p className="text-sm text-slate-500 line-clamp-2 leading-relaxed">
                        {activeVersion.excerpt}
                      </p>
                    </div>

                    <div className="flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                      <div className="w-10 h-10 rounded-full bg-emerald-50 flex items-center justify-center text-emerald-600">
                        <ArrowRight className="w-5 h-5" />
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Sidebar - Trending Topics */}
        <div className="w-full lg:w-80 shrink-0">
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden sticky top-8">
            <div className="bg-slate-900 p-4 flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-emerald-400" /> Trending
              </h3>
              <div className="flex items-center gap-2">
                <button 
                  onClick={() => setShowFilters(!showFilters)}
                  className={`text-slate-400 hover:text-white transition-colors ${showFilters ? 'text-emerald-400' : ''}`}
                  title="Filter Trending"
                >
                  <Filter className="w-3.5 h-3.5" />
                </button>
                <button 
                  onClick={fetchTrending}
                  disabled={isLoadingTrending}
                  className="text-slate-400 hover:text-white transition-colors"
                  title="Refresh Trending"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingTrending ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {showFilters && (
              <div className="p-4 bg-slate-800 border-b border-slate-700 space-y-3">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-400 uppercase flex items-center gap-1">
                    <Calendar className="w-3 h-3" /> Period
                  </label>
                  <select 
                    value={trendingFilters.period}
                    onChange={(e) => setTrendingFilters({...trendingFilters, period: e.target.value})}
                    className="w-full bg-slate-900 text-white text-xs border border-slate-700 rounded-lg px-2 py-1.5 focus:ring-1 focus:ring-emerald-500 outline-none"
                  >
                    <option value="24h">Last 24 Hours</option>
                    <option value="7d">Last 7 Days</option>
                    <option value="30d">Last 30 Days</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-400 uppercase flex items-center gap-1">
                    <MapPin className="w-3 h-3" /> Location
                  </label>
                  <input 
                    type="text"
                    placeholder="e.g. Kenya, Global"
                    value={trendingFilters.location}
                    onChange={(e) => setTrendingFilters({...trendingFilters, location: e.target.value})}
                    className="w-full bg-slate-900 text-white text-xs border border-slate-700 rounded-lg px-2 py-1.5 focus:ring-1 focus:ring-emerald-500 outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-400 uppercase flex items-center gap-1">
                    <Search className="w-3 h-3" /> Keywords
                  </label>
                  <input 
                    type="text"
                    placeholder="e.g. TSC, CBC"
                    value={trendingFilters.keywords}
                    onChange={(e) => setTrendingFilters({...trendingFilters, keywords: e.target.value})}
                    className="w-full bg-slate-900 text-white text-xs border border-slate-700 rounded-lg px-2 py-1.5 focus:ring-1 focus:ring-emerald-500 outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-400 uppercase flex items-center gap-1">
                    <TrendingUp className="w-3 h-3" /> Sort By
                  </label>
                  <select 
                    value={trendingFilters.sortBy}
                    onChange={(e) => setTrendingFilters({...trendingFilters, sortBy: e.target.value as any})}
                    className="w-full bg-slate-900 text-white text-xs border border-slate-700 rounded-lg px-2 py-1.5 focus:ring-1 focus:ring-emerald-500 outline-none"
                  >
                    <option value="recent">Most Recent</option>
                    <option value="hits">Most Hits</option>
                    <option value="traffic">Highest Traffic</option>
                  </select>
                </div>
                <button 
                  onClick={() => {
                    fetchTrending();
                    setShowFilters(false);
                  }}
                  className="w-full bg-emerald-500 hover:bg-emerald-600 text-white text-[10px] font-bold py-2 rounded-lg transition-colors"
                >
                  Apply Filters
                </button>
              </div>
            )}
            
            <div className="p-4 space-y-4">
              {isLoadingTrending ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="animate-pulse space-y-2">
                    <div className="h-4 bg-slate-100 rounded w-3/4" />
                    <div className="h-3 bg-slate-50 rounded w-1/2" />
                  </div>
                ))
              ) : trending.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-4 italic">
                  No trending data available.
                </p>
              ) : (
                trending.map((item, i) => (
                  <div 
                    key={i} 
                    className="group cursor-pointer p-3 rounded-xl hover:bg-slate-50 transition-all border border-transparent hover:border-slate-100"
                    onClick={() => {
                      setGenMode("topic");
                      setTopic(item.title);
                    }}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[9px] font-bold text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded uppercase">
                        {item.platform}
                      </span>
                      <span className="text-[9px] font-bold text-slate-400 uppercase">
                        {item.relevance}
                      </span>
                    </div>
                    <h4 className="text-xs font-bold text-slate-900 group-hover:text-emerald-600 transition-colors mb-1">
                      {item.title}
                    </h4>
                    <p className="text-[10px] text-slate-500 line-clamp-2 leading-relaxed">
                      {item.description}
                    </p>
                  </div>
                ))
              )}
            </div>
            
            <div className="p-4 bg-slate-50 border-t border-slate-100">
              <p className="text-[10px] text-slate-400 leading-relaxed italic">
                Trending topics are sourced from Google Trends, X (Twitter), and major Kenyan news outlets.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
