import { useEffect, useMemo, useState } from "react";
import {
  ShieldCheck,
  Grid3X3,
  Link2Off,
  CalendarClock,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  Wrench,
  Sparkles,
  Plus,
} from "lucide-react";
import {
  AnnualRefreshTarget,
  ArticleDraft,
  ArticleVersion,
  BulkPrefillPayload,
  PublishedCatalogEntry,
  SiteBrokenLinkAuditReport,
  WPSettings,
} from "../types";
import { auth } from "../lib/firebase";
import { countWordsFromHtml } from "../lib/articlePresets";
import { resolveEffectiveSchemaType } from "../lib/seoUtils";
import { formatWpSiteOptionLabel } from "../lib/editorialConfig";
import {
  loadPublishedCatalog,
  normalizeCatalogHost,
  syncWordPressCatalog,
} from "../lib/publishedCatalog";

interface SiteMaintenanceHubProps {
  settings: WPSettings;
  drafts: ArticleDraft[];
  isSuperAdmin?: boolean;
  onOpenDraft: (draft: ArticleDraft) => void;
  onSaveDraft: (draft: ArticleDraft) => Promise<void>;
  onSendToBulk: (payload: BulkPrefillPayload) => void;
}

const MATRIX_GRADES = [
  "PP1",
  "PP2",
  "Grade 1",
  "Grade 2",
  "Grade 3",
  "Grade 4",
  "Grade 5",
  "Grade 6",
  "Grade 7",
  "Grade 8",
  "Grade 9",
  "Grade 10",
  "Grade 11",
  "Grade 12",
  "Form 1",
  "Form 2",
  "Form 3",
  "Form 4",
];

const MATRIX_SUBJECTS = [
  "Mathematics",
  "English",
  "Kiswahili",
  "Integrated Science",
  "Biology",
  "Chemistry",
  "Physics",
  "Social Studies",
  "History",
  "Geography",
  "CRE",
  "Business Studies",
  "Agriculture",
  "Computer Studies",
  "Sports and Recreation",
];

type ResourceFilterType = "all" | "notes" | "schemes" | "lesson plans" | "assessments";

export default function SiteMaintenanceHub({
  settings,
  drafts,
  isSuperAdmin = false,
  onOpenDraft,
  onSaveDraft,
  onSendToBulk,
}: SiteMaintenanceHubProps) {
  const [subTab, setSubTab] = useState<"matrix" | "audit" | "refresh">("matrix");
  const [selectedSiteId, setSelectedSiteId] = useState<string>(
    () => settings.sites?.[0]?.id || ""
  );

  useEffect(() => {
    if (
      settings.sites.length > 0 &&
      !settings.sites.some((s) => s.id === selectedSiteId)
    ) {
      setSelectedSiteId(settings.sites[0].id);
    }
  }, [settings.sites, selectedSiteId]);

  const selectedSite = useMemo(
    () =>
      settings.sites.find((s) => s.id === selectedSiteId) || settings.sites[0],
    [settings.sites, selectedSiteId]
  );

  const selectedSiteHost = useMemo(
    () => normalizeCatalogHost(selectedSite?.wpUrl),
    [selectedSite?.wpUrl]
  );

  const customGeminiApiKey = useMemo(
    () =>
      settings.apiOptimizationSettings?.aiProviders?.find(
        (p) => p.isEnabled && p.type === "gemini" && p.apiKey?.trim()
      )?.apiKey?.trim() || undefined,
    [settings.apiOptimizationSettings]
  );

  // Catalog state for Curriculum Coverage Matrix
  const [catalog, setCatalog] = useState<PublishedCatalogEntry[]>([]);
  const [isSyncingCatalog, setIsSyncingCatalog] = useState(false);
  const [resourceFilter, setResourceFilter] = useState<ResourceFilterType>("all");
  const [matrixGradeFilter, setMatrixGradeFilter] = useState<string>("all");

  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    let cancelled = false;
    loadPublishedCatalog({
      userId: uid,
      isSuperAdmin,
      drafts,
      sites: settings.sites,
    })
      .then((entries) => {
        if (!cancelled) setCatalog(entries);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [drafts, settings.sites, isSuperAdmin]);

  const handleSyncWpCatalog = async () => {
    const uid = auth.currentUser?.uid;
    if (!uid || !selectedSite) return;
    setIsSyncingCatalog(true);
    try {
      const { entries } = await syncWordPressCatalog({
        userId: uid,
        wpSite: selectedSite,
        existingCatalog: catalog,
      });
      setCatalog(entries);
    } catch {
      // handled gracefully
    } finally {
      setIsSyncingCatalog(false);
    }
  };

  // Site-filtered catalog & draft corpus for the Coverage Matrix
  const matrixEvaluation = useMemo(() => {
    const siteCatalog = catalog.filter((entry) => {
      if (!selectedSite) return true;
      if (entry.siteId && entry.siteId === selectedSite.id) return true;
      if (selectedSiteHost && entry.siteHost === selectedSiteHost) return true;
      return false;
    });

    const siteDrafts = drafts.filter((d) => {
      const av = d.versions?.find((v) => v.id === d.activeVersionId) || d.versions?.[0];
      const tSiteId = av?.targetSiteId || d.targetSiteId;
      if (!selectedSite) return true;
      if (tSiteId && tSiteId === selectedSite.id) return true;
      const host = normalizeCatalogHost(av?.publishedUrl || d.publishedUrl);
      if (selectedSiteHost && host && host === selectedSiteHost) return true;
      return false;
    });

    const matchesResourceFilter = (hay: string): boolean => {
      if (resourceFilter === "all") return true;
      if (resourceFilter === "notes") return /\bnotes?\b/i.test(hay);
      if (resourceFilter === "schemes") return /\bschemes?\b/i.test(hay);
      if (resourceFilter === "lesson plans") return /\blesson\s*plans?\b/i.test(hay);
      if (resourceFilter === "assessments") return /\b(exam|assessment|opener|mid\s*term|end\s*term|kpsea|kcse)\b/i.test(hay);
      return true;
    };

    const gradesToShow =
      matrixGradeFilter === "all"
        ? MATRIX_GRADES
        : MATRIX_GRADES.filter((g) => g === matrixGradeFilter);

    type CellInfo = {
      grade: string;
      subject: string;
      status: "live" | "draft" | "missing";
      title?: string;
      url?: string;
      draft?: ArticleDraft;
    };

    let liveCount = 0;
    let draftCount = 0;
    let missingCount = 0;

    const rows = gradesToShow.map((grade) => {
      const gradeRegex = new RegExp(`\\b${grade.replace(/\s+/g, "\\s*")}\\b`, "i");
      const cells: CellInfo[] = MATRIX_SUBJECTS.map((subject) => {
        const subjectRegex = new RegExp(`\\b${subject.replace(/\s+/g, "\\s*")}\\b`, "i");

        // 1. Check live catalog entries first
        const liveEntry = siteCatalog.find((entry) => {
          const hay = `${entry.title} ${entry.grade || ""} ${entry.categories.join(" ")} ${entry.tags.join(" ")}`;
          return gradeRegex.test(hay) && subjectRegex.test(hay) && matchesResourceFilter(hay);
        });

        if (liveEntry) {
          liveCount++;
          const linkedDraft = siteDrafts.find((d) => {
            const av = d.versions?.find((v) => v.id === d.activeVersionId) || d.versions?.[0];
            return (av?.publishedUrl || d.publishedUrl) === liveEntry.url;
          });
          return {
            grade,
            subject,
            status: "live",
            title: liveEntry.title,
            url: liveEntry.url,
            draft: linkedDraft,
          };
        }

        // 2. Check local/cloud drafts
        const matchingDraft = siteDrafts.find((d) => {
          const av = d.versions?.find((v) => v.id === d.activeVersionId) || d.versions?.[0];
          const hay = `${av?.title || ""} ${(av?.categories || []).join(" ")} ${(av?.tags || []).join(" ")} ${d.notesHierarchy?.grade || ""} ${d.notesHierarchy?.subject || ""}`;
          return gradeRegex.test(hay) && subjectRegex.test(hay) && matchesResourceFilter(hay);
        });

        if (matchingDraft) {
          const av = matchingDraft.versions?.find((v) => v.id === matchingDraft.activeVersionId) || matchingDraft.versions?.[0];
          const isLive = (av?.status || matchingDraft.status) === "published";
          if (isLive) liveCount++;
          else draftCount++;
          return {
            grade,
            subject,
            status: isLive ? "live" : "draft",
            title: av?.title,
            url: av?.publishedUrl || matchingDraft.publishedUrl || undefined,
            draft: matchingDraft,
          };
        }

        missingCount++;
        return {
          grade,
          subject,
          status: "missing",
        };
      });

      return { grade, cells };
    });

    const total = liveCount + draftCount + missingCount;
    const coveragePct = total > 0 ? Math.round(((liveCount + draftCount) / total) * 100) : 0;

    return { rows, liveCount, draftCount, missingCount, coveragePct };
  }, [catalog, drafts, selectedSite, selectedSiteHost, resourceFilter, matrixGradeFilter]);

  // Broken Link & Media Auditor State
  const [auditLimit, setAuditLimit] = useState<number>(20);
  const [auditReport, setAuditReport] = useState<SiteBrokenLinkAuditReport | null>(null);
  const [isAuditing, setIsAuditing] = useState(false);
  const [auditError, setAuditError] = useState("");
  const [repairingPostKey, setRepairingPostKey] = useState<string | null>(null);
  const [isRepairingAll, setIsRepairingAll] = useState(false);
  const [repairNotice, setRepairNotice] = useState("");

  const handleRunSiteAudit = async () => {
    if (!selectedSite) {
      setAuditError("Select a configured WordPress site first.");
      return;
    }
    setIsAuditing(true);
    setAuditError("");
    setRepairNotice("");
    try {
      const res = await fetch("/api/seo/wp-audit-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          wpSite: selectedSite,
          maxPosts: auditLimit,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Audit failed (HTTP ${res.status})`);
      }
      setAuditReport(data as SiteBrokenLinkAuditReport);
    } catch (err: any) {
      setAuditError(err?.message || "Failed to audit live WordPress site.");
    } finally {
      setIsAuditing(false);
    }
  };

  const handleRepairPost = async (postId: number | string, restBase: string) => {
    if (!selectedSite) return;
    const key = `${restBase}:${postId}`;
    setRepairingPostKey(key);
    setAuditError("");
    setRepairNotice("");
    try {
      const res = await fetch("/api/seo/wp-repair-post", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          wpSite: selectedSite,
          wpPostId: String(postId),
          restBase,
          catalogEntries: catalog,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `Repair failed (HTTP ${res.status})`);
      const summaryText = Array.isArray(data.changesSummary) && data.changesSummary.length > 0
        ? data.changesSummary.join("; ")
        : "Repaired post";
      setRepairNotice(`${summaryText} on ${restBase} #${postId}.`);
      setAuditReport((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          posts: prev.posts.filter((p) => !(p.wpPostId === String(postId) && p.restBase === restBase)),
          postsWithIssues: Math.max(0, prev.postsWithIssues - 1),
        };
      });
    } catch (err: any) {
      setAuditError(err?.message || "Failed to repair post.");
    } finally {
      setRepairingPostKey(null);
    }
  };

  const handleRepairAllAutoFixable = async () => {
    if (!selectedSite || !auditReport) return;
    const candidates = auditReport.posts.filter((p) =>
      p.issues.some((i) => i.kind === "placeholder_link" || i.kind === "missing_alt")
    );
    if (candidates.length === 0) return;

    setIsRepairingAll(true);
    setAuditError("");
    setRepairNotice("");
    let totalFixedPosts = 0;
    try {
      for (const post of candidates) {
        const res = await fetch("/api/seo/wp-repair-post", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            wpSite: selectedSite,
            wpPostId: post.wpPostId,
            restBase: post.restBase,
            catalogEntries: catalog,
          }),
        });
        if (res.ok) {
          totalFixedPosts++;
        }
      }
      setRepairNotice(`Auto-repaired placeholder links & missing alt tags across ${totalFixedPosts} live WordPress posts.`);
      await handleRunSiteAudit();
    } catch (err: any) {
      setAuditError(err?.message || "Batch repair encountered an error.");
    } finally {
      setIsRepairingAll(false);
    }
  };

  // Bulk Annual Refresher State
  const defaultNextYear = String(new Date().getFullYear() + 1);
  const [targetYear, setTargetYear] = useState<string>(defaultNextYear);
  const [refreshSiteScope, setRefreshSiteScope] = useState<"selected" | "all">("all");
  const [selectedRefreshIds, setSelectedRefreshIds] = useState<Record<string, boolean>>({});
  const [alsoUpdateLiveWp, setAlsoUpdateLiveWp] = useState<boolean>(true);
  const [isRefreshingBatch, setIsRefreshingBatch] = useState<boolean>(false);
  const [refreshProgress, setRefreshProgress] = useState<{ done: number; total: number; msg: string }>({
    done: 0,
    total: 0,
    msg: "",
  });
  const [refreshError, setRefreshError] = useState("");

  const refreshTargets: AnnualRefreshTarget[] = useMemo(() => {
    const cleanTarget = targetYear.trim();
    const olderYears = ["2023", "2024", "2025", "2026", "2027"].filter((y) => y !== cleanTarget);
    const yearRegex = new RegExp(`\\b(${olderYears.join("|")})\\b`, "g");

    const results: AnnualRefreshTarget[] = [];
    for (const d of drafts) {
      const av = d.versions?.find((v) => v.id === d.activeVersionId) || d.versions?.[0];
      if (!av) continue;
      const siteId = av.targetSiteId || d.targetSiteId || "";
      if (refreshSiteScope === "selected" && selectedSite && siteId !== selectedSite.id) {
        continue;
      }

      const hay = `${av.title || ""} ${av.excerpt || ""} ${av.urlSlug || ""} ${(av.content || "").slice(0, 3000)}`;
      const matches = Array.from(new Set(hay.match(yearRegex) || [])).sort();
      if (matches.length === 0) continue;

      results.push({
        draftId: d.id,
        title: av.title || "Untitled",
        detectedYears: matches,
        status: av.status || d.status,
        publishedUrl: av.publishedUrl || d.publishedUrl,
        targetSiteId: siteId,
        wpPostId: av.wpPostId || d.wpPostId || null,
      });
    }
    return results;
  }, [drafts, targetYear, refreshSiteScope, selectedSite, settings.sites]);

  const handleBulkAnnualRefresh = async () => {
    const chosen = refreshTargets.filter((t) => selectedRefreshIds[t.draftId]);
    if (chosen.length === 0) return;

    setIsRefreshingBatch(true);
    setRefreshError("");
    setRefreshProgress({ done: 0, total: chosen.length, msg: `Refreshing 0/${chosen.length}...` });

    let successCount = 0;
    try {
      for (let i = 0; i < chosen.length; i++) {
        const target = chosen[i];
        const draft = drafts.find((d) => d.id === target.draftId);
        if (!draft) continue;
        const av = draft.versions?.find((v) => v.id === draft.activeVersionId) || draft.versions?.[0];
        if (!av) continue;

        setRefreshProgress({
          done: i,
          total: chosen.length,
          msg: `Refreshing (${i + 1}/${chosen.length}): ${av.title}`,
        });

        const res = await fetch("/api/seo/annual-refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: av.title,
            content: av.content,
            excerpt: av.excerpt,
            seoTitle: av.seoTitle,
            urlSlug: av.urlSlug,
            targetYear: targetYear.trim(),
            customGeminiApiKey,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || `Failed refreshing "${av.title}"`);
        }

        const refreshedContent = data.content || av.content;
        const refreshedTitle = data.title || av.title;
        const refreshedExcerpt = data.excerpt || av.excerpt;
        const refreshedSeoTitle = data.seoTitle || av.seoTitle || null;
        const refreshedSlug = data.urlSlug || av.urlSlug || null;

        let livePostUrl = av.publishedUrl || null;
        let wpPostId = av.wpPostId || null;

        const targetSite =
          settings.sites.find((s) => s.id === (av.targetSiteId || draft.targetSiteId)) ||
          selectedSite;

        if (alsoUpdateLiveWp && targetSite && wpPostId && av.status === "published") {
          const pubRes = await fetch("/api/publish", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              wpUrl: targetSite.wpUrl,
              username: targetSite.username,
              password: targetSite.appPassword,
              title: refreshedTitle,
              seoTitle: refreshedSeoTitle || undefined,
              slug: refreshedSlug || undefined,
              content: refreshedContent,
              excerpt: refreshedExcerpt,
              faqs: av.faqs || undefined,
              focusKeyword: av.focusKeyword || av.seoKeywords?.[0] || undefined,
              seoKeywords: av.seoKeywords || undefined,
              schemaType: resolveEffectiveSchemaType(av),
              indexNowKey: targetSite.indexNowKey || undefined,
              autoIndexNow: targetSite.autoIndexNow ?? Boolean(targetSite.indexNowKey),
              sitemapUrl: targetSite.sitemapUrl || undefined,
              status: "publish",
              tags: av.tags,
              categories: av.categories,
              wpPostId,
              featuredImageUrl: av.featuredImageUrl,
              destination: draft.notesDestination || undefined,
              hierarchy: draft.notesHierarchy || undefined,
            }),
          });
          if (pubRes.ok) {
            const pubData = await pubRes.json().catch(() => ({}));
            if (pubData.postUrl) livePostUrl = pubData.postUrl;
          }
        }

        const newVersion: ArticleVersion = {
          ...av,
          id: crypto.randomUUID(),
          versionNumber: (draft.versions || []).length + 1,
          title: refreshedTitle,
          seoTitle: refreshedSeoTitle,
          urlSlug: refreshedSlug,
          excerpt: refreshedExcerpt,
          content: refreshedContent,
          wordCount: countWordsFromHtml(refreshedContent),
          publishedUrl: livePostUrl,
          wpPostId,
          createdAt: Date.now(),
        };

        const updatedVersions = [...(draft.versions || []), newVersion];
        if (updatedVersions.length > 5) {
          updatedVersions.splice(0, updatedVersions.length - 5);
        }

        const updatedDraft: ArticleDraft = {
          ...draft,
          publishedUrl: livePostUrl || draft.publishedUrl,
          versions: updatedVersions,
          activeVersionId: newVersion.id,
        };

        await onSaveDraft(updatedDraft);
        successCount++;
      }

      setSelectedRefreshIds({});
      setRefreshProgress({
        done: chosen.length,
        total: chosen.length,
        msg: `Successfully refreshed ${successCount} post(s) for ${targetYear}.`,
      });
    } catch (err: any) {
      setRefreshError(err?.message || "Annual refresh batch interrupted.");
    } finally {
      setIsRefreshingBatch(false);
    }
  };

  return (
    <div className="p-6 md:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="bg-card rounded-2xl shadow-sm border border-border p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-foreground flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-500" /> SEO &amp; Site Health Hub
          </h2>
          <p className="text-xs text-muted-foreground mt-1">
            Audit curriculum gaps across grades, scan &amp; repair broken links/images on WordPress, and bulk-refresh seasonal posts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {settings.sites.length > 0 && (
            <select
              value={selectedSite?.id || ""}
              onChange={(e) => {
                setSelectedSiteId(e.target.value);
                setAuditReport(null);
                setAuditError("");
                setRepairNotice("");
              }}
              className="px-3.5 py-2 bg-background border border-border rounded-xl text-xs font-semibold text-foreground outline-none"
            >
              {settings.sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {formatWpSiteOptionLabel(site, settings.sites)}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Sub-tab Switcher */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setSubTab("matrix")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            subTab === "matrix"
              ? "bg-primary text-white shadow-sm"
              : "bg-card border border-border text-muted-foreground hover:text-foreground"
          }`}
        >
          <Grid3X3 className="w-4 h-4" />
          Curriculum Coverage Matrix
        </button>
        <button
          type="button"
          onClick={() => setSubTab("audit")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            subTab === "audit"
              ? "bg-primary text-white shadow-sm"
              : "bg-card border border-border text-muted-foreground hover:text-foreground"
          }`}
        >
          <Link2Off className="w-4 h-4" />
          Broken Link &amp; Media Auditor
        </button>
        <button
          type="button"
          onClick={() => setSubTab("refresh")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            subTab === "refresh"
              ? "bg-primary text-white shadow-sm"
              : "bg-card border border-border text-muted-foreground hover:text-foreground"
          }`}
        >
          <CalendarClock className="w-4 h-4" />
          Bulk Annual Refresher ({refreshTargets.length})
        </button>
      </div>

      {/* Sub-tab 1: Curriculum Coverage Matrix */}
      {subTab === "matrix" && (
        <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <select
                value={resourceFilter}
                onChange={(e) => setResourceFilter(e.target.value as ResourceFilterType)}
                className="px-3 py-1.5 bg-background border border-border rounded-xl text-xs font-semibold text-foreground"
              >
                <option value="all">All Resource Types</option>
                <option value="notes">Study Notes</option>
                <option value="schemes">Schemes of Work</option>
                <option value="lesson plans">Lesson Plans</option>
                <option value="assessments">Assessments / Exams</option>
              </select>

              <select
                value={matrixGradeFilter}
                onChange={(e) => setMatrixGradeFilter(e.target.value)}
                className="px-3 py-1.5 bg-background border border-border rounded-xl text-xs font-semibold text-foreground"
              >
                <option value="all">All Grades / Forms</option>
                {MATRIX_GRADES.map((g) => (
                  <option key={g} value={g}>{g}</option>
                ))}
              </select>

              <button
                type="button"
                onClick={handleSyncWpCatalog}
                disabled={isSyncingCatalog || !selectedSite}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-info/10 hover:bg-info/20 text-info rounded-xl text-xs font-bold disabled:opacity-50"
              >
                {isSyncingCatalog ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                Sync Live WP Catalog
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold">
                Live: {matrixEvaluation.liveCount}
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 font-bold">
                Draft: {matrixEvaluation.draftCount}
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-muted text-muted-foreground font-bold">
                Missing: {matrixEvaluation.missingCount}
              </span>
              <span className="font-bold text-foreground">
                {matrixEvaluation.coveragePct}% Covered
              </span>
            </div>
          </div>

          <div className="overflow-x-auto border border-border rounded-xl">
            <table className="w-full text-[11px] border-collapse">
              <thead>
                <tr className="bg-muted/60 text-muted-foreground">
                  <th className="sticky left-0 z-10 bg-muted px-3 py-2.5 text-left font-bold border-b border-r border-border min-w-[100px]">
                    Grade / Subject
                  </th>
                  {MATRIX_SUBJECTS.map((subj) => (
                    <th key={subj} className="px-2.5 py-2.5 text-center font-bold border-b border-border min-w-[110px]">
                      {subj}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border bg-card">
                {matrixEvaluation.rows.map((row) => (
                  <tr key={row.grade} className="hover:bg-muted/20">
                    <td className="sticky left-0 z-10 bg-card px-3 py-2 font-bold text-foreground border-r border-border">
                      {row.grade}
                    </td>
                    {row.cells.map((cell) => {
                      if (cell.status === "live") {
                        return (
                          <td key={cell.subject} className="p-1.5 text-center">
                            {cell.draft ? (
                              <button
                                type="button"
                                onClick={() => onOpenDraft(cell.draft!)}
                                title={cell.title || "Open in Editor"}
                                className="w-full px-2 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 font-bold transition-colors"
                              >
                                Live
                              </button>
                            ) : (
                              <a
                                href={cell.url}
                                target="_blank"
                                rel="noreferrer"
                                title={cell.title || cell.url}
                                className="block w-full px-2 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 font-bold transition-colors"
                              >
                                Live
                              </a>
                            )}
                          </td>
                        );
                      }
                      if (cell.status === "draft") {
                        return (
                          <td key={cell.subject} className="p-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => cell.draft && onOpenDraft(cell.draft)}
                              title={cell.title || "Open Draft"}
                              className="w-full px-2 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 font-bold transition-colors"
                            >
                              Draft
                            </button>
                          </td>
                        );
                      }
                      const resourceSuffix =
                        resourceFilter === "all"
                          ? "Notes and Schemes of Work"
                          : resourceFilter === "notes"
                          ? "Complete Study Notes"
                          : resourceFilter === "schemes"
                          ? "Schemes of Work"
                          : resourceFilter === "lesson plans"
                          ? "Lesson Plans"
                          : "Exams and Assessments";
                      return (
                        <td key={cell.subject} className="p-1.5 text-center">
                          <button
                            type="button"
                            onClick={() =>
                              onSendToBulk({
                                topics: [`${cell.grade} ${cell.subject} ${resourceSuffix}`],
                                siteName: selectedSite?.name,
                                targetSiteId: selectedSite?.id,
                              })
                            }
                            title={`Generate ${cell.grade} ${cell.subject} ${resourceSuffix}`}
                            className="w-full px-2 py-1.5 rounded-lg bg-muted/40 hover:bg-primary/15 text-muted-foreground hover:text-primary font-medium transition-colors inline-flex items-center justify-center gap-1"
                          >
                            <Plus className="w-3 h-3" /> Missing
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Sub-tab 2: Broken Link & Media Auditor */}
      {subTab === "audit" && (
        <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-foreground">Live WordPress Link &amp; Image Health Audit</h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                Crawls live posts, BetterDocs notes, and pages on {selectedSite?.name || "selected site"} to catch 404 links, broken images, `#` placeholders, and missing alt attributes.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={auditLimit}
                onChange={(e) => setAuditLimit(Number(e.target.value))}
                disabled={isAuditing}
                className="px-3 py-1.5 bg-background border border-border rounded-xl text-xs font-semibold text-foreground"
              >
                <option value={15}>Latest 15 Posts</option>
                <option value={25}>Latest 25 Posts</option>
                <option value={40}>Latest 40 Posts</option>
              </select>
              <button
                type="button"
                onClick={handleRunSiteAudit}
                disabled={isAuditing || !selectedSite}
                className="inline-flex items-center gap-2 px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-bold disabled:opacity-50"
              >
                {isAuditing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2Off className="w-3.5 h-3.5" />}
                {isAuditing ? "Auditing Site..." : "Audit Live WP Site"}
              </button>
            </div>
          </div>

          {auditError && (
            <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/20 flex items-start gap-2 text-xs text-destructive font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{auditError}</span>
            </div>
          )}

          {repairNotice && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300 font-semibold">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{repairNotice}</span>
            </div>
          )}

          {auditReport && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="p-3 rounded-xl bg-background border border-border">
                  <div className="text-[10px] font-bold uppercase text-muted-foreground">Scanned Posts</div>
                  <div className="text-lg font-bold tabular-nums">{auditReport.scannedPosts}</div>
                </div>
                <div className="p-3 rounded-xl bg-background border border-border">
                  <div className="text-[10px] font-bold uppercase text-muted-foreground">Posts With Issues</div>
                  <div className="text-lg font-bold tabular-nums text-amber-600">{auditReport.postsWithIssues}</div>
                </div>
                <div className="p-3 rounded-xl bg-background border border-border">
                  <div className="text-[10px] font-bold uppercase text-muted-foreground">Broken Links / Media</div>
                  <div className="text-lg font-bold tabular-nums text-destructive">
                    {auditReport.posts.reduce(
                      (acc, p) => acc + p.issues.filter((i) => i.kind === "broken_link" || i.kind === "broken_media").length,
                      0
                    )}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-background border border-border">
                  <div className="text-[10px] font-bold uppercase text-muted-foreground">Total Issues</div>
                  <div className="text-lg font-bold tabular-nums text-info">{auditReport.totalIssues}</div>
                </div>
              </div>

              {auditReport.posts.length === 0 ? (
                <div className="p-6 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-center text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                  No broken links, placeholder `#` links, broken media, or missing alt tags found across {auditReport.scannedPosts} audited posts!
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleRepairAllAutoFixable}
                      disabled={isRepairingAll}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold disabled:opacity-50"
                    >
                      {isRepairingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wrench className="w-3.5 h-3.5" />}
                      Auto-Repair All Placeholder Links &amp; Missing Alts
                    </button>
                  </div>

                  {auditReport.posts.map((post) => {
                    const key = `${post.restBase}:${post.wpPostId}`;
                    const hasAutoFixable = post.issues.some(
                      (i) => i.kind === "placeholder_link" || i.kind === "missing_alt"
                    );
                    return (
                      <div key={key} className="p-4 rounded-xl bg-background border border-border space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-foreground flex items-center gap-2">
                              <span className="uppercase text-[10px] px-1.5 py-0.5 bg-muted rounded">{post.restBase}</span>
                              <span className="truncate">{post.title}</span>
                            </div>
                            <a href={post.url} target="_blank" rel="noreferrer" className="text-[11px] font-mono text-info hover:underline inline-flex items-center gap-1 mt-0.5">
                              {post.url} <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                          {hasAutoFixable && (
                            <button
                              type="button"
                              onClick={() => handleRepairPost(post.wpPostId, post.restBase)}
                              disabled={repairingPostKey === key}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 rounded-lg text-xs font-bold disabled:opacity-50"
                            >
                              {repairingPostKey === key ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wrench className="w-3 h-3" />}
                              Auto-Repair Post
                            </button>
                          )}
                        </div>
                        <ul className="space-y-1 text-[11px]">
                          {post.issues.map((issue, idx) => (
                            <li key={idx} className="flex flex-wrap items-center gap-2 text-muted-foreground">
                              <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                                issue.kind === "broken_link" || issue.kind === "broken_media"
                                  ? "bg-destructive/15 text-destructive"
                                  : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                              }`}>
                                {issue.kind.replace("_", " ")} {issue.statusCode ? `(${issue.statusCode})` : ""}
                              </span>
                              <span className="text-foreground">{issue.detail}</span>
                              {issue.url && (
                                <span className="font-mono text-[10px] truncate max-w-md">{issue.url}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 3: Bulk Annual Refresher */}
      {subTab === "refresh" && (
        <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-bold text-foreground">Bulk Annual Year Refresher (2026 → {targetYear})</h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                Finds drafts &amp; published guides referencing outdated years so you can refresh titles, slugs, intros, and dates with AI + optionally republish live.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <label className="text-xs font-semibold text-muted-foreground">Target Year:</label>
                <select
                  value={targetYear}
                  onChange={(e) => setTargetYear(e.target.value)}
                  disabled={isRefreshingBatch}
                  className="px-3 py-1.5 bg-background border border-border rounded-xl text-xs font-bold text-foreground"
                >
                  <option value="2026">2026</option>
                  <option value="2027">2027</option>
                  <option value="2028">2028</option>
                </select>
              </div>

              <select
                value={refreshSiteScope}
                onChange={(e) => setRefreshSiteScope(e.target.value as "selected" | "all")}
                disabled={isRefreshingBatch}
                className="px-3 py-1.5 bg-background border border-border rounded-xl text-xs font-semibold text-foreground"
              >
                <option value="all">All Sites ({drafts.length} drafts)</option>
                <option value="selected">Site: {selectedSite?.name || "Selected"}</option>
              </select>

              <label className="inline-flex items-center gap-2 text-xs font-semibold text-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={alsoUpdateLiveWp}
                  onChange={(e) => setAlsoUpdateLiveWp(e.target.checked)}
                  disabled={isRefreshingBatch}
                  className="rounded border-border text-primary focus:ring-primary"
                />
                Also push update to live WP
              </label>
            </div>
          </div>

          {refreshError && (
            <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/20 flex items-start gap-2 text-xs text-destructive font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{refreshError}</span>
            </div>
          )}

          {refreshProgress.msg && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300 font-semibold">
              {isRefreshingBatch ? <Loader2 className="w-4 h-4 animate-spin shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
              <span>{refreshProgress.msg}</span>
            </div>
          )}

          {refreshTargets.length === 0 ? (
            <div className="p-6 rounded-xl bg-background border border-dashed border-border text-center text-xs text-muted-foreground">
              No drafts or published posts found containing older year references for this filter.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const next: Record<string, boolean> = {};
                      refreshTargets.slice(0, 15).forEach((t) => {
                        next[t.draftId] = true;
                      });
                      setSelectedRefreshIds(next);
                    }}
                    className="px-3 py-1 bg-muted hover:bg-muted/80 text-foreground rounded-lg text-xs font-semibold"
                  >
                    Select Top {Math.min(15, refreshTargets.length)}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedRefreshIds({})}
                    className="px-3 py-1 bg-muted hover:bg-muted/80 text-muted-foreground rounded-lg text-xs font-semibold"
                  >
                    Clear Selection
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleBulkAnnualRefresh}
                  disabled={isRefreshingBatch || Object.values(selectedRefreshIds).filter(Boolean).length === 0}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-bold disabled:opacity-50"
                >
                  {isRefreshingBatch ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  Refresh {Object.values(selectedRefreshIds).filter(Boolean).length} Selected to {targetYear}
                </button>
              </div>

              <div className="divide-y divide-border border border-border rounded-xl overflow-hidden bg-background max-h-[420px] overflow-y-auto">
                {refreshTargets.map((target) => (
                  <label
                    key={target.draftId}
                    className="flex items-center justify-between gap-3 p-3 text-xs cursor-pointer hover:bg-muted/30"
                  >
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <input
                        type="checkbox"
                        checked={Boolean(selectedRefreshIds[target.draftId])}
                        onChange={(e) =>
                          setSelectedRefreshIds((prev) => ({ ...prev, [target.draftId]: e.target.checked }))
                        }
                        disabled={isRefreshingBatch}
                        className="mt-0.5 rounded border-border text-primary focus:ring-primary"
                      />
                      <div className="min-w-0">
                        <div className="font-semibold text-foreground truncate">{target.title}</div>
                        <div className="text-[11px] text-muted-foreground flex flex-wrap items-center gap-2 mt-0.5">
                          <span className="uppercase font-bold">{target.status}</span>
                          {target.targetSiteId && (
                            <span>· {settings.sites.find((s) => s.id === target.targetSiteId)?.name || "Site"}</span>
                          )}
                          <span className="text-amber-600 dark:text-amber-400 font-semibold">
                            · Found years: {target.detectedYears.join(", ")}
                          </span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        const d = drafts.find((item) => item.id === target.draftId);
                        if (d) onOpenDraft(d);
                      }}
                      className="px-2.5 py-1 bg-card border border-border rounded-lg text-[11px] font-semibold hover:bg-muted shrink-0"
                    >
                      Open
                    </button>
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
