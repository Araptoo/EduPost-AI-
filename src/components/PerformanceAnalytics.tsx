import { useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  Loader2,
  AlertCircle,
  Sparkles,
  TrendingDown,
  Target,
  Zap,
  Globe,
  ExternalLink,
  RefreshCw,
  LogOut,
  CheckCircle2,
  MousePointerClick,
  Eye,
  Search,
} from "lucide-react";
import { GoogleAuthProvider, signInWithPopup } from "firebase/auth";
import { auth } from "../lib/firebase";
import { getPerformanceInsights } from "../lib/gemini";
import { formatWpSiteOptionLabel } from "../lib/editorialConfig";
import {
  ApiOptimizationSettings,
  ArticleDraft,
  GscAnalyticsReport,
  IndexNowPingResult,
  WPSite,
} from "../types";

interface PerformanceAnalyticsProps {
  siteId: string;
  siteName?: string;
  siteUrl?: string;
  sites?: WPSite[];
  drafts?: ArticleDraft[];
  publishedCount?: number;
  optimization?: ApiOptimizationSettings;
  onOpenDraft?: (draft: ArticleDraft) => void;
}

const GSC_TOKEN_SESSION_KEY = "eduauto_gsc_token_session";

function normalizePathnameForMatch(url?: string | null): string {
  if (!url) return "";
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return u.pathname.replace(/\/+$/, "").toLowerCase();
  } catch {
    return url.trim().replace(/\/+$/, "").toLowerCase();
  }
}

export default function PerformanceAnalytics({
  siteId,
  siteName,
  siteUrl,
  sites = [],
  drafts = [],
  publishedCount,
  optimization,
  onOpenDraft,
}: PerformanceAnalyticsProps) {
  const [selectedSiteId, setSelectedSiteId] = useState<string>(
    () => siteId || sites[0]?.id || ""
  );

  useEffect(() => {
    if (sites.length > 0 && !sites.some((s) => s.id === selectedSiteId)) {
      setSelectedSiteId(sites[0].id);
    }
  }, [sites, selectedSiteId]);

  const activeSite = useMemo(
    () => sites.find((s) => s.id === selectedSiteId) || sites[0],
    [sites, selectedSiteId]
  );

  const effectiveSiteId = activeSite?.id || siteId;
  const effectiveSiteName = activeSite?.name || siteName;
  const effectiveSiteUrl = activeSite?.wpUrl || siteUrl;

  const effectivePublishedCount = useMemo(() => {
    if (drafts.length > 0 && effectiveSiteId) {
      return drafts.filter((d) => {
        const activeV = d.versions?.find((v) => v.id === d.activeVersionId) || d.versions?.[0];
        const status = activeV?.status || d.status;
        const targetId = activeV?.targetSiteId || d.targetSiteId;
        return status === "published" && targetId === effectiveSiteId;
      }).length;
    }
    return publishedCount;
  }, [drafts, effectiveSiteId, publishedCount]);

  // Real Google Search Console State (token stays in session memory only, never persisted to disk/Firestore)
  const [gscAccessToken, setGscAccessToken] = useState<string>(() => {
    try {
      return sessionStorage.getItem(GSC_TOKEN_SESSION_KEY) || "";
    } catch {
      return "";
    }
  });
  const [gscDays, setGscDays] = useState<number>(28);
  const [gscReport, setGscReport] = useState<GscAnalyticsReport | null>(null);
  const [isConnectingGsc, setIsConnectingGsc] = useState(false);
  const [isLoadingGsc, setIsLoadingGsc] = useState(false);
  const [gscError, setGscError] = useState("");
  const [gscSubTab, setGscSubTab] = useState<"decay" | "striking" | "pages" | "queries">("decay");

  // IndexNow & Sitemap Pinger State
  const [pingUrlsText, setPingUrlsText] = useState("");
  const [isPingingIndex, setIsPingingIndex] = useState(false);
  const [pingResult, setPingResult] = useState<IndexNowPingResult | null>(null);
  const [pingError, setPingError] = useState("");

  // AI Performance Insights State
  const [insights, setInsights] = useState<{ insights: string[]; recommendations: string[] } | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState("");

  // Build quick lookup from published draft URLs/slugs -> draft so GSC rows can jump right into Editor
  const draftLookupByPath = useMemo(() => {
    const map = new Map<string, ArticleDraft>();
    for (const d of drafts) {
      const av = d.versions?.find((v) => v.id === d.activeVersionId) || d.versions?.[0];
      const url = av?.publishedUrl || d.publishedUrl;
      const p = normalizePathnameForMatch(url);
      if (p) map.set(p, d);
      if (av?.urlSlug) {
        map.set(`/${av.urlSlug.replace(/^\/+|\/+$/g, "").toLowerCase()}`, d);
      }
    }
    return map;
  }, [drafts]);

  const recentPublishedSiteUrls = useMemo(() => {
    if (!effectiveSiteId) return [];
    const urls: string[] = [];
    for (const d of drafts) {
      const av = d.versions?.find((v) => v.id === d.activeVersionId) || d.versions?.[0];
      if ((av?.status || d.status) !== "published") continue;
      if ((av?.targetSiteId || d.targetSiteId) !== effectiveSiteId) continue;
      const u = av?.publishedUrl || d.publishedUrl;
      if (u && /^https?:\/\//i.test(u)) {
        urls.push(u);
      }
      if (urls.length >= 10) break;
    }
    return urls;
  }, [drafts, effectiveSiteId]);

  const findDraftForPageUrl = (pageUrl: string): ArticleDraft | undefined => {
    const norm = normalizePathnameForMatch(pageUrl);
    if (!norm) return undefined;
    if (draftLookupByPath.has(norm)) return draftLookupByPath.get(norm);
    const lastSeg = norm.split("/").filter(Boolean).pop();
    if (lastSeg) {
      for (const [k, d] of draftLookupByPath.entries()) {
        if (k.endsWith(`/${lastSeg}`) || k === `/${lastSeg}`) return d;
      }
    }
    return undefined;
  };

  const fetchGscReport = async (tokenOverride?: string, daysOverride?: number) => {
    const token = tokenOverride || gscAccessToken;
    if (!token) {
      setGscError("Connect Google Search Console first to load real search data.");
      return;
    }
    if (!effectiveSiteUrl) {
      setGscError("Select a WordPress site first.");
      return;
    }
    setIsLoadingGsc(true);
    setGscError("");
    try {
      const res = await fetch("/api/gsc/analytics", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          siteUrl: effectiveSiteUrl,
          periodDays: daysOverride ?? gscDays,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          setGscAccessToken("");
          try {
            sessionStorage.removeItem(GSC_TOKEN_SESSION_KEY);
          } catch {}
        }
        throw new Error(data?.error || `Search Console request failed (HTTP ${res.status})`);
      }
      setGscReport(data as GscAnalyticsReport);
    } catch (err: any) {
      setGscError(err?.message || "Failed to fetch Google Search Console analytics.");
    } finally {
      setIsLoadingGsc(false);
    }
  };

  const handleConnectGsc = async () => {
    setIsConnectingGsc(true);
    setGscError("");
    try {
      const provider = new GoogleAuthProvider();
      provider.addScope("https://www.googleapis.com/auth/webmasters.readonly");
      provider.setCustomParameters({ prompt: "consent" });
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const token = credential?.accessToken;
      if (!token) {
        throw new Error("Google did not return an OAuth access token for Search Console.");
      }
      setGscAccessToken(token);
      try {
        sessionStorage.setItem(GSC_TOKEN_SESSION_KEY, token);
      } catch {}
      await fetchGscReport(token, gscDays);
    } catch (err: any) {
      setGscError(err?.message || "Failed to authorize Google Search Console.");
    } finally {
      setIsConnectingGsc(false);
    }
  };

  const handleDisconnectGsc = () => {
    setGscAccessToken("");
    setGscReport(null);
    setGscError("");
    try {
      sessionStorage.removeItem(GSC_TOKEN_SESSION_KEY);
    } catch {}
  };

  const handlePingIndex = async () => {
    if (!effectiveSiteUrl) {
      setPingError("Select a target site first.");
      return;
    }
    if (!activeSite?.indexNowKey?.trim()) {
      setPingError("Configure an IndexNow Key for this site in Settings → WordPress Sites first.");
      return;
    }
    const urls = pingUrlsText
      .split(/\r?\n/)
      .map((u) => u.trim())
      .filter((u) => /^https?:\/\//i.test(u));

    if (urls.length === 0) {
      setPingError("Enter at least one valid http(s) URL to submit.");
      return;
    }

    setIsPingingIndex(true);
    setPingError("");
    setPingResult(null);
    try {
      const res = await fetch("/api/seo/ping-index", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          siteUrl: effectiveSiteUrl,
          indexNowKey: activeSite.indexNowKey.trim(),
          urls,
          sitemapUrl: activeSite.sitemapUrl || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `IndexNow ping failed (HTTP ${res.status})`);
      }
      setPingResult(data as IndexNowPingResult);
    } catch (err: any) {
      setPingError(err?.message || "Failed to ping IndexNow.");
    } finally {
      setIsPingingIndex(false);
    }
  };

  const handleAnalyze = async () => {
    setIsGenerating(true);
    setError("");
    try {
      const result = await getPerformanceInsights(effectiveSiteId, optimization, {
        name: effectiveSiteName,
        url: effectiveSiteUrl,
        postCount: effectivePublishedCount,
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
    <div className="p-6 md:p-8 max-w-6xl mx-auto space-y-6">
      {/* Site Header & Picker */}
      <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-foreground flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-emerald-600" /> Search Console &amp; Performance Analytics
            </h2>
            <p className="text-xs text-muted-foreground mt-1">
              Real Google Search Console metrics, Content Decay alerts, Striking Distance opportunities, and Instant IndexNow pings for{" "}
              <span className="font-semibold text-foreground">
                {effectiveSiteUrl || effectiveSiteName || "your WordPress site"}
              </span>
              {typeof effectivePublishedCount === "number" ? ` (${effectivePublishedCount} tracked published posts)` : ""}.
            </p>
          </div>

          {sites.length > 0 && (
            <div className="min-w-[240px]">
              <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1">
                Active WordPress Property
              </label>
              <select
                value={effectiveSiteId}
                onChange={(e) => {
                  setSelectedSiteId(e.target.value);
                  setInsights(null);
                  setGscReport(null);
                  setPingResult(null);
                  setError("");
                  setGscError("");
                }}
                disabled={isGenerating || isLoadingGsc}
                className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-xs font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500/30 cursor-pointer"
              >
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {formatWpSiteOptionLabel(s, sites)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Real Google Search Console Panel */}
      <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-foreground flex items-center gap-2">
              <Search className="w-4 h-4 text-info" /> Google Search Console (Live Property Data)
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Connect the Google account that owns this property in Search Console to detect traffic drops and pages close to Page 1.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={gscDays}
              onChange={(e) => {
                const nextDays = Number(e.target.value);
                setGscDays(nextDays);
                if (gscAccessToken) {
                  fetchGscReport(gscAccessToken, nextDays);
                }
              }}
              className="px-3 py-1.5 bg-background border border-border rounded-xl text-xs font-semibold text-foreground"
            >
              <option value={14}>Last 14 days</option>
              <option value={28}>Last 28 days</option>
              <option value={90}>Last 90 days</option>
            </select>

            {gscAccessToken ? (
              <>
                <button
                  type="button"
                  onClick={() => fetchGscReport()}
                  disabled={isLoadingGsc || !effectiveSiteUrl}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-info text-white rounded-xl text-xs font-bold hover:opacity-90 disabled:opacity-50"
                >
                  {isLoadingGsc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                  {isLoadingGsc ? "Syncing GSC..." : "Fetch GSC Data"}
                </button>
                <button
                  type="button"
                  onClick={handleDisconnectGsc}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-muted hover:bg-muted/80 text-muted-foreground rounded-xl text-xs font-semibold"
                  title="Clear Search Console session token"
                >
                  <LogOut className="w-3.5 h-3.5" /> Disconnect
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={handleConnectGsc}
                disabled={isConnectingGsc}
                className="inline-flex items-center gap-2 px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-bold transition-colors disabled:opacity-50"
              >
                {isConnectingGsc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Globe className="w-3.5 h-3.5" />}
                Connect Google Search Console
              </button>
            )}
          </div>
        </div>

        {gscError && (
          <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/20 flex items-start gap-2 text-xs text-destructive font-medium">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{gscError}</span>
          </div>
        )}

        {!gscReport ? (
          <div className="p-6 rounded-xl bg-background border border-dashed border-border text-center space-y-2">
            <p className="text-xs font-semibold text-foreground">
              {gscAccessToken
                ? "Click \"Fetch GSC Data\" above to load Search Analytics for the selected site."
                : "Not connected to Google Search Console yet."}
            </p>
            <p className="text-[11px] text-muted-foreground max-w-lg mx-auto">
              Only real clicks, impressions, CTR, and positions from your verified Google Search Console property are shown here—no simulated metrics.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span>
                Property: <strong className="text-foreground">{gscReport.siteUrl}</strong> · Window: Last {gscReport.periodDays} days
              </span>
              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" /> Live Search Analytics
              </span>
            </div>

            {/* KPI Strip */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="p-3.5 rounded-xl bg-background border border-border">
                <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                  <MousePointerClick className="w-3 h-3 text-info" /> Total Clicks
                </div>
                <div className="text-xl font-bold text-foreground tabular-nums mt-1">
                  {gscReport.totalClicks.toLocaleString()}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-background border border-border">
                <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                  <Eye className="w-3 h-3 text-emerald-500" /> Impressions
                </div>
                <div className="text-xl font-bold text-foreground tabular-nums mt-1">
                  {gscReport.totalImpressions.toLocaleString()}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-background border border-border">
                <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Avg CTR
                </div>
                <div className="text-xl font-bold text-foreground tabular-nums mt-1">
                  {(gscReport.avgCtr * 100).toFixed(2)}%
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-background border border-border">
                <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Avg Position
                </div>
                <div className="text-xl font-bold text-foreground tabular-nums mt-1">
                  {gscReport.avgPosition.toFixed(1)}
                </div>
              </div>
            </div>

            {/* Sub-tabs */}
            <div className="flex flex-wrap gap-2 border-b border-border pb-2">
              <button
                type="button"
                onClick={() => setGscSubTab("decay")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors ${
                  gscSubTab === "decay"
                    ? "bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/30"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <TrendingDown className="w-3.5 h-3.5" />
                Content Decay Alerts ({gscReport.decayingPages.length})
              </button>
              <button
                type="button"
                onClick={() => setGscSubTab("striking")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors ${
                  gscSubTab === "striking"
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Target className="w-3.5 h-3.5" />
                Striking Distance Pos 8–22 ({gscReport.strikingDistancePages.length})
              </button>
              <button
                type="button"
                onClick={() => setGscSubTab("pages")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  gscSubTab === "pages"
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Top Pages ({gscReport.topPages.length})
              </button>
              <button
                type="button"
                onClick={() => setGscSubTab("queries")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  gscSubTab === "queries"
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Top Queries ({gscReport.topQueries.length})
              </button>
            </div>

            {gscSubTab === "queries" ? (
              <div className="overflow-x-auto border border-border rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-muted/60 text-muted-foreground uppercase text-[10px]">
                    <tr>
                      <th className="px-3 py-2.5">Search Query</th>
                      <th className="px-3 py-2.5 text-right">Clicks</th>
                      <th className="px-3 py-2.5 text-right">Impressions</th>
                      <th className="px-3 py-2.5 text-right">CTR</th>
                      <th className="px-3 py-2.5 text-right">Pos</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border bg-card">
                    {gscReport.topQueries.length === 0 ? (
                      <tr><td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">No query rows returned for this window.</td></tr>
                    ) : (
                      gscReport.topQueries.map((q, idx) => (
                        <tr key={idx} className="hover:bg-muted/30">
                          <td className="px-3 py-2 font-medium text-foreground">{q.query}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{q.clicks.toLocaleString()}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{q.impressions.toLocaleString()}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{(q.ctr * 100).toFixed(1)}%</td>
                          <td className="px-3 py-2 text-right tabular-nums font-semibold">{q.position.toFixed(1)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              (() => {
                const rows =
                  gscSubTab === "decay"
                    ? gscReport.decayingPages
                    : gscSubTab === "striking"
                    ? gscReport.strikingDistancePages
                    : gscReport.topPages;

                return (
                  <div className="overflow-x-auto border border-border rounded-xl">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-muted/60 text-muted-foreground uppercase text-[10px]">
                        <tr>
                          <th className="px-3 py-2.5">Page URL</th>
                          <th className="px-3 py-2.5 text-right">Clicks</th>
                          {gscSubTab === "decay" && <th className="px-3 py-2.5 text-right">Change</th>}
                          <th className="px-3 py-2.5 text-right">Impressions</th>
                          <th className="px-3 py-2.5 text-right">Pos</th>
                          <th className="px-3 py-2.5 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border bg-card">
                        {rows.length === 0 ? (
                          <tr>
                            <td colSpan={gscSubTab === "decay" ? 6 : 5} className="px-3 py-6 text-center text-muted-foreground">
                              {gscSubTab === "decay"
                                ? "No pages dropped by 20%+ clicks compared to the previous period."
                                : "No pages in this bracket yet for the selected period."}
                            </td>
                          </tr>
                        ) : (
                          rows.map((p, idx) => {
                            const matchedDraft = findDraftForPageUrl(p.page);
                            return (
                              <tr key={idx} className="hover:bg-muted/30">
                                <td className="px-3 py-2 max-w-xs truncate font-mono text-[11px]">
                                  <a href={p.page} target="_blank" rel="noreferrer" className="text-info hover:underline inline-flex items-center gap-1">
                                    <span className="truncate max-w-[280px]">{p.page.replace(/^https?:\/\/[^/]+/i, "") || p.page}</span>
                                    <ExternalLink className="w-3 h-3 shrink-0" />
                                  </a>
                                </td>
                                <td className="px-3 py-2 text-right tabular-nums font-semibold">{p.clicks.toLocaleString()}</td>
                                {gscSubTab === "decay" && (
                                  <td className="px-3 py-2 text-right tabular-nums font-bold text-destructive">
                                    {typeof p.clickDeltaPct === "number" ? `${p.clickDeltaPct}%` : "—"}
                                  </td>
                                )}
                                <td className="px-3 py-2 text-right tabular-nums">{p.impressions.toLocaleString()}</td>
                                <td className="px-3 py-2 text-right tabular-nums">{p.position.toFixed(1)}</td>
                                <td className="px-3 py-2 text-right">
                                  {matchedDraft && onOpenDraft ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenDraft(matchedDraft)}
                                      className="px-2.5 py-1 bg-primary/10 hover:bg-primary/20 text-primary rounded-lg text-[11px] font-bold"
                                    >
                                      Refresh in Editor
                                    </button>
                                  ) : (
                                    <a
                                      href={p.page}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="text-[11px] text-muted-foreground hover:text-foreground underline"
                                    >
                                      Open URL
                                    </a>
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                );
              })()
            )}
          </div>
        )}
      </div>

      {/* Instant IndexNow & Sitemap Pinger */}
      <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-foreground flex items-center gap-2">
              <Zap className="w-4 h-4 text-emerald-500" /> Instant IndexNow &amp; Sitemap Ping
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Notify Bing, Yandex, and search engines immediately when URLs go live or get updated.
            </p>
          </div>
          {recentPublishedSiteUrls.length > 0 && (
            <button
              type="button"
              onClick={() => setPingUrlsText(recentPublishedSiteUrls.join("\n"))}
              className="px-3 py-1.5 bg-muted hover:bg-muted/80 text-foreground rounded-xl text-xs font-semibold shrink-0"
            >
              Load Recent Published URLs ({recentPublishedSiteUrls.length})
            </button>
          )}
        </div>

        <textarea
          rows={3}
          value={pingUrlsText}
          onChange={(e) => setPingUrlsText(e.target.value)}
          placeholder="Paste one live WordPress URL per line (e.g. https://teacher.co.ke/grade-11-biology-notes/)"
          className="w-full px-3.5 py-2.5 bg-background border border-border rounded-xl text-xs font-mono outline-none focus:ring-2 focus:ring-emerald-500/20"
        />

        {pingError && (
          <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/20 flex items-start gap-2 text-xs text-destructive font-medium">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{pingError}</span>
          </div>
        )}

        {pingResult && (
          <div className="p-3.5 rounded-xl bg-background border border-border text-xs space-y-1">
            <div className="font-bold text-foreground">
              IndexNow: {pingResult.indexNowSubmitted ? `Submitted (${pingResult.indexNowStatus})` : "Skipped / Failed"}
              {typeof pingResult.sitemapChecked === "boolean" && (
                <> · Sitemap: {pingResult.sitemapChecked ? `Reachable (${pingResult.sitemapUrl})` : "Unreachable"}</>
              )}
            </div>
            <p className="text-muted-foreground">{pingResult.indexNowMessage || (pingResult.ok ? "Ping completed." : "Ping did not complete.")}</p>
          </div>
        )}

        <button
          type="button"
          onClick={handlePingIndex}
          disabled={isPingingIndex}
          className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-colors disabled:opacity-50"
        >
          {isPingingIndex ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
          {isPingingIndex ? "Submitting..." : "Ping IndexNow & Check Sitemap"}
        </button>
      </div>

      {/* AI Performance Insights */}
      <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
        <div className="mb-4">
          <h3 className="text-base font-bold text-foreground flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-emerald-600" /> AI Growth &amp; CTR Strategy
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Generate AI-assisted CTR, internal linking, and content strategy recommendations for{" "}
            <span className="font-medium text-foreground">
              {effectiveSiteUrl || effectiveSiteName || "your WordPress publication"}
            </span>.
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
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 rounded-lg text-sm font-bold hover:bg-emerald-500/25 transition-all disabled:opacity-50"
        >
          {isGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
          {isGenerating ? "Generating Performance Insights..." : "Get AI Insights"}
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
                      <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-bold shrink-0 mt-0.5">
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
