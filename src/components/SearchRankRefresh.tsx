import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  FileSpreadsheet,
  Filter,
  GitCompare,
  History,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { GoogleAuthProvider } from "firebase/auth";
import {
  clearGscToken,
  getGscToken,
  setGscToken,
  signInWithGooglePopupSafe,
} from "../lib/firebase";
import { formatWpSiteOptionLabel } from "../lib/editorialConfig";
import {
  normalizeUrlForJoin,
  parseCustomBatchInput,
  parseGscCsvUpload,
  scoreGscWpOpportunities,
} from "../lib/rankRefreshEngine";
import {
  loadCachedGscPageData,
  loadRefreshSnapshots,
  loadWpSyncCacheLocally,
  markSnapshotRolledBack,
  saveCachedGscPageData,
  saveRefreshSnapshot,
  saveWpSyncCacheLocally,
} from "../lib/rankRefreshStorage";
import {
  ApiOptimizationSettings,
  GscCachedPageRow,
  GscPageQueryCacheDoc,
  RankRefreshOpportunity,
  RankRefreshQueueItem,
  RankRefreshStageAAudit,
  RefreshDifficultyTier,
  RefreshEditMode,
  RefreshSnapshot,
  SyncedWpContentItem,
  WPSite,
} from "../types";



interface SearchRankRefreshProps {
  sites: WPSite[];
  userId: string;
  optimization?: ApiOptimizationSettings;
}

type RefreshSubView = "opportunities" | "queue" | "snapshots";

function formatRelativeAge(ts?: number | null): string {
  if (!ts) return "never";
  const diffMs = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function formatTimeRemaining(expiresAt?: number | null): string {
  if (!expiresAt) return "";
  const diffMs = expiresAt - Date.now();
  if (diffMs <= 0) return "expired";
  const hrs = Math.floor(diffMs / 3600000);
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return days > 0 ? `${days}d ${remHrs}h left` : `${hrs}h left`;
}

function formatUsd(val?: number): string {
  const n = Number(val || 0);
  if (n <= 0) return "$0.0000";
  if (n < 0.01) return `$${n.toFixed(5)}`;
  return `$${n.toFixed(4)}`;
}

export default function SearchRankRefresh({
  sites = [],
  userId,
  optimization,
}: SearchRankRefreshProps) {
  const [selectedSiteId, setSelectedSiteId] = useState<string>(() => sites[0]?.id || "");
  const [periodDays, setPeriodDays] = useState<28 | 90>(28);
  const [subView, setSubView] = useState<RefreshSubView>("opportunities");

  // GSC Auth + Cached Data (token stays in memory only, never persisted to storage/Firestore)
  const [gscAccessToken, setGscAccessToken] = useState<string>(() => getGscToken());
  const [gscCacheDoc, setGscCacheDoc] = useState<GscPageQueryCacheDoc | null>(null);
  const [wpItems, setWpItems] = useState<SyncedWpContentItem[]>([]);
  const [wpSyncedAt, setWpSyncedAt] = useState<number | null>(null);
  const [wpCounts, setWpCounts] = useState<{ posts: number; pages: number; docs: number } | null>(
    null
  );
  const [skippedEndpoints, setSkippedEndpoints] = useState<string[]>([]);

  // Loading & Error Status
  const [isConnectingGsc, setIsConnectingGsc] = useState(false);
  const [isSyncingGsc, setIsSyncingGsc] = useState(false);
  const [isSyncingWp, setIsSyncingWp] = useState(false);
  const [bannerError, setBannerError] = useState("");
  const [bannerNotice, setBannerNotice] = useState("");

  // Filters & Selection
  const [searchQuery, setSearchQuery] = useState("");
  const [difficultyFilter, setDifficultyFilter] = useState<"ALL" | RefreshDifficultyTier>("ALL");
  const [modeFilter, setModeFilter] = useState<"ALL" | RefreshEditMode>("ALL");
  const [typeFilter, setTypeFilter] = useState<"ALL" | "post" | "page" | "doc">("ALL");
  const [onlyCannibalized, setOnlyCannibalized] = useState(false);
  const [onlyStale, setOnlyStale] = useState(false);
  const [onlyMatchedWp, setOnlyMatchedWp] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Custom Batch / CSV Import Modal
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customBatchText, setCustomBatchText] = useState("");

  // Batch Queue & Pipeline State
  const [batchId, setBatchId] = useState<string>(() => `batch_${Date.now()}`);
  const [queue, setQueue] = useState<RankRefreshQueueItem[]>([]);
  const [isRunningAudit, setIsRunningAudit] = useState(false);
  const [isRunningGenerate, setIsRunningGenerate] = useState(false);
  const [isApplyingUpdates, setIsApplyingUpdates] = useState(false);
  const [isRollingBack, setIsRollingBack] = useState<string | null>(null);
  const [expandedPreviewIds, setExpandedPreviewIds] = useState<Set<string>>(new Set());
  const [expandedCannibalId, setExpandedCannibalId] = useState<string | null>(null);

  // Saved Snapshots
  const [snapshots, setSnapshots] = useState<RefreshSnapshot[]>([]);
  const csvInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (sites.length > 0 && !sites.some((s) => s.id === selectedSiteId)) {
      setSelectedSiteId(sites[0].id);
    }
  }, [sites, selectedSiteId]);

  const activeSite = useMemo(
    () => sites.find((s) => s.id === selectedSiteId) || sites[0],
    [sites, selectedSiteId]
  );

  const customGeminiApiKey = useMemo(() => {
    const gem = optimization?.aiProviders?.find(
      (p) => p.type === "gemini" && p.isEnabled && p.apiKey?.trim()
    );
    return gem?.apiKey?.trim() || undefined;
  }, [optimization]);

  // Hydrate cached GSC + WP sync + snapshots whenever site/period changes
  useEffect(() => {
    if (!activeSite?.id) return;
    let cancelled = false;

    const hydrate = async () => {
      const localWp = loadWpSyncCacheLocally(activeSite.id);
      if (!cancelled) {
        if (localWp) {
          setWpItems(localWp.items);
          setWpSyncedAt(localWp.syncedAt);
          setWpCounts({
            posts: localWp.items.filter((i) => i.postType === "post").length,
            pages: localWp.items.filter((i) => i.postType === "page").length,
            docs: localWp.items.filter((i) => i.postType === "doc").length,
          });
        } else {
          setWpItems([]);
          setWpSyncedAt(null);
          setWpCounts(null);
        }
      }

      const cachedGsc = await loadCachedGscPageData({
        userId,
        siteId: activeSite.id,
        periodDays,
      });
      if (!cancelled) {
        setGscCacheDoc(cachedGsc);
      }

      const loadedSnaps = await loadRefreshSnapshots(userId, activeSite.id);
      if (!cancelled) {
        setSnapshots(loadedSnaps);
      }
    };

    hydrate();
    return () => {
      cancelled = true;
    };
  }, [activeSite?.id, periodDays, userId]);

  const opportunities = useMemo<RankRefreshOpportunity[]>(() => {
    if (!activeSite) return [];
    const gscPages: GscCachedPageRow[] = gscCacheDoc?.pages || [];
    if (wpItems.length === 0 && gscPages.length === 0) return [];
    return scoreGscWpOpportunities({
      siteId: activeSite.id,
      siteName: activeSite.name,
      wpItems,
      gscPages,
    });
  }, [activeSite, wpItems, gscCacheDoc]);

  const filteredOpportunities = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return opportunities.filter((op) => {
      if (onlyMatchedWp && op.unmatchedWp) return false;
      if (difficultyFilter !== "ALL" && op.difficultyTier !== difficultyFilter) return false;
      if (modeFilter !== "ALL" && op.editMode !== modeFilter) return false;
      if (typeFilter !== "ALL" && op.postType !== typeFilter) return false;
      if (onlyCannibalized && op.cannibalizationPeers.length === 0) return false;
      if (onlyStale && op.daysSinceModified <= 180) return false;
      if (q) {
        const hay = `${op.title} ${op.url} ${op.topQueries.map((t) => t.query).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    opportunities,
    onlyMatchedWp,
    difficultyFilter,
    modeFilter,
    typeFilter,
    onlyCannibalized,
    onlyStale,
    searchQuery,
  ]);

  const kpis = useMemo(() => {
    const matched = opportunities.filter((o) => !o.unmatchedWp);
    const totalImpressions = matched.reduce((acc, o) => acc + o.impressions, 0);
    const totalUplift = matched.reduce((acc, o) => acc + o.estClickUplift, 0);
    const cannibalCount = matched.filter((o) => o.cannibalizationPeers.length > 0).length;
    return {
      totalOpportunities: matched.length,
      totalImpressions,
      totalUplift,
      cannibalCount,
    };
  }, [opportunities]);

  const siteInternalCandidates = useMemo(() => {
    return wpItems
      .filter((i) => i.link && i.title)
      .slice(0, 60)
      .map((i) => ({ title: i.title, url: i.link }));
  }, [wpItems]);

  // =========================================================================
  // WordPress Sync + GSC Sync / CSV Handlers
  // =========================================================================

  const handleSyncWordPress = async () => {
    if (!activeSite?.wpUrl || !activeSite?.username || !activeSite?.appPassword) {
      setBannerError(
        "Configure WordPress URL, username, and Application Password for this site in Settings first."
      );
      return;
    }
    setIsSyncingWp(true);
    setBannerError("");
    setBannerNotice("");
    try {
      const res = await fetch("/api/rank-refresh/wp-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wpSite: activeSite, maxPerType: 300 }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `WordPress sync failed (HTTP ${res.status})`);
      }
      const items: SyncedWpContentItem[] = Array.isArray(data.items) ? data.items : [];
      setWpItems(items);
      setWpCounts(data.counts || null);
      setSkippedEndpoints(Array.isArray(data.skippedEndpoints) ? data.skippedEndpoints : []);
      setWpSyncedAt(Date.now());
      saveWpSyncCacheLocally(activeSite.id, items);
      setBannerNotice(
        `Synced ${items.length} published items (${data.counts?.posts || 0} posts, ${
          data.counts?.pages || 0
        } pages, ${data.counts?.docs || 0} docs) from ${activeSite.name}.`
      );
    } catch (err: any) {
      setBannerError(err?.message || "Failed syncing WordPress content.");
    } finally {
      setIsSyncingWp(false);
    }
  };

  const handleSyncGsc = async (forceRefresh = false, tokenOverride?: string) => {
    if (!activeSite?.wpUrl) {
      setBannerError("Select a WordPress site first.");
      return;
    }
    if (!forceRefresh) {
      const cached = await loadCachedGscPageData({
        userId,
        siteId: activeSite.id,
        periodDays,
      });
      if (cached && cached.expiresAt > Date.now()) {
        setGscCacheDoc(cached);
        setBannerNotice(
          `Loaded cached ${periodDays}d Search Console metrics (${cached.pagesCount} pages, ${formatTimeRemaining(
            cached.expiresAt
          )}).`
        );
        return;
      }
    }

    const token = tokenOverride || gscAccessToken;
    if (!token) {
      setBannerError("Connect Google Search Console or upload a GSC CSV export first.");
      return;
    }

    setIsSyncingGsc(true);
    setBannerError("");
    setBannerNotice("");
    try {
      const res = await fetch("/api/rank-refresh/gsc-sync", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          siteUrl: activeSite.wpUrl,
          periodDays,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          setGscAccessToken("");
          clearGscToken();
        }
        throw new Error(data?.error || `GSC sync failed (HTTP ${res.status})`);
      }

      const saved = await saveCachedGscPageData({
        userId,
        siteId: activeSite.id,
        siteUrl: data.propertyUrl || activeSite.wpUrl,
        periodDays,
        source: "gsc_api",
        totalClicks: data.totalClicks || 0,
        totalImpressions: data.totalImpressions || 0,
        pages: data.pages || [],
      });
      setGscCacheDoc(saved);
      setBannerNotice(
        `Synced & cached ${saved.pagesCount} pages from Google Search Console (${periodDays}d, ${data.rowsScanned || 0} query rows scanned).`
      );
    } catch (err: any) {
      setBannerError(err?.message || "Failed syncing Google Search Console.");
    } finally {
      setIsSyncingGsc(false);
    }
  };

  const handleConnectGsc = async () => {
    if (isConnectingGsc) return;
    setIsConnectingGsc(true);
    setBannerError("");
    try {
      const provider = new GoogleAuthProvider();
      provider.addScope("https://www.googleapis.com/auth/webmasters.readonly");
      provider.setCustomParameters({ prompt: "consent" });
      const result = await signInWithGooglePopupSafe(provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const token = credential?.accessToken;
      if (!token) {
        throw new Error("Google did not return a Search Console OAuth access token.");
      }
      setGscAccessToken(token);
      setGscToken(token);
      await handleSyncGsc(true, token);
    } catch (err: any) {
      setBannerError(err?.message || "Failed connecting Google Search Console.");
    } finally {
      setIsConnectingGsc(false);
    }
  };

  const handleGscCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !activeSite) return;
    setBannerError("");
    setBannerNotice("");
    try {
      const text = await file.text();
      const pages = parseGscCsvUpload(text, activeSite.wpUrl);
      if (pages.length === 0) {
        throw new Error("No valid GSC rows found in CSV file.");
      }
      const totalClicks = pages.reduce((acc, p) => acc + p.clicks, 0);
      const totalImpressions = pages.reduce((acc, p) => acc + p.impressions, 0);
      const saved = await saveCachedGscPageData({
        userId,
        siteId: activeSite.id,
        siteUrl: activeSite.wpUrl,
        periodDays,
        source: "csv_upload",
        totalClicks,
        totalImpressions,
        pages,
      });
      setGscCacheDoc(saved);
      setBannerNotice(
        `Imported ${saved.pagesCount} pages from GSC CSV (${file.name}) and cached for 7 days.`
      );
    } catch (err: any) {
      setBannerError(err?.message || "Failed parsing GSC CSV upload.");
    }
  };

  // =========================================================================
  // Selection & Queue Creation
  // =========================================================================

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectTopN = (n: number) => {
    const eligible = filteredOpportunities.slice(0, n);
    setSelectedIds(new Set(eligible.map((o) => o.id)));
  };

  const handleAddSelectedToQueue = () => {
    const newBatchId = `batch_${Date.now()}`;
    const chosen = filteredOpportunities.filter((o) => selectedIds.has(o.id));
    if (chosen.length === 0) {
      setBannerError("Select at least one page/post/doc first.");
      return;
    }

    const wpByNorm = new Map<string, SyncedWpContentItem>();
    const wpBySlug = new Map<string, SyncedWpContentItem>();
    for (const w of wpItems) {
      const norm = normalizeUrlForJoin(w.link);
      if (norm.hostAndPath) wpByNorm.set(norm.hostAndPath, w);
      if (w.slug) wpBySlug.set(w.slug.toLowerCase(), w);
    }

    const items: RankRefreshQueueItem[] = chosen.map((op) => {
      let resolvedOp = op;
      if (!op.wpPostId) {
        const norm = normalizeUrlForJoin(op.url);
        const matchedWp = wpByNorm.get(norm.hostAndPath) || wpBySlug.get(op.slug?.toLowerCase() || "");
        if (matchedWp) {
          resolvedOp = {
            ...op,
            wpPostId: matchedWp.wpPostId,
            endpointBase: matchedWp.endpointBase,
            postType: matchedWp.postType,
          };
        } else {
          // Fallback synthetic post ID if not in wpItems yet
          resolvedOp = {
            ...op,
            wpPostId: "1",
            endpointBase: "posts",
            unmatchedWp: true,
          };
        }
      }
      return {
        id: `${newBatchId}_${resolvedOp.id}`,
        batchId: newBatchId,
        opportunity: resolvedOp,
        factSheet: resolvedOp.customFactSheet || "",
        status: "QUEUED",
      };
    });

    setBatchId(newBatchId);
    setQueue(items);
    setSubView("queue");
    setBannerNotice(`Queued ${items.length} URL(s) for Stage A Audit.`);
  };

  const handleImportCustomBatch = () => {
    if (!activeSite) return;
    const entries = parseCustomBatchInput(customBatchText);
    if (entries.length === 0) {
      setBannerError("Paste at least one URL, slug, or CSV row to import.");
      return;
    }

    const byNormUrl = new Map<string, RankRefreshOpportunity>();
    const bySlug = new Map<string, RankRefreshOpportunity>();
    for (const op of opportunities) {
      const norm = normalizeUrlForJoin(op.url);
      if (norm.hostAndPath) byNormUrl.set(norm.hostAndPath, op);
      if (op.slug) bySlug.set(op.slug.toLowerCase(), op);
    }

    const wpByNorm = new Map<string, SyncedWpContentItem>();
    const wpBySlug = new Map<string, SyncedWpContentItem>();
    for (const w of wpItems) {
      const norm = normalizeUrlForJoin(w.link);
      if (norm.hostAndPath) wpByNorm.set(norm.hostAndPath, w);
      if (w.slug) wpBySlug.set(w.slug.toLowerCase(), w);
    }

    const newBatchId = `batch_${Date.now()}`;
    const builtItems: RankRefreshQueueItem[] = [];
    let unmatchedCount = 0;

    for (const entry of entries) {
      const norm = normalizeUrlForJoin(entry.urlOrSlug);
      const matchedOp =
        byNormUrl.get(norm.hostAndPath) ||
        bySlug.get(norm.slug.toLowerCase());

      if (matchedOp && matchedOp.wpPostId) {
        builtItems.push({
          id: `${newBatchId}_${matchedOp.id}`,
          batchId: newBatchId,
          opportunity: matchedOp,
          factSheet: entry.factSheet || "",
          editModeOverride: entry.editMode,
          status: "QUEUED",
        });
        continue;
      }

      const matchedWp = wpByNorm.get(norm.hostAndPath) || wpBySlug.get(norm.slug.toLowerCase());
      if (matchedWp) {
        const syntheticOp: RankRefreshOpportunity = {
          id: `${activeSite.id}_${matchedWp.endpointBase}_${matchedWp.wpPostId}`,
          siteId: activeSite.id,
          siteName: activeSite.name,
          wpPostId: matchedWp.wpPostId,
          endpointBase: matchedWp.endpointBase,
          postType: matchedWp.postType,
          slug: matchedWp.slug,
          url: matchedWp.link,
          title: entry.topic || matchedWp.title,
          excerpt: matchedWp.excerpt,
          modified: matchedWp.modified,
          daysSinceModified: 0,
          wordCount: matchedWp.wordCount,
          headingsOutline: matchedWp.headingsOutline,
          first200Words: matchedWp.first200Words,
          shortcodes: matchedWp.shortcodes,
          clicks: 0,
          impressions: 0,
          ctr: 0,
          position: 15,
          topQueries: [],
          targetCtr: 0.08,
          estPage1Clicks: 0,
          estClickUplift: 0,
          difficultyTier: "Medium",
          easeMultiplier: 1,
          freshnessBoost: 1,
          priorityScore: 0,
          editMode: matchedWp.wordCount >= 900 ? "SECTION_PATCH" : "FULL_REWRITE",
          cannibalizationPeers: [],
        };
        builtItems.push({
          id: `${newBatchId}_${syntheticOp.id}`,
          batchId: newBatchId,
          opportunity: syntheticOp,
          factSheet: entry.factSheet || "",
          editModeOverride: entry.editMode,
          status: "QUEUED",
        });
      } else {
        unmatchedCount++;
      }
    }

    if (builtItems.length === 0) {
      setBannerError(
        "None of the pasted URLs matched synced WordPress posts/pages/docs. Click 'Sync WP' first so post IDs are loaded."
      );
      return;
    }

    setBatchId(newBatchId);
    setQueue(builtItems);
    setShowCustomModal(false);
    setCustomBatchText("");
    setSubView("queue");
    setBannerNotice(
      `Imported ${builtItems.length} custom URL(s) into batch queue.${
        unmatchedCount > 0 ? ` (${unmatchedCount} URL(s) did not match synced WP IDs.)` : ""
      }`
    );
  };

  // =========================================================================
  // Stage A Audit -> Approval Gate -> Stage B Generation -> Apply In-Place
  // =========================================================================

  const updateQueueItem = (
    itemId: string,
    updater: (prev: RankRefreshQueueItem) => RankRefreshQueueItem
  ) => {
    setQueue((prev) => prev.map((it) => (it.id === itemId ? updater(it) : it)));
  };

  const pickBestInternalCandidates = (op: RankRefreshOpportunity) => {
    const words = new Set(
      `${op.title} ${op.topQueries.map((q) => q.query).join(" ")}`
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4)
    );
    return siteInternalCandidates
      .filter((c) => normalizeUrlForJoin(c.url).hostAndPath !== normalizeUrlForJoin(op.url).hostAndPath)
      .map((c) => {
        const score = c.title
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => words.has(w)).length;
        return { ...c, score };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 15)
      .map(({ title, url }) => ({ title, url }));
  };

  const runStageAForItem = async (item: RankRefreshQueueItem) => {
    try {
      const res = await fetch("/api/rank-refresh/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          opportunity: item.opportunity,
          factSheet: item.factSheet,
          siteInternalCandidates: pickBestInternalCandidates(item.opportunity),
          customGeminiApiKey,
          userId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Stage A audit failed (HTTP ${res.status})`);
      }
      updateQueueItem(item.id, (prev) => ({
        ...prev,
        audit: data as RankRefreshStageAAudit,
        status: "AUDITED",
        error: undefined,
      }));
    } catch (err: any) {
      updateQueueItem(item.id, (prev) => ({
        ...prev,
        status: "ERROR",
        error: err?.message || "Audit failed",
      }));
    }
  };

  const handleRunStageABatch = async () => {
    const targets = queue.filter((q) => q.status === "QUEUED" || q.status === "ERROR");
    if (targets.length === 0) return;
    setIsRunningAudit(true);
    setBannerError("");
    for (const item of targets) {
      await runStageAForItem(item);
    }
    setIsRunningAudit(false);
  };

  const handleApproveAllEasy = () => {
    setQueue((prev) =>
      prev.map((it) => {
        if (it.status !== "AUDITED") return it;
        const diff = it.audit?.difficulty || it.opportunity.difficultyTier;
        return diff === "Easy" ? { ...it, status: "APPROVED" } : it;
      })
    );
  };

  const handleApproveAllAudited = () => {
    setQueue((prev) =>
      prev.map((it) => (it.status === "AUDITED" ? { ...it, status: "APPROVED" } : it))
    );
  };

  const handleRunStageBApproved = async () => {
    if (!activeSite) return;
    const approved = queue.filter((q) => q.status === "APPROVED");
    if (approved.length === 0) {
      setBannerError("Approve at least one audited item at the Approval Gate before generating.");
      return;
    }
    setIsRunningGenerate(true);
    setBannerError("");

    for (const item of approved) {
      try {
        const res = await fetch("/api/rank-refresh/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            wpSite: activeSite,
            opportunity: item.opportunity,
            audit: item.audit,
            factSheet: item.factSheet,
            editModeOverride: item.editModeOverride,
            customGeminiApiKey,
            userId,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || `Stage B generation failed (HTTP ${res.status})`);
        }
        updateQueueItem(item.id, (prev) => ({
          ...prev,
          generated: data,
          status: "GENERATED",
          error: undefined,
        }));
      } catch (err: any) {
        updateQueueItem(item.id, (prev) => ({
          ...prev,
          status: "ERROR",
          error: err?.message || "Generation failed",
        }));
      }
    }

    setIsRunningGenerate(false);
  };

  const handleApplyGeneratedToWp = async () => {
    if (!activeSite) return;
    const ready = queue.filter((q) => q.status === "GENERATED" && q.generated && q.opportunity.wpPostId);
    if (ready.length === 0) return;

    setIsApplyingUpdates(true);
    setBannerError("");
    let appliedCount = 0;

    for (const item of ready) {
      try {
        const res = await fetch("/api/rank-refresh/apply-update", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            wpSite: activeSite,
            wpPostId: item.opportunity.wpPostId,
            endpointBase: item.opportunity.endpointBase,
            title: item.generated!.finalTitle,
            seoTitle: item.generated!.seoTitle,
            metaDesc: item.generated!.metaDesc,
            content: item.generated!.finalHtml,
            batchId: item.batchId,
            userId,
            siteId: activeSite.id,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || `WordPress update failed (HTTP ${res.status})`);
        }

        const savedSnap = await saveRefreshSnapshot(data.snapshot as RefreshSnapshot);
        setSnapshots((prev) => [
          savedSnap,
          ...prev.filter((s) => s.id !== savedSnap.id),
        ]);

        updateQueueItem(item.id, (prev) => ({
          ...prev,
          wpUpdateResult: data.wpUpdateResult,
          linkWarnings: Array.isArray(data.linkWarnings) ? data.linkWarnings : [],
          snapshotId: savedSnap.id,
          status: "APPLIED",
          error: undefined,
        }));
        appliedCount++;
      } catch (err: any) {
        updateQueueItem(item.id, (prev) => ({
          ...prev,
          status: "ERROR",
          error: err?.message || "WordPress update failed",
        }));
      }
    }

    setIsApplyingUpdates(false);
    if (appliedCount > 0) {
      setBannerNotice(
        `Applied ${appliedCount} in-place WordPress update(s) with pre-update rollback snapshots saved.`
      );
    }
  };

  const handleRollbackSnapshot = async (snapshot: RefreshSnapshot, queueItemId?: string) => {
    const targetSite = sites.find((s) => s.id === snapshot.siteId) || activeSite;
    if (!targetSite) return;

    setIsRollingBack(snapshot.id);
    setBannerError("");
    try {
      const res = await fetch("/api/rank-refresh/rollback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wpSite: targetSite, snapshot }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Rollback failed (HTTP ${res.status})`);
      }
      const rolledAt = data.rolledBackAt || Date.now();
      await markSnapshotRolledBack(snapshot.id, rolledAt);

      setSnapshots((prev) =>
        prev.map((s) => (s.id === snapshot.id ? { ...s, rolledBackAt: rolledAt } : s))
      );

      if (queueItemId) {
        updateQueueItem(queueItemId, (prev) => ({
          ...prev,
          status: "ROLLED_BACK",
        }));
      } else {
        setQueue((prev) =>
          prev.map((q) => (q.snapshotId === snapshot.id ? { ...q, status: "ROLLED_BACK" } : q))
        );
      }
      setBannerNotice(`Restored original WordPress content for ${snapshot.endpointBase}/${snapshot.wpPostId}.`);
    } catch (err: any) {
      setBannerError(err?.message || "Snapshot rollback failed.");
    } finally {
      setIsRollingBack(null);
    }
  };

  const handleRollbackEntireBatch = async () => {
    const appliedItems = queue.filter((q) => q.status === "APPLIED" && q.snapshotId);
    if (appliedItems.length === 0) return;

    for (const item of appliedItems) {
      const snap = snapshots.find((s) => s.id === item.snapshotId);
      if (snap && !snap.rolledBackAt) {
        await handleRollbackSnapshot(snap, item.id);
      }
    }
  };

  const batchCostSummary = useMemo(() => {
    let tokens = 0;
    let usd = 0;
    for (const item of queue) {
      if (item.audit) {
        tokens += item.audit.promptTokens + item.audit.candidatesTokens;
        usd += item.audit.estimatedCostUsd;
      }
      if (item.generated) {
        tokens += item.generated.promptTokens + item.generated.candidatesTokens;
        usd += item.generated.estimatedCostUsd;
      }
    }
    return { tokens, usd };
  }, [queue]);

  return (
    <div className="p-6 md:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header & Controls */}
      <div className="bg-card rounded-2xl border border-border p-6 shadow-sm space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
              <RefreshCw className="w-5 h-5 text-primary" />
              Search Rank &amp; Refresh Intelligence
            </h2>
            <p className="text-xs text-muted-foreground mt-1">
              Join Google Search Console metrics with live WordPress Posts, Pages &amp; BetterDocs to score click uplift, isolate cannibalization, and apply surgical in-place refreshes with snapshot rollback.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {sites.length > 0 && (
              <select
                value={activeSite?.id || ""}
                onChange={(e) => {
                  setSelectedSiteId(e.target.value);
                  setSelectedIds(new Set());
                  setBannerError("");
                  setBannerNotice("");
                }}
                className="px-3.5 py-2 bg-background border border-border rounded-xl text-xs font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
              >
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {formatWpSiteOptionLabel(s, sites)}
                  </option>
                ))}
              </select>
            )}

            <div className="inline-flex rounded-xl border border-border bg-background p-0.5 text-xs font-semibold">
              {([28, 90] as const).map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => setPeriodDays(days)}
                  className={`px-3 py-1.5 rounded-lg transition-colors ${
                    periodDays === days
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {days}d
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Sync Actions Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-border">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSyncWordPress}
              disabled={isSyncingWp || !activeSite}
              className="inline-flex items-center gap-2 px-3.5 py-2 bg-primary text-primary-foreground rounded-xl text-xs font-bold hover:opacity-90 disabled:opacity-50 transition-all"
            >
              {isSyncingWp ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Layers className="w-3.5 h-3.5" />
              )}
              Sync WP (Posts + Pages + Docs)
            </button>

            {!gscAccessToken ? (
              <button
                type="button"
                onClick={handleConnectGsc}
                disabled={isConnectingGsc}
                className="inline-flex items-center gap-2 px-3.5 py-2 bg-emerald-600 text-white rounded-xl text-xs font-bold hover:bg-emerald-700 disabled:opacity-50 transition-all"
              >
                {isConnectingGsc ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Search className="w-3.5 h-3.5" />
                )}
                Connect Search Console
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => handleSyncGsc(false)}
                  disabled={isSyncingGsc}
                  className="inline-flex items-center gap-2 px-3.5 py-2 bg-emerald-600 text-white rounded-xl text-xs font-bold hover:bg-emerald-700 disabled:opacity-50 transition-all"
                >
                  {isSyncingGsc ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  Sync GSC ({periodDays}d)
                </button>
                <button
                  type="button"
                  onClick={() => handleSyncGsc(true)}
                  disabled={isSyncingGsc}
                  title="Bypass 7-day cache and query Search Console fresh"
                  className="inline-flex items-center gap-1.5 px-3 py-2 bg-background border border-border rounded-xl text-xs font-semibold text-foreground hover:bg-muted transition-all"
                >
                  Force Refresh
                </button>
              </>
            )}

            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,text/csv"
              onChange={handleGscCsvUpload}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => csvInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-background border border-border rounded-xl text-xs font-semibold text-foreground hover:bg-muted transition-all"
            >
              <Upload className="w-3.5 h-3.5" />
              Import GSC CSV
            </button>

            <button
              type="button"
              onClick={() => setShowCustomModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-background border border-border rounded-xl text-xs font-semibold text-foreground hover:bg-muted transition-all"
            >
              <Plus className="w-3.5 h-3.5" />
              Custom URL / CSV Batch
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
            {wpSyncedAt && wpCounts && (
              <span>
                WP: <strong className="text-foreground">{wpCounts.posts}</strong> posts ·{" "}
                <strong className="text-foreground">{wpCounts.pages}</strong> pages ·{" "}
                <strong className="text-foreground">{wpCounts.docs}</strong> docs (
                {formatRelativeAge(wpSyncedAt)})
                {skippedEndpoints.length > 0 ? ` · skipped: ${skippedEndpoints.join(", ")}` : ""}
              </span>
            )}
            {gscCacheDoc && (
              <span>
                GSC ({gscCacheDoc.source === "csv_upload" ? "CSV" : "API"}):{" "}
                <strong className="text-foreground">{gscCacheDoc.pagesCount}</strong> pages ·{" "}
                <span className="text-emerald-600 font-semibold">
                  {formatTimeRemaining(gscCacheDoc.expiresAt)}
                </span>
              </span>
            )}
          </div>
        </div>

        {bannerError && (
          <div className="flex items-start gap-2 p-3 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-xs">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="flex-1">{bannerError}</span>
            <button type="button" onClick={() => setBannerError("")}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {bannerNotice && (
          <div className="flex items-start gap-2 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="flex-1">{bannerNotice}</span>
            <button type="button" onClick={() => setBannerNotice("")}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-card rounded-2xl border border-border p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            Matched WP Pages
          </p>
          <p className="text-2xl font-black text-foreground tabular-nums mt-1">
            {kpis.totalOpportunities.toLocaleString()}
          </p>
        </div>
        <div className="bg-card rounded-2xl border border-border p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            Window Impressions
          </p>
          <p className="text-2xl font-black text-foreground tabular-nums mt-1">
            {kpis.totalImpressions.toLocaleString()}
          </p>
        </div>
        <div className="bg-card rounded-2xl border border-border p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            Est. Click Uplift
          </p>
          <p className="text-2xl font-black text-emerald-600 tabular-nums mt-1">
            +{kpis.totalUplift.toLocaleString()}
          </p>
        </div>
        <div className="bg-card rounded-2xl border border-border p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            Cannibalization Alerts
          </p>
          <p className="text-2xl font-black text-amber-600 tabular-nums mt-1">
            {kpis.cannibalCount}
          </p>
        </div>
      </div>

      {/* Sub-Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-border bg-card p-1 text-xs font-bold">
          <button
            type="button"
            onClick={() => setSubView("opportunities")}
            className={`px-4 py-2 rounded-lg transition-colors flex items-center gap-2 ${
              subView === "opportunities"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Opportunities ({filteredOpportunities.length})
          </button>
          <button
            type="button"
            onClick={() => setSubView("queue")}
            className={`px-4 py-2 rounded-lg transition-colors flex items-center gap-2 ${
              subView === "queue"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Wand2 className="w-3.5 h-3.5" />
            Batch Queue &amp; Approval Gate ({queue.length})
          </button>
          <button
            type="button"
            onClick={() => setSubView("snapshots")}
            className={`px-4 py-2 rounded-lg transition-colors flex items-center gap-2 ${
              subView === "snapshots"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Rollback Snapshots ({snapshots.length})
          </button>
        </div>

        {subView === "opportunities" && (
          <div className="flex flex-wrap items-center gap-2">
            {[5, 10, 20, 30].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => selectTopN(n)}
                className="px-2.5 py-1.5 rounded-lg bg-card border border-border text-xs font-semibold text-foreground hover:bg-muted transition-colors"
              >
                Top {n}
              </button>
            ))}
            {selectedIds.size > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-muted-foreground hover:text-foreground"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={handleAddSelectedToQueue}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 shadow-sm transition-all"
                >
                  <Play className="w-3.5 h-3.5" />
                  Queue Selected ({selectedIds.size})
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* VIEW 1: OPPORTUNITIES EXPLORER */}
      {subView === "opportunities" && (
        <div className="bg-card rounded-2xl border border-border shadow-sm overflow-hidden">
          {/* Filter Bar */}
          <div className="p-4 border-b border-border flex flex-wrap items-center gap-3 bg-muted/20">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by title, URL, or Search Console query..."
                className="w-full pl-8 pr-3 py-1.5 bg-background border border-border rounded-xl text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Filter className="w-3.5 h-3.5 text-muted-foreground" />
              <select
                value={difficultyFilter}
                onChange={(e) => setDifficultyFilter(e.target.value as any)}
                className="px-2.5 py-1.5 bg-background border border-border rounded-lg text-xs font-semibold"
              >
                <option value="ALL">All Difficulties</option>
                <option value="Easy">Easy</option>
                <option value="Medium">Medium</option>
                <option value="Hard">Hard</option>
              </select>

              <select
                value={modeFilter}
                onChange={(e) => setModeFilter(e.target.value as any)}
                className="px-2.5 py-1.5 bg-background border border-border rounded-lg text-xs font-semibold"
              >
                <option value="ALL">All Modes</option>
                <option value="SECTION_PATCH">SECTION_PATCH</option>
                <option value="FULL_REWRITE">FULL_REWRITE</option>
              </select>

              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as any)}
                className="px-2.5 py-1.5 bg-background border border-border rounded-lg text-xs font-semibold"
              >
                <option value="ALL">Posts + Pages + Docs</option>
                <option value="post">Posts Only</option>
                <option value="page">Pages Only</option>
                <option value="doc">BetterDocs Only</option>
              </select>

              <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-background border border-border rounded-lg cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyCannibalized}
                  onChange={(e) => setOnlyCannibalized(e.target.checked)}
                />
                <span>Cannibalized</span>
              </label>

              <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-background border border-border rounded-lg cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyStale}
                  onChange={(e) => setOnlyStale(e.target.checked)}
                />
                <span>Stale &gt;180d</span>
              </label>

              <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-background border border-border rounded-lg cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyMatchedWp}
                  onChange={(e) => setOnlyMatchedWp(e.target.checked)}
                />
                <span>Matched WP Only</span>
              </label>
            </div>
          </div>

          {filteredOpportunities.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Search className="w-8 h-8 text-muted-foreground mx-auto opacity-60" />
              <p className="text-sm font-bold text-foreground">No opportunities loaded yet</p>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Click <strong>Sync WP (Posts + Pages + Docs)</strong> and either{" "}
                <strong>Connect Search Console</strong> or <strong>Import GSC CSV</strong> to score rank &amp; refresh opportunities.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/30 text-[11px] uppercase tracking-wider text-muted-foreground">
                    <th className="p-3 w-10">
                      <input
                        type="checkbox"
                        checked={
                          filteredOpportunities.length > 0 &&
                          filteredOpportunities
                            .slice(0, 50)
                            .every((o) => selectedIds.has(o.id))
                        }
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedIds(
                              new Set(
                                filteredOpportunities
                                  .slice(0, 50)
                                  .map((o) => o.id)
                              )
                            );
                          } else {
                            setSelectedIds(new Set());
                          }
                        }}
                        className="w-4 h-4 rounded accent-primary cursor-pointer"
                      />
                    </th>
                    <th className="p-3">Page / Top Query</th>
                    <th className="p-3 text-right">Pos</th>
                    <th className="p-3 text-right">Impr</th>
                    <th className="p-3 text-right">CTR</th>
                    <th className="p-3 text-right">Est. Uplift</th>
                    <th className="p-3 text-right">Words</th>
                    <th className="p-3">Mode</th>
                    <th className="p-3">Tier</th>
                    <th className="p-3 text-right">Priority</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredOpportunities.slice(0, 150).map((op) => {
                    const isChecked = selectedIds.has(op.id);
                    const hasCannibal = op.cannibalizationPeers.length > 0;
                    const isCannibalOpen = expandedCannibalId === op.id;

                    return (
                      <React.Fragment key={op.id}>
                        <tr className="hover:bg-muted/20 transition-colors">
                          <td className="p-3 align-top">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleSelect(op.id)}
                              onClick={(e) => e.stopPropagation()}
                              className="w-4 h-4 rounded accent-primary cursor-pointer"
                            />
                          </td>
                          <td className="p-3 align-top max-w-md">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-bold text-foreground truncate">
                                    {op.title}
                                  </span>
                                  <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                                    {op.postType}
                                  </span>
                                  {op.daysSinceModified > 180 && (
                                    <span className="text-[10px] font-semibold text-amber-600">
                                      {op.daysSinceModified}d old
                                    </span>
                                  )}
                                </div>
                                <a
                                  href={op.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-[11px] text-muted-foreground hover:text-primary inline-flex items-center gap-1 truncate max-w-sm mt-0.5"
                                >
                                  {op.url}
                                  <ArrowUpRight className="w-3 h-3 shrink-0" />
                                </a>
                                {op.topQueries[0] && (
                                  <p className="text-[11px] text-muted-foreground mt-0.5">
                                    Top query:{" "}
                                    <span className="text-foreground font-medium">
                                      {op.topQueries[0].query}
                                    </span>{" "}
                                    ({op.topQueries[0].impressions.toLocaleString()} imp)
                                  </p>
                                )}
                                {hasCannibal && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedCannibalId(isCannibalOpen ? null : op.id)
                                    }
                                    className="mt-1 inline-flex items-center gap-1 text-[11px] font-bold text-amber-600 hover:underline"
                                  >
                                    <GitCompare className="w-3 h-3" />
                                    Cannibalizing {op.cannibalizationPeers.length} URL(s)
                                  </button>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="p-3 text-right tabular-nums font-bold align-top">
                            {op.position.toFixed(1)}
                          </td>
                          <td className="p-3 text-right tabular-nums align-top">
                            {op.impressions.toLocaleString()}
                          </td>
                          <td className="p-3 text-right tabular-nums align-top">
                            {(op.ctr * 100).toFixed(1)}%
                            <span className="block text-[10px] text-muted-foreground">
                              → {(op.targetCtr * 100).toFixed(0)}%
                            </span>
                          </td>
                          <td className="p-3 text-right tabular-nums font-bold text-emerald-600 align-top">
                            +{op.estClickUplift.toLocaleString()}
                          </td>
                          <td className="p-3 text-right tabular-nums align-top">
                            {op.wordCount > 0 ? op.wordCount.toLocaleString() : "—"}
                          </td>
                          <td className="p-3 align-top">
                            <span
                              className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded ${
                                op.editMode === "SECTION_PATCH"
                                  ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                                  : "bg-purple-500/15 text-purple-700 dark:text-purple-300"
                              }`}
                            >
                              {op.editMode}
                            </span>
                          </td>
                          <td className="p-3 align-top">
                            <span
                              className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded ${
                                op.difficultyTier === "Easy"
                                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                  : op.difficultyTier === "Medium"
                                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                    : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                              }`}
                            >
                              {op.difficultyTier}
                            </span>
                          </td>
                          <td className="p-3 text-right tabular-nums font-black align-top">
                            {op.priorityScore.toLocaleString()}
                          </td>
                        </tr>

                        {isCannibalOpen && (
                          <tr className="bg-amber-500/5">
                            <td colSpan={10} className="px-6 py-3">
                              <p className="text-[11px] font-bold text-amber-700 dark:text-amber-300 mb-1.5">
                                Overlapping Search Queries (&gt;500 impressions):
                              </p>
                              <div className="space-y-1">
                                {op.cannibalizationPeers.map((peer) => (
                                  <div
                                    key={peer.url}
                                    className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-background border border-border rounded-lg px-3 py-1.5"
                                  >
                                    <div>
                                      <span className="font-semibold text-foreground">
                                        {peer.title}
                                      </span>{" "}
                                      <span className="text-muted-foreground">({peer.url})</span>
                                    </div>
                                    <div className="text-muted-foreground tabular-nums">
                                      Query: <strong>{peer.sharedQuery}</strong> · Pos{" "}
                                      <strong>{peer.position}</strong> ·{" "}
                                      {peer.queryImpressions.toLocaleString()} imp
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* VIEW 2: BATCH QUEUE & APPROVAL GATE */}
      {subView === "queue" && (
        <div className="space-y-4">
          {/* Batch Action Bar */}
          <div className="bg-card rounded-2xl border border-border p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleRunStageABatch}
                disabled={
                  isRunningAudit ||
                  !queue.some((q) => q.status === "QUEUED" || q.status === "ERROR")
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-90 disabled:opacity-40 transition-all"
              >
                {isRunningAudit ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                1. Run Stage A Audit (3.5-flash-lite)
              </button>

              <button
                type="button"
                onClick={handleApproveAllEasy}
                disabled={!queue.some((q) => q.status === "AUDITED")}
                className="px-3 py-2 rounded-xl bg-background border border-border text-xs font-bold text-foreground hover:bg-muted disabled:opacity-40"
              >
                Approve All Easy
              </button>

              <button
                type="button"
                onClick={handleApproveAllAudited}
                disabled={!queue.some((q) => q.status === "AUDITED")}
                className="px-3 py-2 rounded-xl bg-background border border-border text-xs font-bold text-foreground hover:bg-muted disabled:opacity-40"
              >
                Approve All Audited
              </button>

              <button
                type="button"
                onClick={handleRunStageBApproved}
                disabled={isRunningGenerate || !queue.some((q) => q.status === "APPROVED")}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-40 transition-all"
              >
                {isRunningGenerate ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Wand2 className="w-3.5 h-3.5" />
                )}
                2. Generate Updates (Approved Only)
              </button>

              <button
                type="button"
                onClick={handleApplyGeneratedToWp}
                disabled={isApplyingUpdates || !queue.some((q) => q.status === "GENERATED")}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-40 transition-all"
              >
                {isApplyingUpdates ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                3. Apply In-Place to WordPress
              </button>
            </div>

            <div className="flex items-center gap-3 text-xs">
              <span className="text-muted-foreground tabular-nums">
                Batch cost: <strong className="text-foreground">{formatUsd(batchCostSummary.usd)}</strong>{" "}
                ({batchCostSummary.tokens.toLocaleString()} tok)
              </span>
              {queue.some((q) => q.status === "APPLIED") && (
                <button
                  type="button"
                  onClick={handleRollbackEntireBatch}
                  disabled={Boolean(isRollingBack)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Undo Entire Batch
                </button>
              )}
            </div>
          </div>

          {queue.length === 0 ? (
            <div className="bg-card rounded-2xl border border-border p-10 text-center space-y-2">
              <Wand2 className="w-8 h-8 text-muted-foreground mx-auto opacity-60" />
              <p className="text-sm font-bold text-foreground">Batch Queue is Empty</p>
              <p className="text-xs text-muted-foreground">
                Select opportunities from the Explorer (Top 5/10/20/30) or import custom URLs/CSV to begin.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {queue.map((item) => {
                const op = item.opportunity;
                const effectiveMode: RefreshEditMode =
                  item.editModeOverride || item.audit?.editMode || op.editMode;
                const isPreviewOpen = expandedPreviewIds.has(item.id);
                const snap = item.snapshotId
                  ? snapshots.find((s) => s.id === item.snapshotId)
                  : undefined;

                return (
                  <div
                    key={item.id}
                    className="bg-card rounded-2xl border border-border p-5 shadow-sm space-y-4"
                  >
                    {/* Card Top Row */}
                    <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`text-[10px] font-black uppercase px-2 py-0.5 rounded ${
                              item.status === "APPLIED"
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                : item.status === "APPROVED"
                                  ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                                  : item.status === "GENERATED"
                                    ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                                    : item.status === "ROLLED_BACK"
                                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                      : item.status === "ERROR"
                                        ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                                        : item.status === "SKIPPED"
                                          ? "bg-muted text-muted-foreground"
                                          : "bg-primary/10 text-primary"
                            }`}
                          >
                            {item.status}
                          </span>
                          <span className="text-[11px] font-mono text-muted-foreground">
                            {op.endpointBase}/{op.wpPostId}
                          </span>
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            Pos <strong>{op.position.toFixed(1)}</strong> ·{" "}
                            <strong>{op.impressions.toLocaleString()}</strong> imp ·{" "}
                            <strong className="text-emerald-600">
                              +{op.estClickUplift.toLocaleString()} clicks
                            </strong>{" "}
                            · {op.wordCount} words
                          </span>
                        </div>

                        <h3 className="text-sm font-bold text-foreground">{op.title}</h3>
                        <a
                          href={op.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] text-muted-foreground hover:text-primary inline-flex items-center gap-1"
                        >
                          {op.url}
                          <ArrowUpRight className="w-3 h-3" />
                        </a>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {/* Edit Mode Override */}
                        <select
                          value={effectiveMode}
                          disabled={
                            item.status === "GENERATED" ||
                            item.status === "APPLIED" ||
                            item.status === "ROLLED_BACK"
                          }
                          onChange={(e) =>
                            updateQueueItem(item.id, (prev) => ({
                              ...prev,
                              editModeOverride: e.target.value as RefreshEditMode,
                            }))
                          }
                          className="px-2.5 py-1.5 bg-background border border-border rounded-lg text-[11px] font-bold"
                        >
                          <option value="SECTION_PATCH">SECTION_PATCH (3.5-lite)</option>
                          <option value="FULL_REWRITE">FULL_REWRITE (3.8-flash)</option>
                        </select>

                        {(item.status === "QUEUED" || item.status === "ERROR") && (
                          <button
                            type="button"
                            onClick={() => runStageAForItem(item)}
                            className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:opacity-90"
                          >
                            Audit
                          </button>
                        )}

                        {item.status === "AUDITED" && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                updateQueueItem(item.id, (p) => ({ ...p, status: "APPROVED" }))
                              }
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateQueueItem(item.id, (p) => ({ ...p, status: "SKIPPED" }))
                              }
                              className="px-3 py-1.5 rounded-lg bg-background border border-border text-xs font-semibold text-muted-foreground hover:text-foreground"
                            >
                              Skip
                            </button>
                          </>
                        )}

                        {item.status === "APPROVED" && (
                          <button
                            type="button"
                            onClick={() =>
                              updateQueueItem(item.id, (p) => ({ ...p, status: "AUDITED" }))
                            }
                            className="px-3 py-1.5 rounded-lg bg-background border border-border text-xs font-semibold text-muted-foreground hover:text-foreground"
                          >
                            Unapprove
                          </button>
                        )}

                        {item.status === "APPLIED" && snap && !snap.rolledBackAt && (
                          <button
                            type="button"
                            onClick={() => handleRollbackSnapshot(snap, item.id)}
                            disabled={isRollingBack === snap.id}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-50"
                          >
                            {isRollingBack === snap.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <RotateCcw className="w-3.5 h-3.5" />
                            )}
                            Undo Post
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => setQueue((prev) => prev.filter((q) => q.id !== item.id))}
                          title="Remove from queue"
                          className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {item.error && (
                      <div className="p-2.5 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-xs flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{item.error}</span>
                      </div>
                    )}

                    {/* Stage A Audit Details + Editable Fact Sheet */}
                    {item.audit && (
                      <div className="rounded-xl bg-muted/25 border border-border p-4 space-y-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-foreground">
                            Stage A Audit Plan ({item.audit.modelUsed} · {formatUsd(item.audit.estimatedCostUsd)})
                          </span>
                          <span className="text-[11px] text-muted-foreground">
                            Difficulty: <strong>{item.audit.difficulty}</strong>
                          </span>
                        </div>

                        <div className="grid md:grid-cols-2 gap-3">
                          <div>
                            <p className="text-[10px] font-bold uppercase text-muted-foreground">
                              Proposed SEO Title
                            </p>
                            <p className="font-semibold text-foreground">{item.audit.seoTitle}</p>
                            <p className="text-[10px] font-bold uppercase text-muted-foreground mt-2">
                              Proposed Meta Description
                            </p>
                            <p className="text-muted-foreground">{item.audit.metaDesc}</p>
                          </div>

                          <div>
                            <p className="text-[10px] font-bold uppercase text-muted-foreground">
                              Recommended Updates &amp; Missing Sections
                            </p>
                            <ul className="list-disc pl-4 space-y-0.5 text-foreground mt-0.5">
                              {item.audit.summaryOfChanges.map((s, idx) => (
                                <li key={idx}>{s}</li>
                              ))}
                              {item.audit.missingSections.map((ms, idx) => (
                                <li key={`ms_${idx}`} className="text-sky-700 dark:text-sky-300">
                                  Add section: {ms}
                                </li>
                              ))}
                            </ul>
                            {item.audit.internalLinksToAdd.length > 0 && (
                              <p className="text-[11px] text-muted-foreground mt-1.5">
                                Internal links:{" "}
                                {item.audit.internalLinksToAdd.map((l) => l.anchorText).join(", ")}
                              </p>
                            )}
                          </div>
                        </div>

                        <div>
                          <label className="block text-[10px] font-bold uppercase text-muted-foreground mb-1">
                            Verified Facts / Circular Dates / Notes for Stage B (Editable)
                          </label>
                          <textarea
                            rows={2}
                            value={item.factSheet}
                            disabled={item.status === "APPLIED" || item.status === "ROLLED_BACK"}
                            onChange={(e) =>
                              updateQueueItem(item.id, (p) => ({ ...p, factSheet: e.target.value }))
                            }
                            placeholder="Optional: Add verified 2026/2027 circular dates, KES salary bands, KICD updates, or specific notes..."
                            className="w-full px-3 py-2 bg-background border border-border rounded-xl text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                          />
                        </div>
                      </div>
                    )}

                    {/* Stage B Generated Output Preview */}
                    {item.generated && (
                      <div className="rounded-xl bg-sky-500/5 border border-sky-500/20 p-4 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-foreground">
                            Stage B Output Ready: {item.generated.editMode} ({item.generated.modelUsed} ·{" "}
                            {formatUsd(item.generated.estimatedCostUsd)})
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedPreviewIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(item.id)) next.delete(item.id);
                                else next.add(item.id);
                                return next;
                              })
                            }
                            className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            {isPreviewOpen ? "Hide HTML Preview" : "Inspect Generated HTML"}
                            {isPreviewOpen ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>

                        {item.generated.sectionPatch?.patchNotes && (
                          <p className="text-muted-foreground">
                            Patch summary: {item.generated.sectionPatch.patchNotes}
                          </p>
                        )}
                        {item.generated.fullRewrite?.changesSummary && (
                          <p className="text-muted-foreground">
                            Rewrite summary: {item.generated.fullRewrite.changesSummary}
                          </p>
                        )}

                        {isPreviewOpen && (
                          <div className="mt-2 p-4 bg-background border border-border rounded-xl max-h-96 overflow-y-auto prose prose-sm dark:prose-invert max-w-none">
                            <div dangerouslySetInnerHTML={{ __html: item.generated.finalHtml }} />
                          </div>
                        )}
                      </div>
                    )}

                    {/* WordPress Update Result (Strictly Separated from Link Warnings) */}
                    {item.wpUpdateResult && (
                      <div className="space-y-2">
                        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 font-semibold">
                            <CheckCircle2 className="w-4 h-4 shrink-0" />
                            <span>
                              In-place update succeeded (HTTP {item.wpUpdateResult.statusCode})
                              {item.status === "ROLLED_BACK" ? " — Rolled Back to Snapshot" : ""}
                            </span>
                          </div>
                          <a
                            href={item.wpUpdateResult.updatedUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-bold underline"
                          >
                            View Live Post <ArrowUpRight className="w-3.5 h-3.5" />
                          </a>
                        </div>

                        {item.linkWarnings && item.linkWarnings.length > 0 && (
                          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-800 dark:text-amber-200 text-xs space-y-1">
                            <p className="font-bold flex items-center gap-1.5">
                              <AlertTriangle className="w-3.5 h-3.5" />
                              Non-Blocking Internal Link Warnings ({item.linkWarnings.length}) — Post update succeeded:
                            </p>
                            <ul className="list-disc pl-5 space-y-0.5 text-[11px]">
                              {item.linkWarnings.map((w, idx) => (
                                <li key={idx}>
                                  <span className="font-mono">{w.href}</span>: {w.detail}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* VIEW 3: ROLLBACK SNAPSHOTS */}
      {subView === "snapshots" && (
        <div className="bg-card rounded-2xl border border-border shadow-sm overflow-hidden">
          {snapshots.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <History className="w-8 h-8 text-muted-foreground mx-auto opacity-60" />
              <p className="text-sm font-bold text-foreground">No Rollback Snapshots Yet</p>
              <p className="text-xs text-muted-foreground">
                Every in-place WordPress refresh automatically saves a pre-update snapshot here so you can restore any post or entire batch in one click.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {snapshots.map((snap) => (
                <div
                  key={snap.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-[10px] font-black uppercase px-2 py-0.5 rounded ${
                          snap.rolledBackAt
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                            : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        }`}
                      >
                        {snap.rolledBackAt ? "ROLLED BACK" : "SNAPSHOT SAVED"}
                      </span>
                      <span className="font-mono text-muted-foreground">
                        {snap.endpointBase}/{snap.wpPostId}
                      </span>
                      <span className="text-muted-foreground inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {new Date(snap.capturedAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="font-bold text-foreground truncate">{snap.title}</p>
                    <p className="text-[11px] text-muted-foreground truncate">{snap.url}</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleRollbackSnapshot(snap)}
                      disabled={isRollingBack === snap.id}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-50"
                    >
                      {isRollingBack === snap.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="w-3.5 h-3.5" />
                      )}
                      {snap.rolledBackAt ? "Re-Apply Restore" : "Restore Snapshot"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Custom URL / CSV Batch Import Modal */}
      {showCustomModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="bg-card rounded-2xl border border-border max-w-2xl w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-foreground">
                Import Custom URLs or CSV Batch
              </h3>
              <button
                type="button"
                onClick={() => setShowCustomModal(false)}
                className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-muted-foreground">
              Paste one URL per line (optionally <code>url | verified fact sheet</code>) or a CSV with columns{" "}
              <code>url,topic,factSheet,editMode</code>. Sync WordPress first so each URL resolves to its live post/page/doc ID.
            </p>
            <textarea
              rows={8}
              value={customBatchText}
              onChange={(e) => setCustomBatchText(e.target.value)}
              placeholder={`https://teacher.co.ke/tsc-promotion-circular-2026/ | Updated 2026 TSC C4-C5 circular dated 15 March 2026\nhttps://education.co.ke/knec-kcse-timetable/`}
              className="w-full p-3 bg-background border border-border rounded-xl text-xs font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCustomModal(false)}
                className="px-4 py-2 rounded-xl bg-muted text-xs font-bold text-foreground"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleImportCustomBatch}
                className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-90"
              >
                Build Custom Queue
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
