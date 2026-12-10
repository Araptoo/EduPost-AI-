import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Edit3,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  Merge,
  Play,
  RefreshCw,
  Send,
  Square,
  Trash2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { auth } from "../lib/firebase";
import {
  ApiOptimizationSettings,
  ArticleDraft,
  NotesCurriculumHierarchy,
  NotesExtractionSession,
  NotesGenerationJob,
  NotesGenerationUnitResult,
  NotesPublishDestinationConfig,
  NotesPublishDestinationType,
  NotesSplitMode,
  Persona,
  PublisherProfile,
  WPSettings,
} from "../types";
import { buildUnifiedSiteOptions, formatWpSiteOptionLabel } from "../lib/editorialConfig";
import {
  DEFAULT_NOTES_DESTINATION,
  GRADE_OPTIONS,
  RESOURCE_TYPE_OPTIONS,
  SCHOOL_LEVEL_OPTIONS,
  buildDefaultHierarchy,
  formatDestinationUnitUrl,
  inferSchoolLevelFromGrade,
  normalizeDestinationConfig,
} from "../lib/curriculumHierarchy";
import {
  DEFAULT_PUBLISHER_ID,
  getSelectedPublisherId,
  loadPublishers,
  resolvePublisherById,
  saveSelectedPublisherId,
} from "../lib/publishers";
import {
  cancelNotesJobApi,
  createNotesJobApi,
  deleteNotesJobApi,
  extractNotesDocumentApi,
  fetchNotesJobsApi,
  listNotesSessionsApi,
  publishNotesSeriesToWpApi,
  syncNotesJobsToDrafts,
  updateNotesSessionApi,
} from "../lib/notesSync";
import { useSecurityPin } from "../context/SecurityPinContext";
import { logActivity } from "../lib/activity";

function describeDestinationLabel(dest?: NotesPublishDestinationConfig | null): string {
  const norm = normalizeDestinationConfig(dest);
  if (norm.type === "docs") {
    return `BetterDocs (/${norm.docsBaseSlug || "study-notes"}/)`;
  }
  if (norm.type === "pages") {
    return norm.parentPageSlug
      ? `WordPress Pages (/${norm.parentPageSlug}/)`
      : norm.parentPageId
      ? `WordPress Pages (Parent #${norm.parentPageId})`
      : "WordPress Pages (Series Parent)";
  }
  if (norm.type === "custom") {
    return `Custom CPT (/${norm.customPostType || "posts"}/)`;
  }
  return "Standard Posts";
}

interface NotesToPostsProps {
  isSuperAdmin: boolean;
  optimization?: ApiOptimizationSettings;
  personas: Persona[];
  drafts: ArticleDraft[];
  setDrafts: React.Dispatch<React.SetStateAction<ArticleDraft[]>>;
  settings?: WPSettings;
  onOpenDraft?: (draft: ArticleDraft) => void;
}

function sanitizePreviewHtml(html: string): string {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
}

function formatNumber(n: number | undefined): string {
  return Number(n || 0).toLocaleString();
}

function extractWpDomain(wpUrl?: string | null): string {
  if (!wpUrl) return "";
  try {
    const normalized = /^https?:\/\//i.test(wpUrl) ? wpUrl.trim() : `https://${wpUrl.trim()}`;
    return new URL(normalized).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return String(wpUrl).replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  }
}

function formatWpSiteLabel(
  site: { id?: string; name?: string; wpUrl?: string; username?: string },
  allSites: { id?: string; name?: string; wpUrl?: string; username?: string }[] = []
): string {
  return formatWpSiteOptionLabel(
    {
      id: site.id || site.wpUrl || site.name || "site",
      name: site.name || "",
      wpUrl: site.wpUrl || "",
      username: site.username || "",
    },
    allSites.map((s) => ({
      id: s.id || s.wpUrl || s.name || "site",
      name: s.name || "",
      wpUrl: s.wpUrl || "",
      username: s.username || "",
    }))
  );
}

export default function NotesToPosts({
  isSuperAdmin,
  optimization,
  personas,
  drafts,
  setDrafts,
  settings,
  onOpenDraft,
}: NotesToPostsProps) {
  const { requirePinConfirmation } = useSecurityPin();
  const userId = auth.currentUser?.uid || "";

  const [activeSubTab, setActiveSubTab] = useState<"extract" | "jobs">("extract");
  const [sessions, setSessions] = useState<NotesExtractionSession[]>([]);
  const [activeSession, setActiveSession] = useState<NotesExtractionSession | null>(null);
  const [jobs, setJobs] = useState<NotesGenerationJob[]>([]);
  const [loadingInitial, setLoadingInitial] = useState(true);

  // Upload & Extraction controls
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [levelOverride, setLevelOverride] = useState("");
  const [subjectOverride, setSubjectOverride] = useState("");
  const [resourceTypeOverride, setResourceTypeOverride] = useState("");
  const [schoolLevelOverride, setSchoolLevelOverride] = useState("");
  const [splitMode, setSplitMode] = useState<NotesSplitMode>("sub_strands");
  const [autoMergeShortOnExtract, setAutoMergeShortOnExtract] = useState<boolean>(false);
  const [autoMergeMinWords, setAutoMergeMinWords] = useState<number>(280);
  const [isExtracting, setIsExtracting] = useState(false);
  const [isUpdatingOutline, setIsUpdatingOutline] = useState(false);
  const [expandedUnitMediaId, setExpandedUnitMediaId] = useState<string | null>(null);

  // Generation & Destination Options (default: BetterDocs `docs` under `/study-notes/`)
  const [siteName, setSiteName] = useState<string>("Teacher.co.ke");
  const [targetSiteId, setTargetSiteId] = useState<string>(() => settings?.sites?.[0]?.id || "");
  const [urlBasePrefix, setUrlBasePrefix] = useState<string>("");
  const [destinationConfig, setDestinationConfig] = useState<NotesPublishDestinationConfig>(() => ({
    ...DEFAULT_NOTES_DESTINATION,
  }));
  const [publishMode, setPublishMode] = useState<"draft" | "publish">("draft");
  const [modelMode, setModelMode] = useState<"balanced" | "quality" | "cost">("balanced");
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>(settings?.defaultPersonaId || "");
  const [publishers] = useState<PublisherProfile[]>(() => loadPublishers(settings?.publishers));
  const [selectedPublisherId, setSelectedPublisherId] = useState<string>(() =>
    getSelectedPublisherId(settings?.defaultPublisherId || DEFAULT_PUBLISHER_ID)
  );
  const [isStartingJob, setIsStartingJob] = useState(false);

  // Session inline Hierarchy editing draft (synced to server on blur / select change)
  const [sessionGradeInput, setSessionGradeInput] = useState("");
  const [sessionSubjectInput, setSessionSubjectInput] = useState("");

  // Job / Publish / Preview state
  const [syncingJobs, setSyncingJobs] = useState(false);
  const [publishingJobId, setPublishingJobId] = useState<string | null>(null);
  const [publishingUnitKey, setPublishingUnitKey] = useState<string | null>(null);
  const [publishActionStatus, setPublishActionStatus] = useState<"draft" | "publish">("draft");
  const [jobsSiteId, setJobsSiteId] = useState<string>(() => settings?.sites?.[0]?.id || "");
  const [jobsSiteOverridden, setJobsSiteOverridden] = useState(false);
  const [jobDestOverrideId, setJobDestOverrideId] = useState<string | null>(null);
  const [jobDestDraft, setJobDestDraft] = useState<NotesPublishDestinationConfig>(() => ({
    ...DEFAULT_NOTES_DESTINATION,
  }));
  const [previewUnit, setPreviewUnit] = useState<{
    job: NotesGenerationJob;
    unit: NotesGenerationUnitResult;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [noticeMsg, setNoticeMsg] = useState("");

  useEffect(() => {
    if (!targetSiteId && settings?.sites?.length) {
      setTargetSiteId(settings.sites[0].id);
    }
    if (!jobsSiteId && settings?.sites?.length) {
      setJobsSiteId(settings.sites[0].id);
    }
  }, [settings?.sites, targetSiteId, jobsSiteId]);

  const activeSessionRef = useRef<NotesExtractionSession | null>(null);
  useEffect(() => {
    activeSessionRef.current = activeSession;
    if (activeSession) {
      setSessionGradeInput(activeSession.hierarchy?.grade || activeSession.level || "");
      setSessionSubjectInput(activeSession.hierarchy?.subject || activeSession.subject || "");
    }
  }, [activeSession]);

  const loadWorkspaceData = useCallback(async () => {
    if (!userId) {
      setLoadingInitial(false);
      return;
    }
    try {
      const [sessList, jobList] = await Promise.all([
        listNotesSessionsApi(userId, isSuperAdmin),
        fetchNotesJobsApi(userId, isSuperAdmin),
      ]);
      setSessions(sessList);
      if (!activeSessionRef.current && sessList.length > 0) {
        setActiveSession(sessList[0]);
      }
      setJobs(jobList);
    } catch (err: any) {
      console.warn("Failed loading Notes-to-Posts workspace:", err);
    } finally {
      setLoadingInitial(false);
    }
  }, [userId, isSuperAdmin]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  const hasActiveJobs = useMemo(
    () => jobs.some((j) => j.status === "pending" || j.status === "processing"),
    [jobs]
  );

  // Poll active jobs automatically
  useEffect(() => {
    if (!userId || !hasActiveJobs) return;
    const timer = setInterval(async () => {
      try {
        const res = await syncNotesJobsToDrafts({
          userId,
          isSuperAdmin,
          currentDrafts: drafts,
          onMergeDrafts: (changed) => {
            if (changed.length === 0) return;
            setDrafts((prev) => {
              const map = new Map<string, ArticleDraft>(
                prev.filter((d): d is ArticleDraft => Boolean(d?.id)).map((d) => [d.id, d])
              );
              for (const d of changed) {
                if (d?.id) map.set(d.id, d);
              }
              return Array.from(map.values());
            });
          },
        });
        setJobs(res.jobs);
      } catch {
        // ignore poll glitch
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [userId, isSuperAdmin, hasActiveJobs, drafts, setDrafts]);

  const handleFileSelect = (file: File | null) => {
    if (!file) return;
    setSelectedFile(file);
    setErrorMsg("");
    setNoticeMsg("");
  };

  const handleExtractDocument = async () => {
    if (!userId || !selectedFile || isExtracting) return;
    setIsExtracting(true);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const session = await extractNotesDocumentApi({
        userId,
        file: selectedFile,
        levelOverride,
        subjectOverride,
        resourceTypeOverride,
        schoolLevelOverride,
        splitMode,
        autoMergeShortUnits: autoMergeShortOnExtract,
        autoMergeMinWords,
      });
      if (session?.id) {
        setActiveSession(session);
        setSessions((prev) => [session, ...prev.filter((s) => s && s.id !== session.id)]);
      }
      setNoticeMsg(
        `Extracted ${session.units.length} curriculum units and ${session.media.length} clean diagrams (${session.strippedWatermarksCount} watermarks & ${session.filteredWatermarkImagesCount} repeated logos stripped).`
      );
      await logActivity(
        "notes_extract",
        `Extracted "${session.fileName}" (${session.units.length} units, ${session.media.length} diagrams)`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Document extraction failed.");
    } finally {
      setIsExtracting(false);
    }
  };

  const handleUpdateUnits = async (
    patchPayload: Parameters<typeof updateNotesSessionApi>[0]
  ) => {
    if (!activeSession || isUpdatingOutline) return;
    setIsUpdatingOutline(true);
    setErrorMsg("");
    try {
      const updated = await updateNotesSessionApi(patchPayload);
      if (updated?.id) {
        setActiveSession(updated);
        setSessions((prev) => prev.map((s) => (s && s.id === updated.id ? updated : s)));
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to update outline.");
    } finally {
      setIsUpdatingOutline(false);
    }
  };

  const handleToggleAllUnits = async (selected: boolean) => {
    if (!activeSession) return;
    await handleUpdateUnits({
      sessionId: activeSession.id,
      userId,
      isSuperAdmin,
      units: activeSession.units.map((u) => ({ id: u.id, selected })),
    });
  };

  const handleSkipFrontMatter = async () => {
    if (!activeSession) return;
    await handleUpdateUnits({
      sessionId: activeSession.id,
      userId,
      isSuperAdmin,
      units: activeSession.units.map((u) => ({
        id: u.id,
        selected: !u.isFrontMatter && u.sourceWordCount >= 180,
      })),
    });
  };

  const handleAutoMergeShortUnits = async () => {
    if (!activeSession || isUpdatingOutline) return;
    const beforeCount = activeSession.units.length;
    setIsUpdatingOutline(true);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const updated = await updateNotesSessionApi({
        sessionId: activeSession.id,
        userId,
        isSuperAdmin,
        autoMergeMinWords,
      });
      if (updated?.id) {
        setActiveSession(updated);
        setSessions((prev) => prev.map((s) => (s && s.id === updated.id ? updated : s)));
      }
      const merged = Math.max(0, beforeCount - updated.units.length);
      setNoticeMsg(
        merged > 0
          ? `Auto-merged ${merged} ultra-short section(s) (< ${autoMergeMinWords} source words) into adjacent lessons so each post has genuine depth.`
          : `All lesson units already meet the ${autoMergeMinWords}-word threshold.`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to auto-merge short sections.");
    } finally {
      setIsUpdatingOutline(false);
    }
  };

  const activeHierarchy: NotesCurriculumHierarchy = useMemo(() => {
    if (!activeSession) {
      return buildDefaultHierarchy({
        level: levelOverride || "Grade 11",
        subject: subjectOverride || "Curriculum Notes",
        resourceType: resourceTypeOverride || "Study Notes",
        schoolLevel: schoolLevelOverride || undefined,
      });
    }
    return (
      activeSession.hierarchy ||
      buildDefaultHierarchy({
        level: activeSession.level,
        subject: activeSession.subject,
        fileName: activeSession.fileName,
        fileType: activeSession.fileType,
      })
    );
  }, [activeSession, levelOverride, subjectOverride, resourceTypeOverride, schoolLevelOverride]);

  const handleStartGenerationJob = async () => {
    if (!userId || !activeSession || isStartingJob) return;
    const selectedCount = activeSession.units.filter((u) => u.selected).length;
    if (selectedCount === 0) {
      setErrorMsg("Select at least one sub-strand/lesson unit before starting generation.");
      return;
    }
    if (destinationConfig.type === "custom" && !destinationConfig.customPostType?.trim()) {
      setErrorMsg("Enter a WordPress Custom Post Type REST base slug (e.g. lesson_notes) before starting.");
      return;
    }

    setIsStartingJob(true);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      saveSelectedPublisherId(selectedPublisherId);
      const publisher = resolvePublisherById(selectedPublisherId, publishers);
      const persona = personas.find((p) => p.id === selectedPersonaId);
      const normalizedDest = normalizeDestinationConfig(destinationConfig);

      const job = await createNotesJobApi({
        userId,
        sessionId: activeSession.id,
        siteName,
        targetSiteId,
        urlBasePrefix,
        destination: normalizedDest,
        hierarchy: activeHierarchy,
        publishMode,
        publisherId: publisher.id,
        publisherProfile: publisher,
        personaId: persona?.id,
        personaInstructions: persona?.instructions,
        modelMode,
        optimization,
      });

      if (job?.id) {
        setJobs((prev) => [job, ...prev.filter((j) => j && j.id !== job.id)]);
      }
      if (targetSiteId) {
        setJobsSiteId(targetSiteId);
        setJobsSiteOverridden(false);
      }
      setActiveSubTab("jobs");
      setNoticeMsg(
        `Started background curriculum batch for ${selectedCount} lessons targeting ${describeDestinationLabel(normalizedDest)}.`
      );
      await logActivity(
        "notes_job_start",
        `Started Notes-to-Posts batch for "${activeSession.fileName}" (${selectedCount} lessons → ${normalizedDest.type})`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to start Notes-to-Posts generation job.");
    } finally {
      setIsStartingJob(false);
    }
  };

  const handleManualSync = async () => {
    if (!userId || syncingJobs) return;
    setSyncingJobs(true);
    setErrorMsg("");
    try {
      const res = await syncNotesJobsToDrafts({
        userId,
        isSuperAdmin,
        currentDrafts: drafts,
        onMergeDrafts: (changed) => {
          if (changed.length === 0) return;
          setDrafts((prev) => {
            const map = new Map<string, ArticleDraft>(
              prev.filter((d): d is ArticleDraft => Boolean(d?.id)).map((d) => [d.id, d])
            );
            for (const d of changed) {
              if (d?.id) map.set(d.id, d);
            }
            return Array.from(map.values());
          });
        },
      });
      setJobs(res.jobs);
      setNoticeMsg(
        res.newlySyncedCount > 0
          ? `Synced ${res.newlySyncedCount} generated curriculum lesson(s) into Drafts.`
          : "All completed curriculum lessons are already synced to Drafts."
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to sync generated posts.");
    } finally {
      setSyncingJobs(false);
    }
  };

  const resolveJobWpSite = (job: NotesGenerationJob) => {
    const preferredId = jobsSiteOverridden
      ? jobsSiteId || job.targetSiteId || targetSiteId
      : job.targetSiteId || jobsSiteId || targetSiteId;
    return (
      settings?.sites?.find((s) => s.id === preferredId) ||
      settings?.sites?.find((s) => s.id === (job.targetSiteId || targetSiteId)) ||
      settings?.sites?.[0]
    );
  };

  const handlePublishSeriesToWp = async (
    job: NotesGenerationJob,
    statusChoice: "draft" | "publish",
    unitIds?: string[]
  ) => {
    const wpSite = resolveJobWpSite(job);
    if (!wpSite) {
      setErrorMsg("Configure a WordPress site in Settings before publishing curriculum notes.");
      return;
    }
    const isSingle = Boolean(unitIds && unitIds.length === 1);
    const activeOverrideDest =
      jobDestOverrideId === job.id ? normalizeDestinationConfig(jobDestDraft) : undefined;
    if (activeOverrideDest?.type === "custom" && !activeOverrideDest.customPostType?.trim()) {
      setErrorMsg("Enter a Custom Post Type REST base slug before publishing.");
      return;
    }

    if (isSingle) {
      setPublishingUnitKey(`${job.id}:${unitIds![0]}:${statusChoice}`);
    } else {
      setPublishingJobId(job.id);
      setPublishActionStatus(statusChoice);
    }
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const res = await publishNotesSeriesToWpApi({
        jobId: job.id,
        userId,
        wpSite,
        publishStatus: statusChoice,
        unitIds,
        destinationOverride: activeOverrideDest,
        isSuperAdmin,
      });
      if (res?.job?.id) {
        setJobs((prev) => prev.map((j) => (j && j.id === res.job.id ? res.job : j)));
      }

      // Sync updated wpPostId + live permalinks into Drafts
      const syncRes = await syncNotesJobsToDrafts({
        userId,
        isSuperAdmin,
        currentDrafts: drafts,
        onMergeDrafts: (changed) => {
          if (changed.length === 0) return;
          setDrafts((prev) => {
            const map = new Map<string, ArticleDraft>(
              prev.filter((d): d is ArticleDraft => Boolean(d?.id)).map((d) => [d.id, d])
            );
            for (const d of changed) {
              if (d?.id) map.set(d.id, d);
            }
            return Array.from(map.values());
          });
        },
      });
      if (Array.isArray(syncRes?.jobs)) {
        setJobs(syncRes.jobs.filter((j): j is NotesGenerationJob => Boolean(j?.id)));
      }

      const destLabel = describeDestinationLabel(res?.job?.destination || activeOverrideDest || job.destination);
      const wpDomain = extractWpDomain(wpSite.wpUrl) || wpSite.name;
      setNoticeMsg(
        isSingle
          ? `Single unit synced to ${wpDomain} (${destLabel}) as ${
              statusChoice === "publish" ? "live post" : "WP draft"
            }.${res.failedCount > 0 ? ` (${res.errors[0] || ""})` : ""}`
          : `WordPress series sync complete: ${res.publishedCount} post(s) ${
              statusChoice === "publish" ? "published live" : "saved as WP drafts"
            } on ${wpDomain} (${destLabel}) with SEO diagrams & interlinks resolved.${
              res.failedCount > 0 ? ` (${res.failedCount} failed: ${res.errors[0] || ""})` : ""
            }`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to publish curriculum notes to WordPress.");
      // Recover latest job progress in case some posts published before a gateway timeout
      try {
        const refreshed = await fetchNotesJobsApi(userId, isSuperAdmin);
        if (refreshed.length > 0) setJobs(refreshed);
      } catch {
        // ignore refresh fallback error
      }
    } finally {
      setPublishingJobId(null);
      setPublishingUnitKey(null);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    const updated = await cancelNotesJobApi(jobId, userId, isSuperAdmin);
    if (updated?.id) {
      setJobs((prev) => prev.map((j) => (j && j.id === updated.id ? updated : j)));
    }
  };

  const handleDeleteJob = async (job: NotesGenerationJob) => {
    const confirmed = await requirePinConfirmation({
      category: "delete",
      actionLabel: `Delete batch record "${job.fileName}" (${job.results.length} units)`,
    });
    if (!confirmed) return;

    const ok = await deleteNotesJobApi(job.id, userId, isSuperAdmin);
    if (ok) {
      setJobs((prev) => prev.filter((j) => j && j.id !== job.id));
      setNoticeMsg("Curriculum batch record deleted.");
    }
  };

  const handleOpenUnitInEditor = async (unitRes: NotesGenerationUnitResult) => {
    if (!onOpenDraft) return;
    let target = drafts.find(
      (d) =>
        d.id === unitRes.syncedDraftId ||
        (d.generationSource === "notes_pipeline" && d.notesUnitSlug === unitRes.slug)
    );
    if (!target) {
      await handleManualSync();
      target = drafts.find(
        (d) =>
          d.id === unitRes.syncedDraftId ||
          (d.generationSource === "notes_pipeline" && d.notesUnitSlug === unitRes.slug)
      );
    }
    if (target) {
      onOpenDraft(target);
    } else {
      setErrorMsg("Click Sync to Drafts first, then open the lesson in Article Editor.");
    }
  };

  const activeOutlineStats = useMemo(() => {
    if (!activeSession) {
      return { selectedCount: 0, totalWords: 0, estInputTokens: 0, mediaCount: 0, shortUnitCount: 0 };
    }
    const selected = activeSession.units.filter((u) => u.selected);
    const totalWords = selected.reduce((sum, u) => sum + u.sourceWordCount, 0);
    const estInputTokens = selected.reduce((sum, u) => sum + u.estimatedInputTokens, 0);
    const mediaIds = new Set(selected.flatMap((u) => u.mediaIds));
    const lessonUnits = activeSession.units.filter((u) => !u.isFrontMatter);
    const shortUnitCount =
      lessonUnits.length > 1
        ? lessonUnits.filter((u) => u.sourceWordCount < autoMergeMinWords).length
        : 0;
    return {
      selectedCount: selected.length,
      totalWords,
      estInputTokens,
      mediaCount: mediaIds.size,
      shortUnitCount,
    };
  }, [activeSession, autoMergeMinWords]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      {/* Page Header & View Switcher */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Curriculum Notes to Posts
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Upload PDF, Word, Excel, or PowerPoint notes. Extract clean diagrams and split sub-strands deterministically before AI SEO structuring.
          </p>
        </div>

        <div className="inline-flex items-center p-1 bg-muted rounded-xl border border-border self-start shrink-0">
          <button
            type="button"
            onClick={() => setActiveSubTab("extract")}
            className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center gap-2 ${
              activeSubTab === "extract"
                ? "bg-card text-foreground shadow-sm border border-border"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            Upload &amp; Outline
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab("jobs")}
            className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center gap-2 ${
              activeSubTab === "jobs"
                ? "bg-card text-foreground shadow-sm border border-border"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            Batch Jobs &amp; Series ({jobs.length})
          </button>
        </div>
      </div>

      {/* Feedback Banners */}
      {errorMsg && (
        <div className="p-4 rounded-xl bg-destructive/10 border border-destructive/25 text-sm text-destructive flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg("")}
            className="p-1 hover:bg-destructive/10 rounded-lg shrink-0"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {noticeMsg && (
        <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-sm text-emerald-700 dark:text-emerald-300 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{noticeMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setNoticeMsg("")}
            className="p-1 hover:bg-emerald-500/10 rounded-lg shrink-0"
            aria-label="Dismiss notice"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {activeSubTab === "extract" && (
        <div className="space-y-6">
          {/* Stage 1: Upload & Deterministic Extraction Config */}
          <div className="bg-card border border-border rounded-2xl p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-foreground">
                  Stage 1 · Deterministic Document &amp; Diagram Extraction
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Strips watermarks &amp; repeated logos locally with zero LLM token cost before building your sub-strand outline.
                </p>
              </div>
              {sessions.length > 0 && (
                <div className="flex items-center gap-2 shrink-0">
                  <label className="text-xs font-medium text-muted-foreground whitespace-nowrap">
                    Recent session:
                  </label>
                  <select
                    value={activeSession?.id || ""}
                    onChange={(e) => {
                      const found = sessions.find((s) => s.id === e.target.value) || null;
                      setActiveSession(found);
                    }}
                    className="px-3 py-1.5 text-xs bg-muted border border-border rounded-lg text-foreground max-w-[220px]"
                  >
                    {sessions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.level} {s.subject} ({s.units.length} units)
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
              {/* Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  const file = e.dataTransfer.files?.[0] || null;
                  handleFileSelect(file);
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`lg:col-span-6 border-2 border-dashed rounded-xl p-6 flex flex-col items-center justify-center text-center cursor-pointer transition-colors min-h-[168px] ${
                  isDragging
                    ? "border-primary bg-primary/5"
                    : "border-border hover:border-primary/60 bg-muted/40"
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.docx,.xlsx,.xls,.csv,.pptx"
                  className="hidden"
                  onChange={(e) => handleFileSelect(e.target.files?.[0] || null)}
                />
                <Upload className="w-8 h-8 text-primary mb-2.5" />
                {selectedFile ? (
                  <>
                    <p className="text-sm font-semibold text-foreground break-all">
                      {selectedFile.name}
                    </p>
                    <p className="text-xs text-muted-foreground mt-1 tabular-nums">
                      {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB · Click to change file
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-semibold text-foreground">
                      Drop curriculum notes here or click to browse
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Supports PDF, Word (.docx), Excel (.xlsx / .csv), and PowerPoint (.pptx) up to 60 MB
                    </p>
                  </>
                )}
              </div>

              {/* Extraction Controls */}
              <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-3 content-between">
                <div>
                  <label className="block text-xs font-semibold text-muted-foreground mb-1">
                    Resource Type (optional)
                  </label>
                  <select
                    value={resourceTypeOverride}
                    onChange={(e) => setResourceTypeOverride(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-background border border-border rounded-lg text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                  >
                    <option value="">Auto-detect (Study Notes)</option>
                    {RESOURCE_TYPE_OPTIONS.map((rt) => (
                      <option key={rt} value={rt}>
                        {rt}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-muted-foreground mb-1">
                    School Level (optional)
                  </label>
                  <select
                    value={schoolLevelOverride}
                    onChange={(e) => setSchoolLevelOverride(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-background border border-border rounded-lg text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                  >
                    <option value="">Auto-infer from Grade</option>
                    {SCHOOL_LEVEL_OPTIONS.map((sl) => (
                      <option key={sl} value={sl}>
                        {sl}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-muted-foreground mb-1">
                    Grade / Level Override (optional)
                  </label>
                  <input
                    type="text"
                    list="notes-grade-options"
                    value={levelOverride}
                    onChange={(e) => setLevelOverride(e.target.value)}
                    placeholder="Auto-detect (e.g. Grade 11)"
                    className="w-full px-3 py-2 text-sm bg-background border border-border rounded-lg text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                  <datalist id="notes-grade-options">
                    {GRADE_OPTIONS.map((g) => (
                      <option key={g} value={g} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-muted-foreground mb-1">
                    Subject Override (optional)
                  </label>
                  <input
                    type="text"
                    value={subjectOverride}
                    onChange={(e) => setSubjectOverride(e.target.value)}
                    placeholder="Auto-detect (e.g. Sports and Recreation)"
                    className="w-full px-3 py-2 text-sm bg-background border border-border rounded-lg text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-muted-foreground mb-1">
                    Organization &amp; Split Mode
                  </label>
                  <select
                    value={splitMode}
                    onChange={(e) => setSplitMode(e.target.value as NotesSplitMode)}
                    className="w-full px-3 py-2 text-sm bg-background border border-border rounded-lg text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                  >
                    <option value="sub_strands">
                      Split by Sub-Strand / Lesson (1 post per Sub-Strand, recommended)
                    </option>
                    <option value="strands">
                      Split by Major Strand / Chapter (fewer, longer pillar posts)
                    </option>
                    <option value="compact_sections">
                      Split by Sub-Strand + Compact Section Chunks
                    </option>
                  </select>
                </div>

                <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-muted/40 border border-border">
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoMergeShortOnExtract}
                      onChange={(e) => setAutoMergeShortOnExtract(e.target.checked)}
                      className="w-4 h-4 rounded border-border accent-primary"
                    />
                    Auto-merge ultra-short sections on extract
                  </label>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span>Under</span>
                    <select
                      value={autoMergeMinWords}
                      onChange={(e) => setAutoMergeMinWords(Number(e.target.value))}
                      aria-label="Minimum source words before auto-merge"
                      className="px-2 py-1 text-xs bg-background border border-border rounded-md text-foreground tabular-nums"
                    >
                      <option value={250}>250 words</option>
                      <option value={280}>280 words</option>
                      <option value={300}>300 words</option>
                    </select>
                  </div>
                </div>

                <div className="sm:col-span-2 pt-1">
                  <button
                    type="button"
                    onClick={handleExtractDocument}
                    disabled={!selectedFile || isExtracting}
                    className="w-full px-5 py-2.5 bg-primary hover:bg-primary-hover text-primary-foreground text-sm font-semibold rounded-xl transition-colors disabled:opacity-50 flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    {isExtracting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Extracting Text, Tables &amp; Diagrams...
                      </>
                    ) : (
                      <>
                        <FileText className="w-4 h-4" />
                        Extract Curriculum Outline &amp; Diagrams
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Extracted Outline & Media Previewer + Generation Launcher */}
          {loadingInitial ? (
            <div className="bg-card border border-border rounded-2xl p-10 text-center text-sm text-muted-foreground flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading workspace...
            </div>
          ) : !activeSession ? (
            <div className="bg-card border border-border rounded-2xl p-10 text-center space-y-2">
              <FolderOpen className="w-8 h-8 text-muted-foreground mx-auto" />
              <p className="text-sm font-semibold text-foreground">
                No extracted curriculum outline loaded yet
              </p>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Upload a PDF, Word, Excel, or PowerPoint file above to inspect extracted sub-strands, filter out cover/TOC pages, preview diagrams, and launch token-efficient generation.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Summary Strip (Zero-pill unboxed metadata + tabular-nums) */}
              <div className="bg-card border border-border rounded-2xl p-5 space-y-5">
                <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-border pb-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-semibold text-foreground">
                        {activeSession.fileName}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="uppercase">{activeSession.fileType}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{activeSession.pageOrSlideCount} pages/slides</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {activeSession.strippedWatermarksCount} watermarks &amp;{" "}
                        {activeSession.filteredWatermarkImagesCount} logo stamps stripped
                      </span>
                    </div>
                    <h3 className="text-lg font-bold text-foreground mt-1">
                      {activeSession.level} · {activeSession.subject}
                    </h3>
                  </div>

                  <div className="flex flex-wrap items-center gap-5 text-xs tabular-nums">
                    <div>
                      <span className="text-muted-foreground block">Selected Posts</span>
                      <span className="text-base font-bold text-foreground">
                        {activeOutlineStats.selectedCount} / {activeSession.units.length}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Source Words</span>
                      <span className="text-base font-bold text-foreground">
                        {formatNumber(activeOutlineStats.totalWords)}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Est. Input Tokens</span>
                      <span className="text-base font-bold text-foreground">
                        ~{formatNumber(activeOutlineStats.estInputTokens)}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Clean Diagrams</span>
                      <span className="text-base font-bold text-foreground">
                        {activeOutlineStats.mediaCount}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Curriculum Taxonomy Hierarchy Configuration */}
                <div className="rounded-xl border border-border bg-muted/25 p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                    <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                      Curriculum Hierarchy (Strict Parent → Child Nesting)
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {destinationConfig.type === "docs" &&
                      activeHierarchy.resourceType.toLowerCase() === "study notes"
                        ? `${activeHierarchy.schoolLevel} → ${activeHierarchy.grade} → ${activeHierarchy.subject} → Strand → Sub-Strand (docs skips redundant root "Study Notes")`
                        : `${activeHierarchy.resourceType} → ${activeHierarchy.schoolLevel} → ${activeHierarchy.grade} → ${activeHierarchy.subject} → Strand → Sub-Strand`}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-muted-foreground mb-1">
                        Resource Type
                      </label>
                      <select
                        value={activeHierarchy.resourceType}
                        onChange={(e) =>
                          handleUpdateUnits({
                            sessionId: activeSession.id,
                            userId,
                            isSuperAdmin,
                            hierarchy: { resourceType: e.target.value },
                          })
                        }
                        className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                      >
                        {RESOURCE_TYPE_OPTIONS.map((rt) => (
                          <option key={rt} value={rt}>
                            {rt}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-muted-foreground mb-1">
                        School Level
                      </label>
                      <select
                        value={activeHierarchy.schoolLevel}
                        onChange={(e) =>
                          handleUpdateUnits({
                            sessionId: activeSession.id,
                            userId,
                            isSuperAdmin,
                            hierarchy: { schoolLevel: e.target.value },
                          })
                        }
                        className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                      >
                        {SCHOOL_LEVEL_OPTIONS.map((sl) => (
                          <option key={sl} value={sl}>
                            {sl}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-muted-foreground mb-1">
                        Grade / Form
                      </label>
                      <input
                        type="text"
                        list="notes-session-grades"
                        value={sessionGradeInput}
                        onChange={(e) => setSessionGradeInput(e.target.value)}
                        onBlur={() => {
                          const trimmed = sessionGradeInput.trim();
                          if (trimmed && trimmed !== activeHierarchy.grade) {
                            handleUpdateUnits({
                              sessionId: activeSession.id,
                              userId,
                              isSuperAdmin,
                              hierarchy: {
                                grade: trimmed,
                                schoolLevel: inferSchoolLevelFromGrade(trimmed),
                              },
                            });
                          }
                        }}
                        className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                      />
                      <datalist id="notes-session-grades">
                        {GRADE_OPTIONS.map((g) => (
                          <option key={g} value={g} />
                        ))}
                      </datalist>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-muted-foreground mb-1">
                        Subject / Learning Area
                      </label>
                      <input
                        type="text"
                        value={sessionSubjectInput}
                        onChange={(e) => setSessionSubjectInput(e.target.value)}
                        onBlur={() => {
                          const trimmed = sessionSubjectInput.trim();
                          if (trimmed && trimmed !== activeHierarchy.subject) {
                            handleUpdateUnits({
                              sessionId: activeSession.id,
                              userId,
                              isSuperAdmin,
                              hierarchy: { subject: trimmed },
                            });
                          }
                        }}
                        className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                      />
                    </div>
                  </div>
                </div>

                {/* Publish Destination Selector */}
                <div className="rounded-xl border border-border bg-muted/25 p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                    <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                      Publish Destination &amp; Permalink Structure
                    </span>
                    <span className="text-[11px] font-mono text-muted-foreground truncate">
                      URL pattern:{" "}
                      <strong className="text-foreground">
                        {formatDestinationUnitUrl({
                          destination: destinationConfig,
                          urlBasePrefix,
                          slug: activeSession.units.find((u) => u.selected)?.slug || "sample-lesson-slug",
                          seriesParentSlugFallback: `${activeHierarchy.grade}-${activeHierarchy.subject}-${activeHierarchy.resourceType}`,
                        })}
                      </strong>
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                    {(
                      [
                        {
                          type: "docs" as NotesPublishDestinationType,
                          title: "BetterDocs (docs)",
                          desc: "Default · /study-notes/ · doc_category & doc_tag",
                        },
                        {
                          type: "posts" as NotesPublishDestinationType,
                          title: "Standard Posts (posts)",
                          desc: "WordPress blog posts · categories & tags",
                        },
                        {
                          type: "pages" as NotesPublishDestinationType,
                          title: "WordPress Pages (pages)",
                          desc: "Hierarchical parent/child pages + menu_order",
                        },
                        {
                          type: "custom" as NotesPublishDestinationType,
                          title: "Custom Post Type",
                          desc: "Any CPT REST endpoint & optional taxonomies",
                        },
                      ] as const
                    ).map((opt) => {
                      const active = destinationConfig.type === opt.type;
                      return (
                        <button
                          key={opt.type}
                          type="button"
                          onClick={() =>
                            setDestinationConfig((prev) => ({
                              ...prev,
                              type: opt.type,
                            }))
                          }
                          className={`text-left p-3 rounded-xl border transition-colors ${
                            active
                              ? "border-primary bg-primary/10 text-foreground"
                              : "border-border bg-background hover:bg-muted text-foreground"
                          }`}
                        >
                          <div className="text-xs font-bold flex items-center justify-between gap-2">
                            <span>{opt.title}</span>
                            {active && <Check className="w-3.5 h-3.5 text-primary shrink-0" />}
                          </div>
                          <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                            {opt.desc}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  {/* Destination-specific options */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                    {destinationConfig.type === "docs" && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold text-muted-foreground mb-1">
                            Docs Base Slug
                          </label>
                          <input
                            type="text"
                            value={destinationConfig.docsBaseSlug || "study-notes"}
                            onChange={(e) =>
                              setDestinationConfig((prev) => ({
                                ...prev,
                                docsBaseSlug: e.target.value,
                              }))
                            }
                            placeholder="study-notes"
                            className="w-full px-3 py-1.5 text-xs font-mono bg-background border border-border rounded-lg text-foreground"
                          />
                        </div>
                        <div className="sm:col-span-2 flex items-end pb-1">
                          <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer">
                            <input
                              type="checkbox"
                              checked={destinationConfig.sequentialMenuOrder !== false}
                              onChange={(e) =>
                                setDestinationConfig((prev) => ({
                                  ...prev,
                                  sequentialMenuOrder: e.target.checked,
                                }))
                              }
                              className="w-4 h-4 rounded border-border accent-primary"
                            />
                            Assign sequential <code className="font-mono text-[11px]">menu_order</code> (0, 10000, 10200…) for BetterDocs sorting
                          </label>
                        </div>
                      </>
                    )}

                    {destinationConfig.type === "pages" && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold text-muted-foreground mb-1">
                            Parent Page ID (optional)
                          </label>
                          <input
                            type="number"
                            value={destinationConfig.parentPageId ?? ""}
                            onChange={(e) =>
                              setDestinationConfig((prev) => ({
                                ...prev,
                                parentPageId: e.target.value ? Number(e.target.value) : null,
                              }))
                            }
                            placeholder="Auto-create series page"
                            className="w-full px-3 py-1.5 text-xs font-mono bg-background border border-border rounded-lg text-foreground"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-muted-foreground mb-1">
                            Parent Page Slug (for links)
                          </label>
                          <input
                            type="text"
                            value={destinationConfig.parentPageSlug || ""}
                            onChange={(e) =>
                              setDestinationConfig((prev) => ({
                                ...prev,
                                parentPageSlug: e.target.value,
                              }))
                            }
                            placeholder="e.g. grade-11-sports-and-recreation"
                            className="w-full px-3 py-1.5 text-xs font-mono bg-background border border-border rounded-lg text-foreground"
                          />
                        </div>
                        <div className="sm:col-span-2 flex flex-wrap items-center gap-4 pt-4">
                          <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer">
                            <input
                              type="checkbox"
                              checked={destinationConfig.createParentPagePerSeries !== false}
                              onChange={(e) =>
                                setDestinationConfig((prev) => ({
                                  ...prev,
                                  createParentPagePerSeries: e.target.checked,
                                }))
                              }
                              className="w-4 h-4 rounded border-border accent-primary"
                            />
                            Auto-create Parent Hub Page
                          </label>
                          <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer">
                            <input
                              type="checkbox"
                              checked={destinationConfig.sequentialMenuOrder !== false}
                              onChange={(e) =>
                                setDestinationConfig((prev) => ({
                                  ...prev,
                                  sequentialMenuOrder: e.target.checked,
                                }))
                              }
                              className="w-4 h-4 rounded border-border accent-primary"
                            />
                            Sequential <code className="font-mono text-[11px]">menu_order</code>
                          </label>
                        </div>
                      </>
                    )}

                    {destinationConfig.type === "custom" && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold text-muted-foreground mb-1">
                            CPT REST Base Slug
                          </label>
                          <input
                            type="text"
                            value={destinationConfig.customPostType || ""}
                            onChange={(e) =>
                              setDestinationConfig((prev) => ({
                                ...prev,
                                customPostType: e.target.value,
                              }))
                            }
                            placeholder="e.g. lesson_notes"
                            className="w-full px-3 py-1.5 text-xs font-mono bg-background border border-border rounded-lg text-foreground"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-muted-foreground mb-1">
                            Category Taxonomy (optional)
                          </label>
                          <input
                            type="text"
                            value={destinationConfig.customCategoryTaxonomy || ""}
                            onChange={(e) =>
                              setDestinationConfig((prev) => ({
                                ...prev,
                                customCategoryTaxonomy: e.target.value,
                              }))
                            }
                            placeholder="e.g. note_category"
                            className="w-full px-3 py-1.5 text-xs font-mono bg-background border border-border rounded-lg text-foreground"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-muted-foreground mb-1">
                            Tag Taxonomy (optional)
                          </label>
                          <input
                            type="text"
                            value={destinationConfig.customTagTaxonomy || ""}
                            onChange={(e) =>
                              setDestinationConfig((prev) => ({
                                ...prev,
                                customTagTaxonomy: e.target.value,
                              }))
                            }
                            placeholder="e.g. note_tag"
                            className="w-full px-3 py-1.5 text-xs font-mono bg-background border border-border rounded-lg text-foreground"
                          />
                        </div>
                        <div className="flex items-end pb-1">
                          <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer">
                            <input
                              type="checkbox"
                              checked={destinationConfig.sequentialMenuOrder !== false}
                              onChange={(e) =>
                                setDestinationConfig((prev) => ({
                                  ...prev,
                                  sequentialMenuOrder: e.target.checked,
                                }))
                              }
                              className="w-4 h-4 rounded border-border accent-primary"
                            />
                            Sequential <code className="font-mono text-[11px]">menu_order</code>
                          </label>
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* Generation Settings Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-muted-foreground mb-1">
                      Publication Portal
                    </label>
                    <select
                      value={siteName}
                      onChange={(e) => setSiteName(e.target.value)}
                      className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                    >
                      {Array.from(
                        new Map(
                          buildUnifiedSiteOptions(settings?.sites || []).map((opt) => [
                            opt.siteName.toLowerCase(),
                            opt.siteName,
                          ])
                        ).values()
                      ).map((portalName) => (
                        <option key={portalName} value={portalName}>
                          {portalName}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-muted-foreground mb-1">
                      WordPress Site
                    </label>
                    <select
                      value={targetSiteId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setTargetSiteId(nextId);
                        const chosen = settings?.sites?.find((s) => s.id === nextId);
                        if (chosen?.name?.trim()) {
                          setSiteName(chosen.name.trim());
                        }
                      }}
                      className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                    >
                      {settings?.sites?.length ? (
                        settings.sites.map((s) => (
                          <option key={s.id} value={s.id}>
                            {formatWpSiteLabel(s, settings.sites)}
                          </option>
                        ))
                      ) : (
                        <option value="">Save as Drafts (No WP site yet)</option>
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-muted-foreground mb-1">
                      URL Base Prefix (optional)
                    </label>
                    <input
                      type="text"
                      value={urlBasePrefix}
                      onChange={(e) => setUrlBasePrefix(e.target.value)}
                      placeholder="/ (relative) or https://teacher.co.ke"
                      className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-muted-foreground mb-1">
                      Publisher Profile
                    </label>
                    <select
                      value={selectedPublisherId}
                      onChange={(e) => setSelectedPublisherId(e.target.value)}
                      className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                    >
                      {publishers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.display_name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-muted-foreground mb-1">
                      Token &amp; Model Strategy
                    </label>
                    <select
                      value={modelMode}
                      onChange={(e) => setModelMode(e.target.value as any)}
                      className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                    >
                      <option value="balanced">Balanced (Gemini 4 Hydrogen)</option>
                      <option value="cost">Max Token Savings (Flash Lite)</option>
                      <option value="quality">High Reasoning (Hydrogen Deep)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-muted-foreground mb-1">
                      Persona (optional)
                    </label>
                    <select
                      value={selectedPersonaId}
                      onChange={(e) => setSelectedPersonaId(e.target.value)}
                      className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                    >
                      <option value="">Default Curriculum Neutral</option>
                      {personas.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Outline Action Toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleToggleAllUnits(true)}
                      disabled={isUpdatingOutline}
                      className="px-3 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-lg border border-border whitespace-nowrap"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleAllUnits(false)}
                      disabled={isUpdatingOutline}
                      className="px-3 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-lg border border-border whitespace-nowrap"
                    >
                      Deselect All
                    </button>
                    <button
                      type="button"
                      onClick={handleSkipFrontMatter}
                      disabled={isUpdatingOutline}
                      className="px-3 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-lg border border-border whitespace-nowrap"
                    >
                      Skip TOC &amp; Short Overview
                    </button>
                    <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 overflow-hidden">
                      <select
                        value={autoMergeMinWords}
                        onChange={(e) => setAutoMergeMinWords(Number(e.target.value))}
                        aria-label="Auto-merge minimum source word threshold"
                        className="px-2.5 py-1.5 text-xs bg-background border-r border-border text-foreground tabular-nums focus:outline-none"
                      >
                        <option value={250}>&lt; 250w</option>
                        <option value={280}>&lt; 280w</option>
                        <option value={300}>&lt; 300w</option>
                      </select>
                      <button
                        type="button"
                        onClick={handleAutoMergeShortUnits}
                        disabled={isUpdatingOutline || activeOutlineStats.shortUnitCount === 0}
                        title="Merge ultra-short sub-strands into preceding or following lessons so every published post has genuine depth"
                        className="px-3 py-1.5 text-xs font-semibold bg-muted hover:bg-muted-hover text-foreground flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                      >
                        <Merge className="w-3.5 h-3.5" />
                        Auto-Merge Short ({activeOutlineStats.shortUnitCount})
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleStartGenerationJob}
                    disabled={isStartingJob || activeOutlineStats.selectedCount === 0}
                    className="px-5 py-2.5 bg-primary hover:bg-primary-hover text-primary-foreground text-sm font-semibold rounded-xl transition-colors disabled:opacity-50 flex items-center gap-2 whitespace-nowrap shrink-0"
                  >
                    {isStartingJob ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Launching Background Batch...
                      </>
                    ) : (
                      <>
                        <Play className="w-4 h-4" />
                        Generate {activeOutlineStats.selectedCount} Interlinked Posts
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Units Table / List */}
              <div className="bg-card border border-border rounded-2xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-border flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Extracted Lesson Units &amp; Interlink Sequence
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Edit titles or URL slugs inline before generating
                  </span>
                </div>

                <div className="divide-y divide-border">
                  {activeSession.units.map((unit, idx) => {
                    const unitMedia = activeSession.media.filter((m) =>
                      unit.mediaIds.includes(m.mediaId)
                    );
                    const isMediaExpanded = expandedUnitMediaId === unit.id;

                    return (
                      <div
                        key={unit.id}
                        className={`px-5 py-4 transition-colors ${
                          unit.selected ? "bg-card" : "bg-muted/30 opacity-75"
                        }`}
                      >
                        <div className="flex flex-col lg:flex-row lg:items-center gap-3">
                          <div className="flex items-start gap-3 flex-1 min-w-0">
                            <input
                              type="checkbox"
                              checked={unit.selected}
                              onChange={(e) =>
                                handleUpdateUnits({
                                  sessionId: activeSession.id,
                                  userId,
                                  isSuperAdmin,
                                  units: [{ id: unit.id, selected: e.target.checked }],
                                })
                              }
                              className="mt-1 w-4 h-4 rounded border-border accent-primary shrink-0 cursor-pointer"
                            />
                            <div className="flex-1 min-w-0 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                <span className="font-mono font-semibold text-foreground tabular-nums">
                                  {unit.subStrandCode}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span>{unit.canonicalStrandTitle || `${unit.strandCode} ${unit.strandTitle}`}</span>
                                <span aria-hidden="true">·</span>
                                <span className="tabular-nums">Order {unit.menuOrder ?? 0}</span>
                                <span aria-hidden="true">·</span>
                                <span className="tabular-nums">{unit.sourceRange}</span>
                                <span aria-hidden="true">·</span>
                                <span className="tabular-nums">{formatNumber(unit.sourceWordCount)} words</span>
                                {!unit.isFrontMatter && unit.sourceWordCount < autoMergeMinWords && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-amber-600 dark:text-amber-400 font-medium tabular-nums">
                                      Short (&lt; {autoMergeMinWords}w)
                                    </span>
                                  </>
                                )}
                                <span aria-hidden="true">·</span>
                                <span className="tabular-nums">~{formatNumber(unit.estimatedInputTokens)} tok</span>
                                {unit.subStrandCode === "0.0" ? (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-primary font-semibold">
                                      Subject Hub (Term 1–3 Index)
                                    </span>
                                  </>
                                ) : (
                                  unit.isFrontMatter && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-amber-600 dark:text-amber-400 font-medium">
                                        Front Matter / Intro
                                      </span>
                                    </>
                                  )
                                )}
                              </div>

                              <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
                                <input
                                  type="text"
                                  defaultValue={unit.title}
                                  onBlur={(e) => {
                                    const nextTitle = e.target.value.trim();
                                    if (nextTitle && nextTitle !== unit.title) {
                                      handleUpdateUnits({
                                        sessionId: activeSession.id,
                                        userId,
                                        isSuperAdmin,
                                        units: [{ id: unit.id, title: nextTitle }],
                                      });
                                    }
                                  }}
                                  aria-label={`Lesson title for ${unit.subStrandCode}`}
                                  className="md:col-span-5 px-2.5 py-1.5 text-sm font-semibold bg-background border border-border rounded-lg text-foreground focus:outline-none focus:ring-2 focus:ring-primary/35"
                                />
                                <div className="md:col-span-5 flex items-center gap-1.5">
                                  <span className="text-[11px] text-muted-foreground font-mono shrink-0">
                                    {destinationConfig.type === "docs"
                                      ? `/${destinationConfig.docsBaseSlug || "study-notes"}/`
                                      : destinationConfig.type === "custom" && destinationConfig.customPostType
                                      ? `/${destinationConfig.customPostType}/`
                                      : destinationConfig.type === "pages" && destinationConfig.parentPageSlug
                                      ? `/${destinationConfig.parentPageSlug}/`
                                      : "/"}
                                  </span>
                                  <input
                                    type="text"
                                    defaultValue={unit.slug}
                                    onBlur={(e) => {
                                      const nextSlug = e.target.value.trim();
                                      if (nextSlug && nextSlug !== unit.slug) {
                                        handleUpdateUnits({
                                          sessionId: activeSession.id,
                                          userId,
                                          isSuperAdmin,
                                          units: [{ id: unit.id, slug: nextSlug }],
                                        });
                                      }
                                    }}
                                    aria-label={`URL slug for ${unit.subStrandCode}`}
                                    className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono bg-background border border-border rounded-lg text-muted-foreground focus:text-foreground focus:outline-none focus:ring-2 focus:ring-primary/35"
                                  />
                                </div>
                                <div className="md:col-span-2 flex items-center gap-1.5">
                                  <label className="text-[11px] text-muted-foreground shrink-0">Order</label>
                                  <input
                                    type="number"
                                    defaultValue={unit.menuOrder ?? 0}
                                    onBlur={(e) => {
                                      const nextOrder = Number(e.target.value);
                                      if (Number.isFinite(nextOrder) && nextOrder !== unit.menuOrder) {
                                        handleUpdateUnits({
                                          sessionId: activeSession.id,
                                          userId,
                                          isSuperAdmin,
                                          units: [{ id: unit.id, menuOrder: nextOrder }],
                                        });
                                      }
                                    }}
                                    aria-label={`Menu order for ${unit.subStrandCode}`}
                                    className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-background border border-border rounded-lg text-foreground"
                                  />
                                </div>
                              </div>

                              {unit.selected && (unit.prevUnit || unit.nextUnit) && (
                                <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                                  {unit.prevUnit && (
                                    <span className="inline-flex items-center gap-1">
                                      <Link2 className="w-3 h-3" />
                                      Prev: {unit.prevUnit.code} {unit.prevUnit.title}
                                    </span>
                                  )}
                                  {unit.nextUnit && (
                                    <span className="inline-flex items-center gap-1">
                                      <ArrowRight className="w-3 h-3" />
                                      Next: {unit.nextUnit.code} {unit.nextUnit.title}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0 pl-7 lg:pl-0">
                            {unitMedia.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedUnitMediaId(isMediaExpanded ? null : unit.id)
                                }
                                className="px-3 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-lg border border-border flex items-center gap-1.5 whitespace-nowrap"
                              >
                                <ImageIcon className="w-3.5 h-3.5" />
                                <span className="tabular-nums">{unitMedia.length} diagrams</span>
                                {isMediaExpanded ? (
                                  <ChevronUp className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                )}
                              </button>
                            )}
                            {idx > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpdateUnits({
                                    sessionId: activeSession.id,
                                    userId,
                                    isSuperAdmin,
                                    mergeUnitIdWithPrevious: unit.id,
                                  })
                                }
                                title="Merge this section into the previous lesson unit"
                                className="px-3 py-1.5 text-xs font-medium bg-background hover:bg-muted text-muted-foreground hover:text-foreground rounded-lg border border-border flex items-center gap-1.5 whitespace-nowrap"
                              >
                                <Merge className="w-3.5 h-3.5" />
                                Merge Up
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Extracted Diagrams Thumbnail Drawer */}
                        {isMediaExpanded && unitMedia.length > 0 && (
                          <div className="mt-3 pl-7 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                            {unitMedia.map((m) => (
                              <div
                                key={m.mediaId}
                                className="border border-border rounded-xl bg-muted/40 p-2.5 space-y-2"
                              >
                                <div className="aspect-[4/3] rounded-lg overflow-hidden bg-background border border-border flex items-center justify-center">
                                  <img
                                    src={m.url}
                                    alt={`${unit.title} diagram (${m.sourceLocation})`}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-contain"
                                  />
                                </div>
                                <div className="text-[11px] space-y-0.5">
                                  <div className="font-mono font-semibold text-foreground truncate">
                                    {m.mediaId} · {m.sourceLocation}
                                  </div>
                                  <div className="text-muted-foreground tabular-nums">
                                    {m.width} × {m.height}px
                                  </div>
                                  <p className="text-muted-foreground line-clamp-2">
                                    {m.contextSnippet}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {activeSubTab === "jobs" && (
        <div className="space-y-5">
          {/* Toolbar */}
          <div className="bg-card border border-border rounded-2xl p-4 space-y-2.5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="text-xs text-muted-foreground">
                Publish single sub-strand lessons or entire series directly to BetterDocs (<code className="font-mono">/study-notes/</code>), Posts, Pages, or Custom Post Types with nested taxonomy hierarchy and <code className="font-mono">.webp</code> media upload.
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {settings?.sites?.length ? (
                  <select
                    value={jobsSiteId}
                    onChange={(e) => {
                      setJobsSiteOverridden(true);
                      setJobsSiteId(e.target.value);
                    }}
                    aria-label="Target WordPress site for publishing"
                    className="px-3 py-2 text-xs bg-background border border-border rounded-xl text-foreground"
                  >
                    {settings.sites.map((s) => (
                      <option key={s.id} value={s.id}>
                        WP Site: {formatWpSiteLabel(s)}
                      </option>
                    ))}
                  </select>
                ) : null}
                <button
                  type="button"
                  onClick={handleManualSync}
                  disabled={syncingJobs}
                  className="px-4 py-2 text-xs font-semibold bg-muted hover:bg-muted-hover text-foreground rounded-xl border border-border flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingJobs ? "animate-spin" : ""}`} />
                  {syncingJobs ? "Syncing..." : "Sync Completed to Drafts"}
                </button>
              </div>
            </div>
            {(() => {
              const selSite = settings?.sites?.find((s) => s.id === jobsSiteId);
              const selDomain = extractWpDomain(selSite?.wpUrl);
              const nameLower = (selSite?.name || "").toLowerCase();
              const nameDomainMatch = nameLower.match(/[a-z0-9-]+\.(?:co\.ke|ac|com|org|net|edu)/);
              if (selSite && selDomain && nameDomainMatch && nameDomainMatch[0] !== selDomain) {
                return (
                  <div className="text-xs px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300">
                    Heads up: Site <strong>{selSite.name}</strong> in Settings currently points to <code className="font-mono">{selSite.wpUrl}</code>. Update its WordPress URL in Settings if you intended to publish to <code className="font-mono">{nameDomainMatch[0]}</code>.
                  </div>
                );
              }
              return null;
            })()}
          </div>

          {jobs.length === 0 ? (
            <div className="bg-card border border-border rounded-2xl p-12 text-center space-y-3">
              <FileSpreadsheet className="w-9 h-9 text-muted-foreground mx-auto" />
              <p className="text-sm font-semibold text-foreground">
                No Curriculum Batch Jobs Yet
              </p>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Extract a document under Upload &amp; Outline, select your sub-strands, and launch a background batch to generate interlinked SEO posts.
              </p>
              <button
                type="button"
                onClick={() => setActiveSubTab("extract")}
                className="px-4 py-2 text-xs font-semibold bg-primary text-primary-foreground rounded-xl hover:bg-primary-hover whitespace-nowrap"
              >
                Upload Notes Document
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              {jobs.map((job) => {
                const doneCount = job.results.filter((r) => r.status === "done").length;
                const errCount = job.results.filter((r) => r.status === "error").length;
                const wpPublishedCount = job.results.filter((r) => Boolean(r.publishedUrl)).length;
                const isRunning = job.status === "pending" || job.status === "processing";
                const isPublishing = publishingJobId === job.id;
                const isEditingDest = jobDestOverrideId === job.id;
                const effectiveJobDest = isEditingDest ? jobDestDraft : job.destination;
                const jobDestLabel = describeDestinationLabel(effectiveJobDest);

                return (
                  <div
                    key={job.id}
                    className="bg-card border border-border rounded-2xl overflow-hidden"
                  >
                    {/* Job Header */}
                    <div className="p-5 border-b border-border space-y-4">
                      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <span className="font-semibold text-foreground">
                              {job.hierarchy
                                ? `${job.hierarchy.schoolLevel} → ${job.hierarchy.grade} → ${job.hierarchy.subject}`
                                : `${job.level} ${job.subject}`}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-foreground">{jobDestLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span>{job.siteName}</span>
                            <span aria-hidden="true">·</span>
                            <span>{new Date(job.createdAt).toLocaleString()}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-foreground inline-flex items-center gap-1">
                              {isRunning && <Loader2 className="w-3 h-3 animate-spin text-primary" />}
                              {job.status === "completed" && (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                              )}
                              {job.status === "failed" && (
                                <XCircle className="w-3.5 h-3.5 text-destructive" />
                              )}
                              {job.status.charAt(0).toUpperCase() + job.status.slice(1)}
                            </span>
                          </div>
                          <h3 className="text-base font-bold text-foreground break-all">
                            {job.fileName}
                          </h3>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {isRunning && (
                            <button
                              type="button"
                              onClick={() => handleCancelJob(job.id)}
                              className="px-3 py-1.5 text-xs font-semibold bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/25 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <Square className="w-3.5 h-3.5" />
                              Stop Batch
                            </button>
                          )}

                          {doneCount > 0 && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  if (isEditingDest) {
                                    setJobDestOverrideId(null);
                                  } else {
                                    setJobDestDraft(normalizeDestinationConfig(job.destination));
                                    setJobDestOverrideId(job.id);
                                  }
                                }}
                                className="px-3 py-2 text-xs font-medium bg-background hover:bg-muted text-foreground border border-border rounded-xl whitespace-nowrap"
                              >
                                {isEditingDest ? "Keep Default Dest." : "Switch Destination"}
                              </button>
                              <button
                                type="button"
                                onClick={() => handlePublishSeriesToWp(job, "draft")}
                                disabled={isPublishing}
                                className="px-3.5 py-2 text-xs font-semibold bg-muted hover:bg-muted-hover text-foreground border border-border rounded-xl flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                              >
                                {isPublishing && publishActionStatus === "draft" ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Send className="w-3.5 h-3.5" />
                                )}
                                Push Series as WP Drafts
                              </button>
                              <button
                                type="button"
                                onClick={() => handlePublishSeriesToWp(job, "publish")}
                                disabled={isPublishing}
                                className="px-3.5 py-2 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-xl flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                              >
                                {isPublishing && publishActionStatus === "publish" ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Globe className="w-3.5 h-3.5" />
                                )}
                                Publish Series Live to WP
                              </button>
                            </>
                          )}

                          <button
                            type="button"
                            onClick={() => handleDeleteJob(job)}
                            className="p-2 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg transition-colors"
                            title="Delete job record"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {isEditingDest && (
                        <div className="p-3.5 rounded-xl bg-muted/40 border border-border grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                          <div>
                            <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                              Destination Type
                            </label>
                            <select
                              value={jobDestDraft.type}
                              onChange={(e) =>
                                setJobDestDraft((prev) => ({
                                  ...prev,
                                  type: e.target.value as NotesPublishDestinationType,
                                }))
                              }
                              className="w-full px-2.5 py-1.5 text-xs bg-background border border-border rounded-lg text-foreground"
                            >
                              <option value="docs">BetterDocs (docs)</option>
                              <option value="posts">Standard Posts (posts)</option>
                              <option value="pages">WordPress Pages (pages)</option>
                              <option value="custom">Custom Post Type (custom)</option>
                            </select>
                          </div>

                          {jobDestDraft.type === "docs" && (
                            <div>
                              <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                                Docs Base Slug
                              </label>
                              <input
                                type="text"
                                value={jobDestDraft.docsBaseSlug || "study-notes"}
                                onChange={(e) =>
                                  setJobDestDraft((prev) => ({
                                    ...prev,
                                    docsBaseSlug: e.target.value,
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 text-xs font-mono bg-background border border-border rounded-lg text-foreground"
                              />
                            </div>
                          )}

                          {jobDestDraft.type === "pages" && (
                            <div>
                              <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                                Parent Page ID (blank = auto)
                              </label>
                              <input
                                type="number"
                                value={jobDestDraft.parentPageId ?? ""}
                                onChange={(e) =>
                                  setJobDestDraft((prev) => ({
                                    ...prev,
                                    parentPageId: e.target.value ? Number(e.target.value) : null,
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 text-xs font-mono bg-background border border-border rounded-lg text-foreground"
                              />
                            </div>
                          )}

                          {jobDestDraft.type === "custom" && (
                            <>
                              <div>
                                <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                                  CPT REST Base
                                </label>
                                <input
                                  type="text"
                                  value={jobDestDraft.customPostType || ""}
                                  onChange={(e) =>
                                    setJobDestDraft((prev) => ({
                                      ...prev,
                                      customPostType: e.target.value,
                                    }))
                                  }
                                  placeholder="lesson_notes"
                                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-background border border-border rounded-lg text-foreground"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                                  Category Taxonomy
                                </label>
                                <input
                                  type="text"
                                  value={jobDestDraft.customCategoryTaxonomy || ""}
                                  onChange={(e) =>
                                    setJobDestDraft((prev) => ({
                                      ...prev,
                                      customCategoryTaxonomy: e.target.value,
                                    }))
                                  }
                                  placeholder="note_category"
                                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-background border border-border rounded-lg text-foreground"
                                />
                              </div>
                            </>
                          )}
                        </div>
                      )}

                      {/* Progress + Token Efficiency Metrics */}
                      <div className="space-y-2">
                        <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
                          <div
                            className="h-full bg-primary transition-all duration-300"
                            style={{ width: `${job.progress}%` }}
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground tabular-nums">
                          <span>
                            Progress: <strong className="text-foreground">{doneCount}/{job.results.length}</strong> ready
                            {errCount > 0 ? ` (${errCount} errors)` : ""}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            WordPress synced: <strong className="text-foreground">{wpPublishedCount}/{doneCount}</strong>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Tokens: <strong className="text-foreground">{formatNumber(job.totalPromptTokens)}</strong> in /{" "}
                            <strong className="text-foreground">{formatNumber(job.totalCandidatesTokens)}</strong> out
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Est. cost: <strong className="text-foreground">${(job.estimatedCost || 0).toFixed(4)}</strong>
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Units List */}
                    <div className="divide-y divide-border">
                      {job.results.map((u) => {
                        const unitDraftKey = `${job.id}:${u.unitId}:draft`;
                        const unitPublishKey = `${job.id}:${u.unitId}:publish`;
                        const isUnitBusy =
                          publishingUnitKey === unitDraftKey ||
                          publishingUnitKey === unitPublishKey ||
                          isPublishing;
                        const predictedPath = formatDestinationUnitUrl({
                          destination: effectiveJobDest,
                          urlBasePrefix: job.urlBasePrefix,
                          slug: u.slug,
                        });

                        return (
                          <div
                            key={u.unitId}
                            className="px-5 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-mono font-semibold text-foreground tabular-nums">
                                  {u.subStrandCode}
                                </span>
                                <span className="font-semibold text-foreground truncate">
                                  {u.title}
                                </span>
                                {u.subStrandCode === "0.0" && (
                                  <span className="px-2 py-0.5 text-[10px] font-semibold bg-primary/10 text-primary rounded border border-primary/20">
                                    Subject Hub
                                  </span>
                                )}
                                {u.status === "pending" && (
                                  <span className="inline-flex items-center gap-1 text-muted-foreground">
                                    <Clock className="w-3 h-3" /> Queued
                                  </span>
                                )}
                                {u.status === "processing" && (
                                  <span className="inline-flex items-center gap-1 text-primary font-medium">
                                    <Loader2 className="w-3 h-3 animate-spin" /> Generating...
                                  </span>
                                )}
                                {u.status === "done" && (
                                  <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                                    <Check className="w-3.5 h-3.5" /> Ready
                                  </span>
                                )}
                                {u.status === "error" && (
                                  <span className="inline-flex items-center gap-1 text-destructive font-medium">
                                    <XCircle className="w-3.5 h-3.5" /> Failed: {u.error}
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                                <span className="font-mono">{predictedPath}</span>
                                {typeof u.menuOrder === "number" && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>Order {u.menuOrder}</span>
                                  </>
                                )}
                                {u.wordCount && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{formatNumber(u.wordCount)} words</span>
                                  </>
                                )}
                                {typeof u.mediaCount === "number" && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{u.mediaCount} diagrams</span>
                                  </>
                                )}
                                {(u.hierarchyChain?.length || u.primaryCategory) && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>
                                      {u.hierarchyChain && u.hierarchyChain.length > 0
                                        ? u.hierarchyChain.join(" → ")
                                        : u.primaryCategory}
                                    </span>
                                  </>
                                )}
                                {u.seoScore && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>SEO {u.seoScore}%</span>
                                  </>
                                )}
                                {u.publishedUrl && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <a
                                      href={u.publishedUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-primary hover:underline inline-flex items-center gap-1"
                                    >
                                      View on {extractWpDomain(u.publishedUrl) || "WordPress"}
                                      <ExternalLink className="w-3 h-3" />
                                    </a>
                                  </>
                                )}
                              </div>
                            </div>

                            {u.status === "done" && (
                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setPreviewUnit({ job, unit: u })}
                                  className="px-3 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-lg border border-border flex items-center gap-1.5 whitespace-nowrap"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  Preview
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleOpenUnitInEditor(u)}
                                  className="px-3 py-1.5 text-xs font-semibold bg-primary/10 hover:bg-primary/20 text-primary rounded-lg border border-primary/20 flex items-center gap-1.5 whitespace-nowrap"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                  Review &amp; Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handlePublishSeriesToWp(job, "draft", [u.unitId])}
                                  disabled={isUnitBusy}
                                  className="px-2.5 py-1.5 text-xs font-medium bg-background hover:bg-muted text-foreground rounded-lg border border-border flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                                  title="Push this single lesson as a WordPress Draft with media & hierarchy"
                                >
                                  {publishingUnitKey === unitDraftKey ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Send className="w-3.5 h-3.5" />
                                  )}
                                  {u.wpPostId ? "Update Draft" : "WP Draft"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handlePublishSeriesToWp(job, "publish", [u.unitId])}
                                  disabled={isUnitBusy}
                                  className="px-2.5 py-1.5 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-lg flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                                  title="Publish this single lesson live to WordPress with media & hierarchy"
                                >
                                  {publishingUnitKey === unitPublishKey ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Globe className="w-3.5 h-3.5" />
                                  )}
                                  {u.wpPostId ? "Republish" : "Publish"}
                                </button>
                                {u.subStrandCode === "0.0" && u.wpPostId && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handlePublishSeriesToWp(
                                        job,
                                        u.publishedUrl &&
                                          !u.publishedUrl.includes("?p=") &&
                                          !u.publishedUrl.includes("&preview=true")
                                          ? "publish"
                                          : "draft",
                                        [u.unitId]
                                      )
                                    }
                                    disabled={isUnitBusy}
                                    className="px-2.5 py-1.5 text-xs font-semibold bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 rounded-lg border border-emerald-500/25 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                                    title="Rewrite & push live WordPress URLs for every sub-strand inside this 0.0 Subject Hub"
                                  >
                                    <RefreshCw className="w-3.5 h-3.5" />
                                    Re-sync Hub Links
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Preview Modal */}
      {previewUnit && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-border flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-2">
                  <span>{previewUnit.unit.primaryCategory}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">/{previewUnit.unit.slug}/</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{formatNumber(previewUnit.unit.wordCount)} words</span>
                </div>
                <h2 className="text-lg font-bold text-foreground mt-1">
                  {previewUnit.unit.title}
                </h2>
                {previewUnit.unit.metaDescription && (
                  <p className="text-xs text-muted-foreground mt-1">
                    {previewUnit.unit.metaDescription}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setPreviewUnit(null)}
                className="p-2 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground shrink-0"
                aria-label="Close preview"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {previewUnit.unit.mediaPlacements &&
                previewUnit.unit.mediaPlacements.length > 0 && (
                  <div className="border border-border rounded-xl p-4 bg-muted/30 space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                      SEO Media Placements ({previewUnit.unit.mediaPlacements.length})
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {previewUnit.unit.mediaPlacements.map((mp) => (
                        <div
                          key={mp.mediaId}
                          className="flex items-start gap-3 text-xs border border-border rounded-lg p-2.5 bg-card"
                        >
                          <img
                            src={mp.wpMediaUrl || mp.url}
                            alt={mp.altText}
                            referrerPolicy="no-referrer"
                            className="w-16 h-12 object-contain rounded border border-border bg-background shrink-0"
                          />
                          <div className="min-w-0 space-y-0.5">
                            <div className="font-mono font-semibold text-foreground truncate">
                              {mp.seoFileName}
                              {mp.isFeatured ? " (Featured)" : ""}
                            </div>
                            <div className="text-muted-foreground truncate">
                              Alt: {mp.altText}
                            </div>
                            <div className="text-muted-foreground truncate">
                              Caption: {mp.caption}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              {previewUnit.unit.flaggedNotes && previewUnit.unit.flaggedNotes.length > 0 && (
                <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-300 space-y-1">
                  <div className="font-semibold">Flagged Review Notes</div>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {previewUnit.unit.flaggedNotes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </div>
              )}

              <article
                className="notes-article-preview max-w-none text-sm leading-relaxed"
                dangerouslySetInnerHTML={{
                  __html: sanitizePreviewHtml(previewUnit.unit.contentHtml || ""),
                }}
              />
            </div>

            <div className="px-6 py-3.5 border-t border-border flex items-center justify-between gap-3 bg-muted/20">
              <div className="text-xs text-muted-foreground">
                Tags: {(previewUnit.unit.tags || []).join(", ") || "—"}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewUnit(null)}
                  className="px-4 py-2 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-xl border border-border"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = previewUnit.unit;
                    setPreviewUnit(null);
                    handleOpenUnitInEditor(target);
                  }}
                  className="px-4 py-2 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-xl"
                >
                  Open in Article Editor
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
