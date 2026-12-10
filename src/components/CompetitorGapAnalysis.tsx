import { useEffect, useMemo, useState } from "react";
import {
  Sparkles,
  Loader2,
  Target,
  AlertCircle,
  Globe,
  Plus,
  Check,
  History,
  Send,
  Trash2,
  CheckSquare,
  Square,
  Calendar,
  Coins,
  CheckCircle2,
  Clock,
  Layers,
  Download,
} from "lucide-react";
import { collection, deleteDoc, doc, onSnapshot, query, setDoc, where, limit } from "firebase/firestore";
import { auth, db, handleFirestoreError, OperationType, sanitizeForFirestore } from "../lib/firebase";
import { analyzeCompetitorGap } from "../lib/gemini";
import { logActivity } from "../lib/activity";
import { useSecurityPin } from "../context/SecurityPinContext";
import { formatWpSiteOptionLabel } from "../lib/editorialConfig";
import {
  ApiOptimizationSettings,
  ArticleDraft,
  BulkPrefillPayload,
  Competitor,
  CompetitorGapReport,
  GapTopicItem,
  GapTopicStatus,
  WPSite,
} from "../types";

interface CompetitorGapAnalysisProps {
  siteUrl: string;
  sites?: WPSite[];
  optimization?: ApiOptimizationSettings;
  savedCompetitors?: Competitor[];
  drafts?: ArticleDraft[];
  onSendToBulk?: (payload: BulkPrefillPayload) => void;
  onOpenDraft?: (draft: ArticleDraft) => void;
}

function inferSiteName(url: string, label?: string): string {
  const combined = `${url} ${label || ""}`.toLowerCase();
  if (combined.includes("teacher.ac")) return "Teacher.ac";
  if (combined.includes("education.co.ke")) return "Education.co.ke";
  if (combined.includes("careermap.co.ke")) return "CareerMap.co.ke";
  if (combined.includes("teacher.co.ke")) return "Teacher.co.ke";
  try {
    const norm = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    const host = new URL(norm).hostname.replace(/^www\./i, "");
    if (host) return host;
  } catch {
    // ignore
  }
  return (label || "").trim() || "Teacher.co.ke";
}

function normalizeUrlList(urls: string[]): string[] {
  return Array.from(
    new Set(
      urls
        .map((u) => u.trim().replace(/\/$/, "").toLowerCase())
        .filter(Boolean)
    )
  ).sort();
}

export default function CompetitorGapAnalysis({
  siteUrl,
  sites = [],
  optimization,
  savedCompetitors = [],
  drafts = [],
  onSendToBulk,
  onOpenDraft,
}: CompetitorGapAnalysisProps) {
  const { requirePinConfirmation } = useSecurityPin();
  const userId = auth.currentUser?.uid || "";

  const siteOptions = useMemo(() => {
    const seenIds = new Set<string>();
    const seenUrls = new Set<string>();
    const options: { id: string; label: string; url: string; name: string }[] = [];

    for (const s of sites) {
      const cleanUrl = (s.wpUrl || "").trim().replace(/\/$/, "");
      if (!cleanUrl || seenIds.has(s.id)) continue;
      seenIds.add(s.id);
      seenUrls.add(cleanUrl.toLowerCase());
      options.push({
        id: s.id,
        label: formatWpSiteOptionLabel(s, sites),
        url: cleanUrl,
        name: s.name || inferSiteName(cleanUrl),
      });
    }

    if (siteUrl && !seenUrls.has(siteUrl.trim().replace(/\/$/, "").toLowerCase())) {
      const clean = siteUrl.trim().replace(/\/$/, "");
      options.unshift({
        id: "primary-site",
        label: clean,
        url: clean,
        name: inferSiteName(clean),
      });
    }

    return options;
  }, [sites, siteUrl]);

  const [selectedSiteMode, setSelectedSiteMode] = useState<string>(() =>
    siteOptions[0]?.url || siteUrl || "__custom__"
  );
  const [customSiteUrl, setCustomSiteUrl] = useState<string>("");

  useEffect(() => {
    if (selectedSiteMode !== "__custom__" && siteOptions.length > 0) {
      const exists = siteOptions.some((opt) => opt.url === selectedSiteMode);
      if (!exists) {
        setSelectedSiteMode(siteOptions[0].url);
      }
    }
  }, [siteOptions, selectedSiteMode]);

  const activeTargetSiteUrl =
    selectedSiteMode === "__custom__" ? customSiteUrl.trim() : selectedSiteMode;

  const activeSiteName = useMemo(() => {
    const opt = siteOptions.find((o) => o.url === activeTargetSiteUrl);
    return inferSiteName(activeTargetSiteUrl, opt?.name);
  }, [siteOptions, activeTargetSiteUrl]);

  const [competitors, setCompetitors] = useState(() =>
    savedCompetitors.map((c) => c.url).filter(Boolean).join(", ")
  );
  const [hasEdited, setHasEdited] = useState(false);
  const [reports, setReports] = useState<CompetitorGapReport[]>([]);
  const [activeReportId, setActiveReportId] = useState<string | null>(null);
  const [selectedTopicIds, setSelectedTopicIds] = useState<string[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState("");
  const [infoNotice, setInfoNotice] = useState("");
  const [confirmDeleteReportId, setConfirmDeleteReportId] = useState<string | null>(null);
  const [topicFilter, setTopicFilter] = useState<"all" | GapTopicStatus>("all");

  useEffect(() => {
    if (!hasEdited && !competitors.trim() && savedCompetitors.length > 0) {
      setCompetitors(savedCompetitors.map((c) => c.url).filter(Boolean).join(", "));
    }
  }, [savedCompetitors, hasEdited, competitors]);

  // Load saved reports from localStorage + sync Firestore gap_reports
  useEffect(() => {
    if (!userId) return;
    const storageKey = `eduauto_gap_reports_${userId}`;

    try {
      const cached = localStorage.getItem(storageKey);
      if (cached) {
        const parsed = JSON.parse(cached) as CompetitorGapReport[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          const sorted = [...parsed].sort((a, b) => b.createdAt - a.createdAt);
          setReports(sorted);
          setActiveReportId((prev) => prev || sorted[0].id);
        }
      }
    } catch {
      // ignore invalid cache
    }

    const q = query(
      collection(db, "gap_reports"),
      where("userId", "==", userId),
      limit(40)
    );

    const unsubscribe = onSnapshot(
      q,
      (snap) => {
        const cloudReports = snap.docs.map((d) => d.data() as CompetitorGapReport);
        if (cloudReports.length > 0 || (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites)) {
          const sorted = [...cloudReports].sort((a, b) => b.createdAt - a.createdAt);
          setReports(sorted);
          try {
            localStorage.setItem(storageKey, JSON.stringify(sorted));
          } catch {
            // ignore quota
          }
          setActiveReportId((prev) => {
            if (prev && sorted.some((r) => r.id === prev)) return prev;
            return sorted[0]?.id || null;
          });
        }
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, "gap_reports");
      }
    );

    return () => unsubscribe();
  }, [userId]);

  const activeReport = useMemo(
    () => reports.find((r) => r.id === activeReportId) || null,
    [reports, activeReportId]
  );

  // Reset topic checkboxes when switching active report
  useEffect(() => {
    if (!activeReport) {
      setSelectedTopicIds([]);
      return;
    }
    const defaultPending = activeReport.gaps
      .filter((g) => g.status === "pending")
      .map((g) => g.id);
    setSelectedTopicIds(defaultPending);
  }, [activeReport?.id]);

  const selectedCompetitorList = useMemo(
    () =>
      competitors
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean),
    [competitors]
  );

  // Find an existing identical saved report so user can reuse without burning AI tokens
  const matchingCachedReport = useMemo(() => {
    if (!activeTargetSiteUrl || selectedCompetitorList.length === 0) return null;
    const normTarget = activeTargetSiteUrl.trim().replace(/\/$/, "").toLowerCase();
    const normComps = JSON.stringify(normalizeUrlList(selectedCompetitorList));
    return (
      reports.find(
        (r) =>
          r.targetSiteUrl.trim().replace(/\/$/, "").toLowerCase() === normTarget &&
          JSON.stringify(normalizeUrlList(r.competitorUrls)) === normComps
      ) || null
    );
  }, [reports, activeTargetSiteUrl, selectedCompetitorList]);

  const persistReport = async (report: CompetitorGapReport) => {
    setReports((prev) => {
      const exists = prev.some((r) => r.id === report.id);
      const next = exists
        ? prev.map((r) => (r.id === report.id ? report : r))
        : [report, ...prev];
      const sorted = [...next].sort((a, b) => b.createdAt - a.createdAt);
      if (userId) {
        try {
          localStorage.setItem(`eduauto_gap_reports_${userId}`, JSON.stringify(sorted));
        } catch {
          // ignore
        }
      }
      return sorted;
    });

    if (userId) {
      try {
        await setDoc(doc(db, "gap_reports", report.id), sanitizeForFirestore(report));
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `gap_reports/${report.id}`);
      }
    }
  };

  const handleToggleSavedCompetitor = (url: string) => {
    const cleanUrl = url.trim();
    const exists = selectedCompetitorList.some(
      (c) => c.toLowerCase() === cleanUrl.toLowerCase()
    );
    const nextList = exists
      ? selectedCompetitorList.filter((c) => c.toLowerCase() !== cleanUrl.toLowerCase())
      : [...selectedCompetitorList, cleanUrl];
    setCompetitors(nextList.join(", "));
    setHasEdited(true);
    setError("");
  };

  const handleAnalyze = async (forceFresh = true) => {
    if (!activeTargetSiteUrl) {
      setError("Please select or enter a target site URL to compare against.");
      return;
    }

    if (selectedCompetitorList.length === 0) {
      setError("Please enter at least one competitor URL (comma separated).");
      return;
    }

    if (!forceFresh && matchingCachedReport) {
      setActiveReportId(matchingCachedReport.id);
      setInfoNotice("Loaded saved report from history (0 AI tokens used).");
      setError("");
      return;
    }

    setIsGenerating(true);
    setError("");
    setInfoNotice("");
    try {
      const result = await analyzeCompetitorGap(
        activeTargetSiteUrl,
        selectedCompetitorList,
        optimization
      );
      if (result.length === 0) {
        setError("No content gaps were returned. Try specifying a more specific competitor URL.");
      } else {
        const now = Date.now();
        const reportId = `gap_${now}_${Math.random().toString(36).slice(2, 6)}`;
        const gapItems: GapTopicItem[] = result.map((topic, idx) => ({
          id: `t_${now}_${idx}`,
          topic,
          status: "pending",
          updatedAt: now,
        }));
        const newReport: CompetitorGapReport = {
          id: reportId,
          userId: userId || "local",
          targetSiteUrl: activeTargetSiteUrl,
          targetSiteName: activeSiteName,
          competitorUrls: selectedCompetitorList,
          gaps: gapItems,
          tokensEstimated: 650,
          createdAt: now,
          updatedAt: now,
        };
        await persistReport(newReport);
        setActiveReportId(reportId);
        setSelectedTopicIds(gapItems.map((g) => g.id));
        setInfoNotice(`Gap report saved (${new Date(now).toLocaleString()}).`);
        logActivity(
          "competitor_gap_report",
          `Analyzed ${selectedCompetitorList.length} competitors for ${activeTargetSiteUrl} (${result.length} gaps)`
        ).catch(() => {});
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

  const handleToggleTopicSelect = (id: string) => {
    setSelectedTopicIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSetTopicStatus = async (topicId: string, nextStatus: GapTopicStatus) => {
    if (!activeReport) return;
    const now = Date.now();
    const updatedReport: CompetitorGapReport = {
      ...activeReport,
      updatedAt: now,
      gaps: activeReport.gaps.map((g) =>
        g.id === topicId ? { ...g, status: nextStatus, updatedAt: now } : g
      ),
    };
    await persistReport(updatedReport);
  };

  const handleSendSelectedToBulk = () => {
    if (!activeReport || selectedTopicIds.length === 0 || !onSendToBulk) return;
    const selectedItems = activeReport.gaps.filter((g) => selectedTopicIds.includes(g.id));
    if (selectedItems.length === 0) return;

    const matchedSite = sites.find(
      (s) =>
        s.wpUrl.trim().replace(/\/$/, "").toLowerCase() ===
        (activeReport.targetSiteUrl || "").trim().replace(/\/$/, "").toLowerCase()
    );

    // Hand off to Bulk Generator; topics are marked "In Bulk" once the job is actually queued/started.
    onSendToBulk({
      topics: selectedItems.map((i) => i.topic),
      siteName: activeReport.targetSiteName || inferSiteName(activeReport.targetSiteUrl),
      targetSiteId: matchedSite?.id,
      sourceGapReportId: activeReport.id,
      sourceGapIds: selectedItems.map((i) => i.id),
    });
  };

  const handleDeleteReport = async (report: CompetitorGapReport) => {
    const confirmed = await requirePinConfirmation({
      actionLabel: `Delete Gap Report (${report.targetSiteUrl} - ${new Date(report.createdAt).toLocaleDateString()})`,
      category: "delete",
    });
    if (!confirmed) return;

    const next = reports.filter((r) => r.id !== report.id);
    setReports(next);
    if (userId) {
      try {
        localStorage.setItem(`eduauto_gap_reports_${userId}`, JSON.stringify(next));
      } catch {
        // ignore
      }
      try {
        await deleteDoc(doc(db, "gap_reports", report.id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `gap_reports/${report.id}`);
      }
    }
    if (activeReportId === report.id) {
      setActiveReportId(next[0]?.id || null);
    }
    setConfirmDeleteReportId(null);
  };

  return (
    <div className="p-4 sm:p-6 md:p-8 max-w-6xl mx-auto space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left/Main Column: Setup + Active Report */}
        <div className="lg:col-span-8 space-y-6">
          <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
            <div className="mb-5">
              <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                <Target className="w-5 h-5 text-info" /> Competitor Gap Analysis
              </h3>
              <p className="text-xs text-muted-foreground mt-1">
                Compare{" "}
                {activeTargetSiteUrl ? (
                  <span className="font-semibold text-foreground">{activeTargetSiteUrl}</span>
                ) : (
                  "your publication"
                )}{" "}
                against competitor domains. Reports are saved by date &amp; time so you can track follow-ups and save AI tokens.
              </p>
            </div>

            <div className="mb-4 space-y-2">
              <label className="block text-xs font-semibold text-foreground">
                Your Site to Compare
              </label>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <select
                  value={selectedSiteMode}
                  onChange={(e) => {
                    setSelectedSiteMode(e.target.value);
                    if (error) setError("");
                  }}
                  disabled={isGenerating}
                  className="flex-1 px-4 py-2.5 bg-background border border-border rounded-lg text-sm font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-info/40 cursor-pointer"
                >
                  {siteOptions.map((opt) => (
                    <option key={opt.id} value={opt.url}>
                      {opt.label}
                    </option>
                  ))}
                  <option value="__custom__">Custom site URL...</option>
                </select>

                {selectedSiteMode === "__custom__" && (
                  <input
                    type="url"
                    value={customSiteUrl}
                    onChange={(e) => {
                      setCustomSiteUrl(e.target.value);
                      if (error) setError("");
                    }}
                    placeholder="e.g. https://teacher.co.ke"
                    disabled={isGenerating}
                    className="flex-1 px-4 py-2.5 bg-background border border-border rounded-lg text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-info/40"
                  />
                )}
              </div>
            </div>

            <label className="block text-xs font-semibold text-foreground mb-1.5">
              Competitor URLs
            </label>
            <input
              type="text"
              className="w-full px-4 py-2.5 bg-background border border-border rounded-lg mb-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-info/40"
              placeholder="e.g. https://kcserevision.com, https://newsblaze.co.ke (comma separated)"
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
                {savedCompetitors.map((comp) => {
                  const isAdded = selectedCompetitorList.some(
                    (c) => c.toLowerCase() === (comp.url || "").trim().toLowerCase()
                  );
                  return (
                    <button
                      key={comp.id}
                      type="button"
                      onClick={() => handleToggleSavedCompetitor(comp.url)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                        isAdded
                          ? "bg-info/15 border-info/30 text-info"
                          : "bg-muted hover:bg-muted-hover text-foreground border-border"
                      }`}
                    >
                      {isAdded ? (
                        <Check className="w-3 h-3 text-info" />
                      ) : (
                        <Plus className="w-3 h-3 text-info" />
                      )}
                      {comp.name || comp.url}
                    </button>
                  );
                })}
              </div>
            )}

            {matchingCachedReport && activeReportId !== matchingCachedReport.id && (
              <div className="mb-4 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="flex items-start gap-2 text-emerald-700 dark:text-emerald-300">
                  <Coins className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    Saved report found from{" "}
                    <strong>{new Date(matchingCachedReport.createdAt).toLocaleString()}</strong> (
                    {matchingCachedReport.gaps.filter((g) => g.status === "addressed").length}/
                    {matchingCachedReport.gaps.length} addressed). Load it without spending AI tokens.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleAnalyze(false)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold shrink-0 transition-colors"
                >
                  Load Saved (0 Tokens)
                </button>
              </div>
            )}

            {error && (
              <div className="mb-4 p-3 rounded-lg bg-destructive/10 border border-destructive/20 flex items-start gap-2 text-xs text-destructive font-medium">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {infoNotice && !error && (
              <div className="mb-4 p-3 rounded-lg bg-info/10 border border-info/20 flex items-center gap-2 text-xs text-info font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{infoNotice}</span>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                onClick={() => handleAnalyze(true)}
                disabled={isGenerating}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-info/15 text-info border border-info/25 rounded-lg text-sm font-bold hover:bg-info/25 transition-all disabled:opacity-50"
              >
                {isGenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {isGenerating
                  ? "Analyzing Competitor Gaps..."
                  : matchingCachedReport
                    ? "Re-run Fresh Analysis"
                    : "Analyze Gaps"}
              </button>
            </div>
          </div>

          {/* Active Saved Report Viewer + Bulk Generator Handoff */}
          {activeReport && (
            <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-bold text-foreground">
                      Topic Opportunities — {activeReport.targetSiteName || activeReport.targetSiteUrl}
                    </h4>
                    <span className="px-2 py-0.5 rounded-md bg-muted text-muted-foreground text-[11px] font-bold">
                      {activeReport.gaps.filter((g) => g.status === "addressed").length}/
                      {activeReport.gaps.length} Addressed
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5" />
                    Generated {new Date(activeReport.createdAt).toLocaleString()} •{" "}
                    {activeReport.competitorUrls.length} competitor
                    {activeReport.competitorUrls.length === 1 ? "" : "s"}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const lines = [
                        `# Competitor Gap Analysis — ${activeReport.targetSiteName || activeReport.targetSiteUrl}`,
                        `Generated: ${new Date(activeReport.createdAt).toLocaleString()}`,
                        `Competitors: ${activeReport.competitorUrls.join(", ")}`,
                        "",
                        "## Topic Opportunities",
                        ...activeReport.gaps.map(
                          (g, idx) => `${idx + 1}. [${g.status.toUpperCase()}] ${g.topic}`
                        ),
                      ];
                      const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = `gap-report-${new Date(activeReport.createdAt).toISOString().slice(0, 10)}.md`;
                      document.body.appendChild(a);
                      a.click();
                      document.body.removeChild(a);
                      URL.revokeObjectURL(url);
                    }}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-muted hover:bg-muted-hover text-foreground text-xs font-bold transition-all border border-border"
                    title="Export report as Markdown"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export
                  </button>
                  {onSendToBulk && (
                    <button
                      type="button"
                      onClick={handleSendSelectedToBulk}
                      disabled={selectedTopicIds.length === 0}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-bold shadow-sm transition-all disabled:opacity-40 shrink-0"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Send to Bulk Generator ({selectedTopicIds.length})
                    </button>
                  )}
                </div>
              </div>

              {/* Bulk selection quick actions & status filter */}
              <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedTopicIds(activeReport.gaps.map((g) => g.id))}
                    className="px-2.5 py-1 rounded-lg bg-muted hover:bg-muted-hover text-foreground font-semibold transition-colors"
                  >
                    Select All ({activeReport.gaps.length})
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTopicIds(
                        activeReport.gaps.filter((g) => g.status !== "addressed").map((g) => g.id)
                      )
                    }
                    className="px-2.5 py-1 rounded-lg bg-muted hover:bg-muted-hover text-foreground font-semibold transition-colors"
                  >
                    Select Unaddressed (
                    {activeReport.gaps.filter((g) => g.status !== "addressed").length})
                  </button>
                  {selectedTopicIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedTopicIds([])}
                      className="px-2.5 py-1 rounded-lg text-muted-foreground hover:text-foreground font-semibold transition-colors"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1 bg-muted/60 p-1 rounded-lg border border-border">
                  {(
                    [
                      { id: "all", label: "All" },
                      { id: "pending", label: "Pending" },
                      { id: "queued", label: "In Bulk" },
                      { id: "addressed", label: "Addressed" },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setTopicFilter(f.id)}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-bold transition-colors ${
                        topicFilter === f.id
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <ul className="space-y-2.5 mt-1">
                {activeReport.gaps
                  .filter((item) => topicFilter === "all" || item.status === topicFilter)
                  .map((item, i) => {
                  const isChecked = selectedTopicIds.includes(item.id);
                  return (
                    <li
                      key={item.id}
                      className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl border transition-all ${
                        isChecked
                          ? "bg-primary/5 border-primary/30"
                          : "bg-background border-border"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleToggleTopicSelect(item.id)}
                        className="flex items-start gap-3 text-left flex-1 min-w-0"
                      >
                        <span className="mt-0.5 text-primary shrink-0">
                          {isChecked ? (
                            <CheckSquare className="w-4 h-4" />
                          ) : (
                            <Square className="w-4 h-4 text-muted-foreground" />
                          )}
                        </span>
                        <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-info/15 text-info text-[11px] font-bold shrink-0 mt-0.5">
                          {i + 1}
                        </span>
                        <span
                          className={`text-sm font-medium leading-snug ${
                            item.status === "addressed"
                              ? "line-through text-muted-foreground"
                              : "text-foreground"
                          }`}
                        >
                          {item.topic}
                        </span>
                      </button>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0 pl-7 sm:pl-0">
                        {item.draftId && onOpenDraft && (() => {
                          const linkedDraft = drafts.find((d) => d.id === item.draftId);
                          if (!linkedDraft) return null;
                          return (
                            <button
                              type="button"
                              onClick={() => onOpenDraft(linkedDraft)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-primary text-white hover:bg-primary-hover shadow-sm transition-all"
                              title="Review generated draft in Article Editor"
                            >
                              Review Draft
                            </button>
                          );
                        })()}
                        {(
                          [
                            { id: "pending", label: "Pending", Icon: Clock },
                            { id: "queued", label: "In Bulk", Icon: Layers },
                            { id: "addressed", label: "Addressed", Icon: CheckCircle2 },
                          ] as const
                        ).map(({ id: st, label, Icon }) => {
                          const active = item.status === st;
                          return (
                            <button
                              key={st}
                              type="button"
                              onClick={() => handleSetTopicStatus(item.id, st)}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold border transition-all ${
                                active
                                  ? st === "addressed"
                                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                                    : st === "queued"
                                      ? "bg-info/15 text-info border-info/30"
                                      : "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
                                  : "bg-card text-muted-foreground border-border hover:text-foreground"
                              }`}
                            >
                              <Icon className="w-3 h-3" />
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>

        {/* Right Column: Dated Gap Reports History */}
        <aside className="lg:col-span-4 bg-card rounded-2xl shadow-sm border border-border p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-border">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-primary" />
              <h4 className="text-sm font-bold text-foreground">Saved Gap Reports</h4>
            </div>
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-muted text-muted-foreground">
              {reports.length}
            </span>
          </div>

          {reports.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              No saved gap reports yet. Run your first analysis to store dated follow-up records and avoid re-spending tokens.
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[620px] overflow-y-auto pr-1">
              {reports.map((report) => {
                const isSelected = report.id === activeReportId;
                const addressedCount = report.gaps.filter((g) => g.status === "addressed").length;
                return (
                  <div
                    key={report.id}
                    className={`p-3.5 rounded-xl border transition-all ${
                      isSelected
                        ? "bg-primary/10 border-primary/40 shadow-sm"
                        : "bg-background border-border hover:border-border-dark"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveReportId(report.id);
                          setInfoNotice("");
                        }}
                        className="text-left flex-1 min-w-0"
                      >
                        <p className="text-xs font-bold text-foreground truncate">
                          {report.targetSiteName || report.targetSiteUrl}
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-1">
                          <Calendar className="w-3 h-3 shrink-0" />
                          {new Date(report.createdAt).toLocaleString([], {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}
                        </p>
                        <div className="flex items-center gap-2 mt-2 text-[11px]">
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold">
                            {addressedCount}/{report.gaps.length} done
                          </span>
                          <span className="text-muted-foreground truncate">
                            vs {report.competitorUrls.length} domain
                            {report.competitorUrls.length === 1 ? "" : "s"}
                          </span>
                        </div>
                      </button>

                      {confirmDeleteReportId === report.id ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleDeleteReport(report)}
                            className="px-2 py-1 rounded bg-destructive text-white text-[10px] font-bold"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteReportId(null)}
                            className="px-2 py-1 rounded bg-muted text-muted-foreground text-[10px] font-bold"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteReportId(report.id)}
                          className="p-1 text-muted-foreground hover:text-destructive transition-colors shrink-0"
                          title="Delete saved report"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
