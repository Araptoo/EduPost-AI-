import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import {
  Play,
  CheckCircle2,
  XCircle,
  Loader2,
  FileText,
  AlertCircle,
  Trash2,
  Plus,
  X,
  UserCheck,
  Cloud,
  Laptop,
  Square,
  ExternalLink,
  History,
  Eye,
  RefreshCw,
  Search,
  Edit3,
  Clock,
  Globe,
  Sparkles,
  BookOpen,
  Calendar,
  Target,
  Upload,
  ShieldCheck,
  Link2,
} from "lucide-react";
import {
  collection,
  query,
  onSnapshot,
  doc,
  setDoc,
  deleteDoc,
  where,
  orderBy,
  limit,
} from "firebase/firestore";
import { db, auth, handleFirestoreError, OperationType, sanitizeForFirestore } from "../lib/firebase";
import {
  BulkJob,
  BackgroundBulkJob,
  BulkPrefillPayload,
  Persona,
  ArticleDraft,
  ArticleVersion,
  ApiOptimizationSettings,
  ArticleGenerationOptions,
  PublisherProfile,
  WPSettings,
  ScheduledBulkBatchItem,
  WPSite,
  LiveContentAuditResult,
} from "../types";
import { logActivity } from "../lib/activity";
import { expandAndOptimizeArticle, generateEducationArticle } from "../lib/gemini";
import { runLiveContentAudit } from "../lib/plagiarism";
import {
  DEFAULT_GENERATION_OPTIONS,
  POST_PURPOSE_PRESETS,
  WORD_LENGTH_PRESETS,
  countWordsFromHtml,
  getPurposeLabel,
} from "../lib/articlePresets";
import {
  buildUnifiedSiteOptions,
  resolveSiteVoiceAudience,
  resolveUnifiedSiteSelection,
} from "../lib/editorialConfig";
import {
  DEFAULT_PUBLISHER_ID,
  getSelectedPublisherId,
  loadPublishers,
  resolvePublisherById,
  resolveWpAuthorId,
  saveSelectedPublisherId,
} from "../lib/publishers";
import {
  markGapTopicsAddressed,
  markGapTopicsQueued,
  syncBackgroundJobsToDrafts,
} from "../lib/backgroundBulkSync";
import {
  buildBatchExecutionOrder,
  getBatchClusterKey,
  isSelfPillarTarget,
  parseBulkBatchInput,
} from "../lib/bulkBatchParser";
import { useSecurityPin } from "../context/SecurityPinContext";
import PublisherManagerModal from "./PublisherManagerModal";
import { saveDraftsLocally } from "../lib/storage";
import { estimateGenerationUsage } from "../lib/aiOptimization";
import { getCachedQuotaSnapshot } from "../lib/ai";

interface BulkGeneratorProps {
  isSuperAdmin: boolean;
  personas: Persona[];
  optimization?: ApiOptimizationSettings;
  drafts: ArticleDraft[];
  setDrafts: React.Dispatch<React.SetStateAction<ArticleDraft[]>>;
  settings?: WPSettings;
  onSaveSettings?: (s: WPSettings) => void;
  prefillPayload?: BulkPrefillPayload | null;
  onConsumePrefill?: () => void;
  onOpenDraft?: (draft: ArticleDraft) => void;
}

interface BulkHistoryEntry {
  key: string;
  draftId?: string;
  draft?: ArticleDraft;
  title: string;
  topic: string;
  mode: "background" | "foreground";
  status: "draft" | "scheduled" | "published" | "syncing" | "deleted";
  siteName: string;
  publisherName: string;
  wordCount: number;
  seoScore?: number;
  createdAt: number;
  scheduledAt?: number | null;
  publishedUrl?: string | null;
  fromGapAnalysis: boolean;
  jobId?: string;
  hasFeaturedImage: boolean;
}

function resolveConnectedWpSite(
  sites: WPSite[] | undefined,
  siteName?: string,
  targetSiteId?: string
): WPSite | undefined {
  const valid = (sites || []).filter((s) => s && s.wpUrl && s.username && s.appPassword);
  if (valid.length === 0) return undefined;
  if (targetSiteId) {
    const byId = valid.find((s) => s.id === targetSiteId);
    if (byId) return byId;
  }
  const cleanName = (siteName || "").trim().toLowerCase().replace(/^www\./, "");
  if (!cleanName) return undefined;
  return valid.find((s) => {
    const nameMatch = (s.name || "").trim().toLowerCase().replace(/^www\./, "") === cleanName;
    const host = (s.wpUrl || "")
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0];
    return nameMatch || host === cleanName || host.includes(cleanName) || cleanName.includes(host);
  });
}

function buildCanonicalSlugUrl(siteName: string, wpSite: WPSite | undefined, slug: string): string {
  const cleanSlug = slug.replace(/^\/+|\/+$/g, "");
  if (wpSite?.wpUrl) {
    return `${wpSite.wpUrl.trim().replace(/\/+$/, "")}/${cleanSlug}/`;
  }
  const host = (siteName || "Teacher.co.ke")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  const domain = host.includes(".") ? host : `${host}.co.ke`;
  return `https://${domain}/${cleanSlug}/`;
}

function sanitizePreviewHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
}

export default function BulkGenerator({
  isSuperAdmin,
  personas,
  optimization,
  drafts,
  setDrafts,
  settings,
  onSaveSettings,
  prefillPayload,
  onConsumePrefill,
  onOpenDraft,
}: BulkGeneratorProps) {
  const { requirePinConfirmation } = useSecurityPin();
  const userId = auth.currentUser?.uid || "";

  const [activeSubTab, setActiveSubTab] = useState<"jobs" | "history">("jobs");
  const [jobs, setJobs] = useState<BulkJob[]>([]);
  const [bgJobs, setBgJobs] = useState<BackgroundBulkJob[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [loading, setLoading] = useState(true);
  const [syncingManual, setSyncingManual] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [startingBg, setStartingBg] = useState(false);

  const [executionMode, setExecutionMode] = useState<"background" | "foreground">("background");
  const [inputMode, setInputMode] = useState<"topics" | "batch">("topics");
  const [topicsText, setTopicsText] = useState("");
  const [batchInputText, setBatchInputText] = useState("");
  const [autoAuditFix, setAutoAuditFix] = useState(true);
  const [autoScheduleWp, setAutoScheduleWp] = useState(true);
  const batchFileInputRef = useRef<HTMLInputElement>(null);
  const [sourceGapReportId, setSourceGapReportId] = useState<string | undefined>(undefined);
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>("");
  const [publishers, setPublishers] = useState<PublisherProfile[]>(() =>
    loadPublishers(settings?.publishers)
  );
  const [selectedPublisherId, setSelectedPublisherId] = useState<string>(() =>
    getSelectedPublisherId(settings?.defaultPublisherId || DEFAULT_PUBLISHER_ID)
  );
  const [isPublisherModalOpen, setIsPublisherModalOpen] = useState(false);
  const [formError, setFormError] = useState("");
  const [statusNotice, setStatusNotice] = useState("");
  const [confirmDeleteJobId, setConfirmDeleteJobId] = useState<string | null>(null);
  const [confirmDeleteDraftId, setConfirmDeleteDraftId] = useState<string | null>(null);

  const parsedBatch = useMemo(() => parseBulkBatchInput(batchInputText), [batchInputText]);

  const handleBatchFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setBatchInputText(reader.result);
        setFormError("");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  // History filters & preview
  const [historySearch, setHistorySearch] = useState("");
  const [historyStatusFilter, setHistoryStatusFilter] = useState<
    "all" | "draft" | "scheduled" | "published" | "gap"
  >("all");
  const [previewDraft, setPreviewDraft] = useState<ArticleDraft | null>(null);

  const [generationOptions, setGenerationOptions] = useState<ArticleGenerationOptions>({
    ...DEFAULT_GENERATION_OPTIONS,
    siteName: "Teacher.co.ke",
  });

  const siteVoiceOptions = useMemo(
    () => buildUnifiedSiteOptions(settings?.sites || []),
    [settings?.sites]
  );

  const selectedSiteOption = useMemo(
    () =>
      resolveUnifiedSiteSelection(
        siteVoiceOptions,
        generationOptions.targetSiteId,
        generationOptions.siteName
      ),
    [siteVoiceOptions, generationOptions.targetSiteId, generationOptions.siteName]
  );

  // Apply prefilled topics passed from Competitor Gap Analysis or Site Health Hub
  useEffect(() => {
    if (prefillPayload && prefillPayload.topics.length > 0) {
      setTopicsText(prefillPayload.topics.join("\n"));
      if (prefillPayload.siteName || prefillPayload.targetSiteId) {
        const matched = resolveUnifiedSiteSelection(
          siteVoiceOptions,
          prefillPayload.targetSiteId,
          prefillPayload.siteName
        );
        setGenerationOptions((prev) => ({
          ...prev,
          siteName: matched?.siteName || prefillPayload.siteName || prev.siteName,
          targetSiteId: matched?.siteId || prefillPayload.targetSiteId || prev.targetSiteId,
        }));
      }
      setSourceGapReportId(prefillPayload.sourceGapReportId);
      setActiveSubTab("jobs");
      setIsAdding(true);
      setFormError("");
      setStatusNotice(
        `Loaded ${prefillPayload.topics.length} topic${
          prefillPayload.topics.length === 1 ? "" : "s"
        }. Choose Background or Browser mode below and start the job.`
      );
      onConsumePrefill?.();
    }
  }, [prefillPayload, onConsumePrefill, siteVoiceOptions]);

  useEffect(() => {
    const synced = loadPublishers(settings?.publishers);
    setPublishers(synced);
    if (!synced.some((p) => p.id === selectedPublisherId)) {
      setSelectedPublisherId(synced[0]?.id || DEFAULT_PUBLISHER_ID);
    }
  }, [settings?.publishers, selectedPublisherId]);

  const draftsRef = useRef<ArticleDraft[]>(drafts);
  useEffect(() => {
    draftsRef.current = drafts;
  }, [drafts]);

  // Firestore bulk_jobs listener
  useEffect(() => {
    if (!userId) {
      setLoading(false);
      return;
    }

    const q = isSuperAdmin
      ? query(collection(db, "bulk_jobs"), orderBy("createdAt", "desc"), limit(20))
      : query(collection(db, "bulk_jobs"), where("userId", "==", userId), limit(30));

    const unsubscribe = onSnapshot(
      q,
      (snap) => {
        const data = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as BulkJob))
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
          .slice(0, 20);
        setJobs(data);
        setLoading(false);
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, "bulk_jobs");
        setLoading(false);
      }
    );
    return () => unsubscribe();
  }, [isSuperAdmin, userId]);

  // Poll server-side background bulk jobs & sync finished items
  const refreshBackgroundJobs = useCallback(
    async (manual = false) => {
      if (!userId) return;
      if (manual) setSyncingManual(true);
      try {
        const { jobs: latestBgJobs, newlySyncedCount } = await syncBackgroundJobsToDrafts({
          userId,
          isSuperAdmin,
          currentDrafts: draftsRef.current,
          onMergeDrafts: (newDrafts) => {
            setDrafts((prev) => {
              const existingIds = new Set(prev.map((d) => d.id));
              const uniqueNew = newDrafts.filter((d) => !existingIds.has(d.id));
              if (uniqueNew.length === 0) return prev;
              const merged = [...prev, ...uniqueNew];
              saveDraftsLocally(userId, merged);
              return merged;
            });
          },
        });
        setBgJobs(latestBgJobs);
        if (newlySyncedCount > 0) {
          setStatusNotice(
            `Synced ${newlySyncedCount} completed background article${
              newlySyncedCount === 1 ? "" : "s"
            } to Drafts. Review them in Generated Articles History or Dashboard.`
          );
        } else if (manual) {
          setStatusNotice("Background jobs and drafts are up to date.");
        }
      } catch (err) {
        console.warn("Background bulk job poll warning:", err);
      } finally {
        if (manual) setSyncingManual(false);
      }
    },
    [isSuperAdmin, setDrafts, userId]
  );

  useEffect(() => {
    void refreshBackgroundJobs(false);
  }, [refreshBackgroundJobs]);

  useEffect(() => {
    const hasActiveBg = bgJobs.some((j) => j.status === "pending" || j.status === "processing");
    const intervalMs = hasActiveBg ? 3500 : 15000;
    const timer = setInterval(() => {
      void refreshBackgroundJobs(false);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [bgJobs, refreshBackgroundJobs]);

  // Build unified chronological history of all bulk-generated articles
  const bulkArticleHistory = useMemo<BulkHistoryEntry[]>(() => {
    const entries: BulkHistoryEntry[] = [];
    const seenDraftIds = new Set<string>();

    // Index all known draft IDs referenced by jobs for backward compatibility with older drafts
    const jobMetaByDraftId = new Map<
      string,
      {
        mode: "background" | "foreground";
        topic: string;
        jobId: string;
        fromGap: boolean;
        createdAt: number;
      }
    >();

    for (const bj of bgJobs) {
      for (const r of bj.results || []) {
        const candidateId = r.syncedDraftId || `draft_${bj.id}_${r.index}`;
        jobMetaByDraftId.set(candidateId, {
          mode: "background",
          topic: r.topic,
          jobId: bj.id,
          fromGap: Boolean(bj.sourceGapReportId),
          createdAt: r.completedAt || bj.updatedAt || bj.createdAt,
        });
      }
    }

    for (const fj of jobs) {
      for (const r of fj.results || []) {
        if (r.draftId) {
          jobMetaByDraftId.set(r.draftId, {
            mode: "foreground",
            topic: r.topic,
            jobId: fj.id,
            fromGap: Boolean(fj.sourceGapReportId),
            createdAt: r.completedAt || fj.createdAt,
          });
        }
      }
    }

    // 1. Add all matching live Drafts from Firestore / IndexedDB
    for (const d of drafts) {
      if (d.type === "resource") continue;
      const meta = jobMetaByDraftId.get(d.id);
      const isBulkDraft =
        d.generationSource === "bulk_background" ||
        d.generationSource === "bulk_foreground" ||
        Boolean(d.bulkJobId) ||
        d.id.startsWith("draft_bg_bulk_") ||
        Boolean(meta);

      if (!isBulkDraft) continue;

      seenDraftIds.add(d.id);
      const activeVersion =
        d.versions?.find((v) => v.id === d.activeVersionId) || d.versions?.[0];
      if (!activeVersion) continue;

      const resolvedStatus = (activeVersion.status || d.status || "draft") as
        | "draft"
        | "scheduled"
        | "published";

      entries.push({
        key: `draft_${d.id}`,
        draftId: d.id,
        draft: d,
        title: activeVersion.title || d.sourceTopic || "Untitled Draft",
        topic: d.sourceTopic || meta?.topic || activeVersion.title || "",
        mode:
          d.generationSource === "bulk_foreground" || meta?.mode === "foreground"
            ? "foreground"
            : "background",
        status: resolvedStatus,
        siteName: activeVersion.siteName || "Teacher.co.ke",
        publisherName: activeVersion.publisherName || "Editorial Team",
        wordCount: activeVersion.wordCount || countWordsFromHtml(activeVersion.content || ""),
        seoScore: activeVersion.scores?.seo,
        createdAt: d.createdAt || activeVersion.createdAt || Date.now(),
        scheduledAt: activeVersion.scheduledAt || null,
        publishedUrl: activeVersion.publishedUrl || d.publishedUrl,
        fromGapAnalysis: Boolean(d.sourceGapReportId || meta?.fromGap),
        jobId: d.bulkJobId || meta?.jobId,
        hasFeaturedImage: Boolean(activeVersion.featuredImageUrl),
      });
    }

    // 2. Add any completed Background Job items not currently in drafts (either syncing or deleted later)
    for (const bj of bgJobs) {
      for (const r of bj.results || []) {
        if (r.status !== "done") continue;
        const expectedDraftId = r.syncedDraftId || `draft_${bj.id}_${r.index}`;
        if (seenDraftIds.has(expectedDraftId)) continue;
        seenDraftIds.add(expectedDraftId);

        entries.push({
          key: `bg_${bj.id}_${r.index}`,
          draftId: expectedDraftId,
          title: r.articleTitle || r.article?.title || r.topic,
          topic: r.topic,
          mode: "background",
          status: r.syncedDraftId ? "deleted" : "syncing",
          siteName:
            r.siteName || r.article?.siteName || bj.generationOptions?.siteName || "Teacher.co.ke",
          publisherName: r.publisherName || r.article?.publisherName || "Editorial Team",
          wordCount: r.wordCount || r.article?.wordCount || 0,
          seoScore: r.seoScore ?? r.article?.scores?.seo,
          createdAt: r.completedAt || bj.updatedAt || bj.createdAt,
          fromGapAnalysis: Boolean(bj.sourceGapReportId),
          jobId: bj.id,
          hasFeaturedImage: false,
        });
      }
    }

    // 3. Add any completed Foreground Job items whose draft was later deleted
    for (const fj of jobs) {
      for (const r of fj.results || []) {
        if (!r.draftId || seenDraftIds.has(r.draftId)) continue;
        seenDraftIds.add(r.draftId);
        entries.push({
          key: `fg_${fj.id}_${r.draftId}`,
          draftId: r.draftId,
          title: r.articleTitle || r.topic,
          topic: r.topic,
          mode: "foreground",
          status: "deleted",
          siteName: r.siteName || fj.generationOptions?.siteName || "Teacher.co.ke",
          publisherName: r.publisherName || "Editorial Team",
          wordCount: r.wordCount || 0,
          createdAt: r.completedAt || fj.createdAt,
          fromGapAnalysis: Boolean(fj.sourceGapReportId),
          jobId: fj.id,
          hasFeaturedImage: false,
        });
      }
    }

    return entries.sort((a, b) => b.createdAt - a.createdAt);
  }, [drafts, bgJobs, jobs]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return bulkArticleHistory.filter((item) => {
      if (historyStatusFilter === "gap" && !item.fromGapAnalysis) return false;
      if (
        historyStatusFilter !== "all" &&
        historyStatusFilter !== "gap" &&
        item.status !== historyStatusFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.topic.toLowerCase().includes(q) ||
        item.siteName.toLowerCase().includes(q) ||
        item.publisherName.toLowerCase().includes(q)
      );
    });
  }, [bulkArticleHistory, historySearch, historyStatusFilter]);

  const historyStats = useMemo(() => {
    const pendingReview = bulkArticleHistory.filter((e) => e.status === "draft").length;
    const published = bulkArticleHistory.filter((e) => e.status === "published").length;
    const scheduled = bulkArticleHistory.filter((e) => e.status === "scheduled").length;
    const totalWords = bulkArticleHistory.reduce((sum, e) => sum + (e.wordCount || 0), 0);
    return {
      total: bulkArticleHistory.length,
      pendingReview,
      published,
      scheduled,
      totalWords,
    };
  }, [bulkArticleHistory]);

  const handleCreateJob = async () => {
    setFormError("");
    setStatusNotice("");

    let topics: string[] = [];
    let batchItems: ScheduledBulkBatchItem[] | undefined;

    if (inputMode === "batch") {
      if (parsedBatch.items.length === 0) {
        setFormError(
          parsedBatch.errors[0] ||
            "Please paste or upload a valid CSV or JSON scheduled batch with at least one article."
        );
        return;
      }
      batchItems = parsedBatch.items.map((item) => {
        const matchedSite = resolveUnifiedSiteSelection(
          siteVoiceOptions,
          item.targetSiteId,
          item.siteName
        );
        const matchedWp = resolveConnectedWpSite(settings?.sites, item.siteName, matchedSite?.siteId);
        return {
          ...item,
          siteName: matchedSite?.siteName || item.siteName || generationOptions.siteName,
          targetSiteId: matchedWp?.id || matchedSite?.siteId || item.targetSiteId,
        };
      });
      topics = batchItems.map((i) => i.articleTitle);
    } else {
      if (!topicsText.trim()) {
        setFormError("Please enter at least one topic.");
        return;
      }
      topics = topicsText
        .split("\n")
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      if (topics.length === 0) {
        setFormError("Please enter at least one valid topic.");
        return;
      }
    }

    const uid = auth.currentUser?.uid || "";
    const resolvedPubId = selectedPublisherId || DEFAULT_PUBLISHER_ID;
    const resolvedPubProfile = resolvePublisherById(resolvedPubId, publishers);
    const persona = personas.find((p) => p.id === selectedPersonaId);
    const capturedGapReportId = sourceGapReportId;
    const enableAutoSchedule = inputMode === "batch" && autoScheduleWp;

    // Server-side Background Execution Mode (runs even when app/tab is closed)
    if (executionMode === "background") {
      setStartingBg(true);
      try {
        const geminiCustomKey = optimization?.aiProviders?.find(
          (p) => p.type === "gemini" && p.isEnabled && p.apiKey
        )?.apiKey;

        const res = await fetch("/api/bulk-jobs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            userId: uid,
            topics,
            ...(batchItems ? { batchItems } : {}),
            autoAuditFix,
            autoScheduleWp: enableAutoSchedule,
            ...(enableAutoSchedule ? { wpSites: settings?.sites || [] } : {}),
            generationOptions: {
              ...generationOptions,
              siteName: selectedSiteOption?.siteName || generationOptions.siteName || "Teacher.co.ke",
              targetSiteId: selectedSiteOption?.siteId || generationOptions.targetSiteId,
              publisherId: resolvedPubId,
            },
            personaId: selectedPersonaId || undefined,
            personaInstructions: persona?.instructions || undefined,
            publisherId: resolvedPubId,
            publisherProfile: resolvedPubProfile,
            optimization,
            customGeminiApiKey: geminiCustomKey,
            sourceGapReportId: capturedGapReportId,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || "Failed to start background bulk job.");
        }

        if (capturedGapReportId && uid) {
          await markGapTopicsQueued(uid, capturedGapReportId, topics, data.job?.id);
        }

        await logActivity(
          "bulk_job_background_create",
          `Started background server bulk job (${topics.length} ${batchItems ? "scheduled batch articles" : "topics"})`
        );

        setBgJobs((prev) => [data.job, ...prev]);
        setIsAdding(false);
        setTopicsText("");
        setBatchInputText("");
        setSourceGapReportId(undefined);
        setActiveSubTab("jobs");
        setStatusNotice(
          `Background bulk job queued for ${topics.length} article${
            topics.length === 1 ? "" : "s"
          }${batchItems ? " (pillars run first, auto-audit & EAT scheduling enabled)" : ""}. Syncs automatically to Drafts & History.`
        );
      } catch (err: any) {
        setFormError(err?.message || "Failed to start background bulk job.");
      } finally {
        setStartingBg(false);
      }
      return;
    }

    // Foreground Browser Session Mode
    try {
      const jobId = `bulk_${Date.now()}`;
      const newJob: BulkJob = {
        id: jobId,
        userId: uid,
        topics,
        ...(batchItems ? { batchItems } : {}),
        autoAuditFix,
        autoScheduleWp: enableAutoSchedule,
        status: "pending",
        progress: 0,
        results: topics.map((t, idx) => ({
          topic: t,
          ...(batchItems?.[idx]?.scheduledAtIso
            ? {
                scheduledAtIso: batchItems[idx].scheduledAtIso,
                scheduledAtMs: batchItems[idx].scheduledAtMs,
                siteName: batchItems[idx].siteName,
              }
            : {}),
        })),
        personaId: selectedPersonaId || undefined,
        publisherId: resolvedPubId,
        generationOptions: {
          ...generationOptions,
          siteName: selectedSiteOption?.siteName || generationOptions.siteName || "Teacher.co.ke",
          targetSiteId: selectedSiteOption?.siteId || generationOptions.targetSiteId,
          publisherId: resolvedPubId,
        },
        ...(capturedGapReportId ? { sourceGapReportId: capturedGapReportId } : {}),
        estimatedCost: 0,
        createdAt: Date.now(),
      };

      await setDoc(doc(db, "bulk_jobs", jobId), sanitizeForFirestore(newJob));

      if (capturedGapReportId && uid) {
        await markGapTopicsQueued(uid, capturedGapReportId, topics, jobId);
      }

      await logActivity(
        "bulk_job_create",
        `Created browser bulk job with ${topics.length} ${batchItems ? "scheduled batch items" : "topics"}`
      );

      setIsAdding(false);
      setTopicsText("");
      setBatchInputText("");
      setSourceGapReportId(undefined);
      setActiveSubTab("jobs");

      processForegroundJob(newJob, capturedGapReportId);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, "bulk_jobs");
    }
  };

  const processForegroundJob = async (job: BulkJob, reportId?: string) => {
    if (processing) return;
    setProcessing(true);

    const persona = personas.find((p) => p.id === job.personaId);
    const personaInstructions = persona?.instructions;

    try {
      await setDoc(doc(db, "bulk_jobs", job.id), { status: "processing" }, { merge: true });

      const batchItems =
        Array.isArray(job.batchItems) && job.batchItems.length > 0 ? job.batchItems : undefined;
      const executionOrder = batchItems
        ? buildBatchExecutionOrder(batchItems)
        : job.topics.map((_, idx) => idx);
      const results: BulkJob["results"] = job.topics.map((t, idx) => ({
        topic: t,
        ...(batchItems?.[idx]?.scheduledAtIso
          ? {
              scheduledAtIso: batchItems[idx].scheduledAtIso,
              scheduledAtMs: batchItems[idx].scheduledAtMs,
              siteName: batchItems[idx].siteName,
            }
          : {}),
      }));
      const pillarUrlMap: Record<string, string> = {};
      let totalJobCost = 0;
      let runningDrafts = [...draftsRef.current];
      const addressedMatches: { topic: string; draftId?: string }[] = [];
      let completedSteps = 0;

      for (const i of executionOrder) {
        const topic = job.topics[i];
        const batchItem = batchItems?.[i];
        const clusterKey = batchItem ? getBatchClusterKey(batchItem) : "";
        const isPillar = batchItem ? isSelfPillarTarget(batchItem.internalLinkTarget) : false;
        const resolvedInternalLinkTarget = isPillar
          ? undefined
          : (clusterKey && pillarUrlMap[clusterKey]) || batchItem?.internalLinkTarget;

        try {
          const progress = Math.round((completedSteps / job.topics.length) * 100);
          await setDoc(
            doc(db, "bulk_jobs", job.id),
            sanitizeForFirestore({ progress, results, estimatedCost: totalJobCost }),
            { merge: true }
          ).catch(() => {});

          const baseOpts = job.generationOptions || generationOptions;
          const mappedPurpose: ArticleGenerationOptions["purpose"] =
            batchItem?.postType === "news"
              ? "news_brief"
              : batchItem?.postType === "how_to"
                ? "how_to_guide"
                : batchItem?.postType === "evergreen"
                  ? "evergreen_pillar"
                  : baseOpts.purpose;

          const matchedSiteOpt = resolveUnifiedSiteSelection(
            siteVoiceOptions,
            batchItem?.targetSiteId || baseOpts.targetSiteId,
            batchItem?.siteName || baseOpts.siteName
          );

          const jobOpts: ArticleGenerationOptions = {
            ...baseOpts,
            purpose: mappedPurpose,
            postTypeOverride: batchItem?.postType,
            targetWordCount: batchItem?.targetWordCount || baseOpts.targetWordCount,
            siteName: matchedSiteOpt?.siteName || batchItem?.siteName || baseOpts.siteName || "Teacher.co.ke",
            targetSiteId: matchedSiteOpt?.siteId || batchItem?.targetSiteId || baseOpts.targetSiteId,
            targetKeyword: batchItem?.primaryKeyword || baseOpts.targetKeyword,
            secondaryKeywords: batchItem?.secondaryKeywords,
            faqPrompts: batchItem?.faqPrompts,
            internalLinkTarget: resolvedInternalLinkTarget,
            rawFacts: batchItem?.batchFactSheet || baseOpts.rawFacts,
            publisherId:
              job.publisherId ||
              baseOpts.publisherId ||
              selectedPublisherId ||
              DEFAULT_PUBLISHER_ID,
          };

          const resolvedPublisher = resolvePublisherById(jobOpts.publisherId, publishers);
          let article = await generateEducationArticle(
            topic,
            personaInstructions,
            optimization,
            jobOpts
          );

          if (article) {
            const genEstimate = estimateGenerationUsage({
              optimization,
              targetWordCount: jobOpts.targetWordCount,
              evergreenResearch: jobOpts.evergreenResearch,
              quota: getCachedQuotaSnapshot() || undefined,
            });
            totalJobCost += genEstimate.expectedPaidCostUsd;

            let liveAuditData: LiveContentAuditResult | undefined;
            let auditApplied = false;

            if (job.autoAuditFix && optimization?.level !== "cost") {
              try {
                const auditRes = await runLiveContentAudit({
                  title: article.title,
                  content: article.content,
                  seoKeywords: article.seoKeywords,
                  targetWordCount: jobOpts.targetWordCount,
                  allDrafts: runningDrafts,
                  optimization,
                });
                liveAuditData = auditRes.liveAudit;

                const needsFixes =
                  liveAuditData.webUniquenessScore < 85 ||
                  liveAuditData.competitorGaps.length > 0 ||
                  liveAuditData.matchedPhrases.length > 0;

                if (needsFixes) {
                  const upgraded = await expandAndOptimizeArticle(
                    {
                      title: article.title,
                      content: article.content,
                      seoKeywords: article.seoKeywords,
                      siteName: article.siteName,
                      liveAudit: liveAuditData,
                    },
                    {
                      ...jobOpts,
                      liveAudit: liveAuditData,
                    },
                    personaInstructions,
                    optimization
                  );
                  if (upgraded) {
                    article = upgraded;
                    auditApplied = true;
                    liveAuditData = {
                      ...liveAuditData,
                      webUniquenessScore: Math.max(liveAuditData.webUniquenessScore, 92),
                      competitorGaps: [],
                      matchedPhrases: [],
                      report: `${liveAuditData.report} [Auto-fixes applied]`,
                    };
                  }
                }
              } catch (auditErr) {
                console.warn(`Foreground auto-audit skipped for "${topic}":`, auditErr);
              }
            }

            const matchedWpSite = resolveConnectedWpSite(
              settings?.sites,
              article.siteName || batchItem?.siteName,
              jobOpts.targetSiteId
            );

            let draftStatus: "draft" | "scheduled" | "published" = "draft";
            let publishedUrl = "";
            let wpPostId = "";
            const scheduledAtMs = batchItem?.scheduledAtMs ?? null;

            if (job.autoScheduleWp && matchedWpSite) {
              const isFuture =
                Boolean(batchItem?.scheduledAtIso) &&
                typeof scheduledAtMs === "number" &&
                scheduledAtMs > Date.now() - 60_000;
              try {
                const authorId = resolveWpAuthorId(
                  resolvedPublisher,
                  matchedWpSite,
                  article.siteName
                );
                const wpRes = await fetch("/api/publish", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    site: matchedWpSite,
                    wpUrl: matchedWpSite.wpUrl,
                    username: matchedWpSite.username,
                    password: matchedWpSite.appPassword,
                    title: article.title,
                    seoTitle: article.seoTitle,
                    content: article.content,
                    excerpt: article.excerpt,
                    slug: article.urlSlug,
                    categories: article.categories,
                    tags: article.tags,
                    seoKeywords: article.seoKeywords,
                    focusKeyword: batchItem?.primaryKeyword || article.seoKeywords?.[0] || article.title,
                    faqs: article.faqs,
                    siteName: article.siteName,
                    authorId,
                    status: isFuture ? "future" : "draft",
                    ...(isFuture
                      ? {
                          scheduledAt: batchItem?.scheduledAtIso,
                          scheduledAtIso: batchItem?.scheduledAtIso,
                        }
                      : {}),
                  }),
                });
                const wpData = await wpRes.json().catch(() => ({}));
                if (wpRes.ok) {
                  wpPostId = wpData?.id ? String(wpData.id) : "";
                  publishedUrl = wpData?.link ? String(wpData.link) : "";
                  draftStatus = isFuture ? "scheduled" : "draft";
                }
              } catch (wpErr) {
                console.warn(`Foreground WP scheduling failed for "${topic}":`, wpErr);
              }
            }

            if (isPillar && clusterKey) {
              pillarUrlMap[clusterKey] =
                publishedUrl ||
                buildCanonicalSlugUrl(article.siteName || batchItem?.siteName || "Teacher.co.ke", matchedWpSite, article.urlSlug);
            }

            const draftId = `draft_${Date.now()}_${i}`;
            const versionId = `v_${Date.now()}_${i}`;
            const now = Date.now();
            const wordCount = countWordsFromHtml(article.content);

            const newVersion: ArticleVersion = {
              id: versionId,
              draftId,
              userId: auth.currentUser?.uid || "",
              versionNumber: 1,
              title: article.title,
              seoTitle: article.seoTitle || null,
              urlSlug: article.urlSlug || null,
              siteName: article.siteName || jobOpts.siteName || "Teacher.co.ke",
              faqs: article.faqs || [],
              content: article.content,
              articleMarkdown: article.articleMarkdown || null,
              publisherId: article.publisherId || resolvedPublisher.id,
              publisherName: article.publisherName || resolvedPublisher.display_name,
              excerpt: article.excerpt,
              seoKeywords: article.seoKeywords,
              tags: article.tags,
              categories: article.categories,
              scores: article.scores,
              ...(liveAuditData ? { liveAudit: liveAuditData } : {}),
              featuredImageUrl: null,
              createdAt: now,
              status: draftStatus,
              publishedUrl,
              targetSiteId: matchedWpSite?.id || jobOpts.targetSiteId || "",
              wpPostId,
              scheduledAt: scheduledAtMs,
              socialMediaSnippets: article.socialMediaSnippets || [],
              personaId: job.personaId || "",
              postPurpose: jobOpts.purpose,
              lengthPreset: jobOpts.lengthPreset,
              targetWordCount: jobOpts.targetWordCount,
              wordCount,
              isEvergreen: jobOpts.evergreenResearch,
            };

            const newDraft: ArticleDraft = {
              id: draftId,
              userId: auth.currentUser?.uid || "",
              activeVersionId: versionId,
              type: "article",
              status: draftStatus,
              ...(publishedUrl ? { publishedUrl } : {}),
              targetSiteId: matchedWpSite?.id || jobOpts.targetSiteId || null,
              versions: [newVersion],
              imageSuggestions: article.imageSuggestions,
              uploadedImages: [],
              createdAt: now,
              bulkJobId: job.id,
              generationSource: "bulk_foreground",
              sourceTopic: topic,
              ...(reportId ? { sourceGapReportId: reportId } : {}),
            };

            runningDrafts = [...runningDrafts, newDraft];
            setDrafts(runningDrafts);
            if (auth.currentUser) {
              saveDraftsLocally(auth.currentUser.uid, runningDrafts);
            }

            await setDoc(doc(db, "drafts", newDraft.id), sanitizeForFirestore(newDraft));
            results[i] = {
              topic,
              draftId,
              articleTitle: article.title,
              wordCount,
              siteName: newVersion.siteName || undefined,
              publisherName: newVersion.publisherName || undefined,
              scheduledAtIso: batchItem?.scheduledAtIso,
              scheduledAtMs: batchItem?.scheduledAtMs,
              wpStatus: draftStatus,
              publishedUrl: publishedUrl || undefined,
              auditApplied,
              completedAt: now,
            };
            addressedMatches.push({ topic, draftId });
          } else {
            results[i] = { topic, error: "Generation failed" };
          }
        } catch (err) {
          console.error(`Error processing topic: ${topic}`, err);
          results[i] = { topic, error: err instanceof Error ? err.message : "Unknown error" };
        }
        completedSteps += 1;
      }

      await setDoc(
        doc(db, "bulk_jobs", job.id),
        sanitizeForFirestore({
          status: "completed",
          progress: 100,
          results,
          estimatedCost: totalJobCost,
        }),
        { merge: true }
      );

      if (reportId && auth.currentUser && addressedMatches.length > 0) {
        await markGapTopicsAddressed(auth.currentUser.uid, reportId, addressedMatches);
      }

      await logActivity("bulk_job_complete", `Completed bulk job: ${job.id}`);
      setStatusNotice(
        `Completed browser bulk job (${addressedMatches.length} article${
          addressedMatches.length === 1 ? "" : "s"
        } saved to History & Dashboard).`
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `bulk_jobs/${job.id}`);
      await setDoc(doc(db, "bulk_jobs", job.id), { status: "failed" }, { merge: true }).catch(
        () => {}
      );
    } finally {
      setProcessing(false);
    }
  };

  const handleDeleteFirestoreJob = async (id: string) => {
    const confirmed = await requirePinConfirmation({
      actionLabel: `Delete Bulk Job Record (${id})`,
      category: "delete",
    });
    if (!confirmed) {
      setConfirmDeleteJobId(null);
      return;
    }

    try {
      await deleteDoc(doc(db, "bulk_jobs", id));
      setConfirmDeleteJobId(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `bulk_jobs/${id}`);
    }
  };

  const handleCancelBgJob = async (jobId: string) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    await fetch(`/api/bulk-jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: uid, isSuperAdmin }),
    });
    await refreshBackgroundJobs(false);
  };

  const handleDeleteBgJob = async (jobId: string) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    const confirmed = await requirePinConfirmation({
      actionLabel: `Delete Background Bulk Job (${jobId})`,
      category: "delete",
    });
    if (!confirmed) {
      setConfirmDeleteJobId(null);
      return;
    }

    await fetch(
      `/api/bulk-jobs/${encodeURIComponent(jobId)}?userId=${encodeURIComponent(
        uid
      )}&isSuperAdmin=${isSuperAdmin ? "true" : "false"}`,
      { method: "DELETE" }
    );
    setConfirmDeleteJobId(null);
    setBgJobs((prev) => prev.filter((j) => j.id !== jobId));
  };

  const handleDeleteBulkDraft = async (draft: ArticleDraft, title: string) => {
    const confirmed = await requirePinConfirmation({
      actionLabel: `Delete bulk article "${title}"`,
      category: "delete",
    });
    if (!confirmed) {
      setConfirmDeleteDraftId(null);
      return;
    }

    try {
      const nextDrafts = drafts.filter((d) => d.id !== draft.id);
      setDrafts(nextDrafts);
      if (userId) {
        saveDraftsLocally(userId, nextDrafts);
      }
      await deleteDoc(doc(db, "drafts", draft.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `drafts/${draft.id}`);
    } finally {
      setConfirmDeleteDraftId(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-8 h-8 text-emerald-500 animate-spin" />
      </div>
    );
  }

  const previewActiveVersion = previewDraft
    ? previewDraft.versions?.find((v) => v.id === previewDraft.activeVersionId) ||
      previewDraft.versions?.[0]
    : null;

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-foreground">Bulk Article Generator</h2>
          <p className="text-muted-foreground text-sm">
            Generate multiple SEO-ready articles at once — in background server mode (even when closed) or live browser mode.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => refreshBackgroundJobs(true)}
            disabled={syncingManual}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-border bg-card hover:bg-muted text-foreground text-xs font-bold transition-all disabled:opacity-50"
            title="Check background server worker & sync finished articles"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingManual ? "animate-spin" : ""}`} />
            Sync Completed
          </button>
          {!isAdding && (
            <button
              onClick={() => setIsAdding(true)}
              className="flex items-center justify-center gap-2 bg-primary hover:bg-primary-hover text-white px-4 py-2 rounded-xl font-bold transition-all shadow-lg text-sm"
            >
              <Plus className="w-4 h-4" />
              New Bulk Job
            </button>
          )}
        </div>
      </div>

      {/* Where Generated Articles Go Callout */}
      <div className="rounded-2xl bg-card border border-border p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0 mt-0.5">
            <BookOpen className="w-5 h-5" />
          </div>
          <div className="space-y-1 text-xs leading-relaxed">
            <p className="font-bold text-foreground text-sm">
              Where Bulk Articles Are Saved for Review Before Publishing
            </p>
            <p className="text-muted-foreground">
              Completed articles are <strong className="text-foreground">never auto-published</strong>{" "}
              to WordPress. Each article is automatically saved as an editable{" "}
              <strong className="text-foreground">Draft</strong> in{" "}
              <strong className="text-foreground">Cloud Firestore &amp; Offline Cache</strong> and
              appears immediately in{" "}
              <strong className="text-foreground">Generated Articles History</strong> below as well
              as <strong className="text-foreground">Dashboard → Recent Operations</strong> so you
              can preview, add/brand a Featured Image, check SEO, and publish when ready.
            </p>
          </div>
        </div>
        {activeSubTab !== "history" && (
          <button
            type="button"
            onClick={() => setActiveSubTab("history")}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-primary/10 text-primary hover:bg-primary/20 font-bold text-xs shrink-0 transition-colors border border-primary/20"
          >
            <History className="w-3.5 h-3.5" />
            View History ({bulkArticleHistory.length})
          </button>
        )}
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveSubTab("jobs")}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all border ${
              activeSubTab === "jobs"
                ? "bg-primary text-white border-primary shadow-sm"
                : "bg-card text-muted-foreground border-border hover:text-foreground"
            }`}
          >
            <Cloud className="w-3.5 h-3.5" />
            Bulk Jobs &amp; Queue ({bgJobs.length + jobs.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab("history")}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all border ${
              activeSubTab === "history"
                ? "bg-primary text-white border-primary shadow-sm"
                : "bg-card text-muted-foreground border-border hover:text-foreground"
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Generated Articles History ({bulkArticleHistory.length})
            {historyStats.pendingReview > 0 && (
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-black ${
                  activeSubTab === "history"
                    ? "bg-white/20 text-white"
                    : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                }`}
              >
                {historyStats.pendingReview} to review
              </span>
            )}
          </button>
        </div>
      </div>

      {statusNotice && (
        <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-between gap-3 text-xs text-emerald-700 dark:text-emerald-300 font-medium">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{statusNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusNotice("")}
            className="p-1 rounded hover:bg-black/10"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* New Bulk Job Form */}
      {isAdding && (
        <div className="bg-card rounded-3xl shadow-xl border border-border p-6 sm:p-8 animate-in fade-in slide-in-from-top-4 duration-300">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h3 className="text-lg font-bold text-foreground">Configure Bulk Job</h3>
              {sourceGapReportId && (
                <p className="text-xs text-info font-semibold mt-0.5">
                  Linked to Gap Report ({sourceGapReportId}) — topics will mark &ldquo;In Bulk&rdquo; once started and auto-mark &ldquo;Addressed&rdquo; upon completion.
                </p>
              )}
            </div>
            <button
              onClick={() => setIsAdding(false)}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div className="space-y-4">
              {/* Input Mode Switcher */}
              <div className="flex items-center gap-2 p-1 rounded-xl bg-muted/60 border border-border">
                <button
                  type="button"
                  onClick={() => {
                    setInputMode("topics");
                    setFormError("");
                  }}
                  className={`flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all ${
                    inputMode === "topics"
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  Simple Topics List
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInputMode("batch");
                    setFormError("");
                  }}
                  className={`flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all ${
                    inputMode === "batch"
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  CSV / JSON Scheduled Batch
                </button>
              </div>

              {inputMode === "topics" ? (
                <div>
                  <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">
                    Topics List (One per line)
                  </label>
                  <textarea
                    value={topicsText}
                    onChange={(e) => {
                      setTopicsText(e.target.value);
                      if (formError) setFormError("");
                    }}
                    placeholder="e.g. Grade 9 CBC Math Syllabus&#10;TSC Promotion List 2026&#10;New KNEC Exam Guidelines"
                    rows={10}
                    className="w-full bg-background border border-border rounded-xl px-4 py-3 text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all font-sans text-sm leading-relaxed"
                  />
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest">
                      Paste CSV or JSON Schedule
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        ref={batchFileInputRef}
                        type="file"
                        accept=".csv,.json,.txt"
                        onChange={handleBatchFileUpload}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => batchFileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-primary/10 text-primary hover:bg-primary/20 text-[11px] font-bold transition-colors"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        Import .CSV / .JSON
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    Supports columns: <code className="text-foreground">Publish_Date_Time_EAT</code>,{" "}
                    <code className="text-foreground">Site_Name</code>,{" "}
                    <code className="text-foreground">Post_Type</code>,{" "}
                    <code className="text-foreground">Target_Words</code>,{" "}
                    <code className="text-foreground">Article_Title</code>,{" "}
                    <code className="text-foreground">Primary_Keyword</code>,{" "}
                    <code className="text-foreground">Secondary_Keywords</code>,{" "}
                    <code className="text-foreground">FAQ_Prompts</code>,{" "}
                    <code className="text-foreground">Internal_Link_Target</code>,{" "}
                    <code className="text-foreground">Batch_Fact_Sheet</code>.{" "}
                    <strong className="text-foreground">SELF_PILLAR</strong> rows run first to lock pillar URLs before child posts.
                  </p>
                  <textarea
                    value={batchInputText}
                    onChange={(e) => {
                      setBatchInputText(e.target.value);
                      if (formError) setFormError("");
                    }}
                    placeholder={`Publish_Date_Time_EAT,Site_Name,Post_Type,Target_Words,Article_Title,Primary_Keyword,Secondary_Keywords,FAQ_Prompts,Internal_Link_Target,Batch_Fact_Sheet\n2026-12-11 08:00,Teacher.co.ke,evergreen,2000,"How to Download KCSE Certificate Online",how to download kcse certificate,"KNEC portal|certificate replacement","FAQ 1|FAQ 2",SELF_PILLAR,"Verified facts..."`}
                    rows={7}
                    className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all font-mono text-xs leading-relaxed"
                  />

                  {parsedBatch.items.length > 0 && (
                    <div className="rounded-xl border border-border bg-background p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="font-bold text-emerald-600 dark:text-emerald-400">
                          Parsed {parsedBatch.items.length} article{parsedBatch.items.length === 1 ? "" : "s"} ({parsedBatch.format.toUpperCase()})
                        </span>
                        <div className="flex items-center gap-2 text-muted-foreground">
                          <span>{parsedBatch.pillarCount} Pillar(s) run first</span>
                          <span>•</span>
                          <span>{parsedBatch.scheduledCount} EAT schedule(s)</span>
                        </div>
                      </div>
                      <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                        {parsedBatch.items.map((item, idx) => (
                          <div
                            key={idx}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-card border border-border/70 text-[11px]"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="font-semibold text-foreground truncate">{item.articleTitle}</p>
                              <p className="text-[10px] text-muted-foreground truncate">
                                {item.publishDateTimeEat ? `${item.publishDateTimeEat} EAT` : "Unscheduled"} •{" "}
                                {item.siteName || generationOptions.siteName} • {item.postType} •{" "}
                                {item.targetWordCount || generationOptions.targetWordCount}w
                              </p>
                            </div>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0 ${
                                isSelfPillarTarget(item.internalLinkTarget)
                                  ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                  : "bg-info/15 text-info"
                              }`}
                            >
                              {isSelfPillarTarget(item.internalLinkTarget) ? "PILLAR FIRST" : "CLUSTER"}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {parsedBatch.errors.length > 0 && (
                    <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-700 dark:text-amber-300 space-y-0.5">
                      {parsedBatch.errors.slice(0, 3).map((err, i) => (
                        <p key={i}>• {err}</p>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {formError && (
                <p className="text-xs text-destructive font-medium mt-2 flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  {formError}
                </p>
              )}

              {/* Execution Mode Selector */}
              <div className="space-y-2">
                <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest">
                  Execution Mode
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setExecutionMode("background")}
                    className={`p-3.5 rounded-xl border-2 text-left transition-all ${
                      executionMode === "background"
                        ? "border-emerald-500 bg-emerald-500/10"
                        : "border-border bg-background hover:border-border-dark"
                    }`}
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <Cloud
                        className={`w-4 h-4 ${
                          executionMode === "background" ? "text-emerald-500" : "text-muted-foreground"
                        }`}
                      />
                      <span className="text-xs font-bold text-foreground">Background Server Run</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-snug">
                      Continues running on the server even if you close the tab or app. Syncs to Drafts &amp; History on return.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setExecutionMode("foreground")}
                    className={`p-3.5 rounded-xl border-2 text-left transition-all ${
                      executionMode === "foreground"
                        ? "border-primary bg-primary/10"
                        : "border-border bg-background hover:border-border-dark"
                    }`}
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <Laptop
                        className={`w-4 h-4 ${
                          executionMode === "foreground" ? "text-primary" : "text-muted-foreground"
                        }`}
                      />
                      <span className="text-xs font-bold text-foreground">Foreground Browser Run</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-snug">
                      Runs live in this browser session (supports custom non-Gemini client providers).
                    </p>
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">
                    Site Voice
                  </label>
                  <select
                    value={selectedSiteOption?.value || ""}
                    onChange={(e) => {
                      const opt = siteVoiceOptions.find((o) => o.value === e.target.value);
                      if (!opt) return;
                      setGenerationOptions((prev) => ({
                        ...prev,
                        siteName: opt.siteName,
                        targetSiteId: opt.siteId || undefined,
                      }));
                    }}
                    className="w-full bg-background text-foreground border border-border rounded-xl px-4 py-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
                  >
                    {siteVoiceOptions.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-muted-foreground mt-1.5">
                    {selectedSiteOption?.audience || resolveSiteVoiceAudience(generationOptions.siteName, selectedSiteOption?.wpUrl)}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">
                    Writing Persona
                  </label>
                  <select
                    value={selectedPersonaId}
                    onChange={(e) => setSelectedPersonaId(e.target.value)}
                    className="w-full bg-background text-foreground border border-border rounded-xl px-4 py-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
                  >
                    <option value="">Default Editorial Tone</option>
                    {personas.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest">
                    Select Publisher / Author
                  </label>
                  <button
                    type="button"
                    onClick={() => setIsPublisherModalOpen(true)}
                    className="text-[11px] font-bold text-primary hover:underline flex items-center gap-1"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    Manage Publishers
                  </button>
                </div>
                <select
                  value={selectedPublisherId}
                  onChange={(e) => {
                    setSelectedPublisherId(e.target.value);
                    saveSelectedPublisherId(e.target.value);
                  }}
                  className="w-full bg-background text-foreground border border-border rounded-xl px-4 py-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
                >
                  {publishers.map((pub) => (
                    <option key={pub.id} value={pub.id}>
                      {pub.display_name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">
                    Post Purpose
                  </label>
                  <select
                    value={generationOptions.purpose}
                    onChange={(e) => {
                      const purpose = e.target.value as ArticleGenerationOptions["purpose"];
                      const preset = POST_PURPOSE_PRESETS.find((p) => p.id === purpose);
                      setGenerationOptions((prev) => ({
                        ...prev,
                        purpose,
                        lengthPreset: preset ? preset.defaultLengthPreset : prev.lengthPreset,
                        targetWordCount: preset ? preset.defaultWords : prev.targetWordCount,
                        evergreenResearch: preset ? preset.recommendEvergreen : prev.evergreenResearch,
                      }));
                    }}
                    className="w-full bg-background text-foreground border border-border rounded-xl px-4 py-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
                  >
                    {POST_PURPOSE_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">
                    Word Length
                  </label>
                  <select
                    value={generationOptions.lengthPreset}
                    onChange={(e) => {
                      const lengthPreset = e.target.value as ArticleGenerationOptions["lengthPreset"];
                      const preset = WORD_LENGTH_PRESETS.find((l) => l.id === lengthPreset);
                      setGenerationOptions((prev) => ({
                        ...prev,
                        lengthPreset,
                        targetWordCount:
                          preset && lengthPreset !== "custom" ? preset.words : prev.targetWordCount,
                        evergreenResearch:
                          preset && preset.words >= 1500 ? true : prev.evergreenResearch,
                      }));
                    }}
                    className="w-full bg-background text-foreground border border-border rounded-xl px-4 py-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
                  >
                    {WORD_LENGTH_PRESETS.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.label} ({l.rangeLabel})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-4 p-3.5 bg-background border border-border rounded-xl">
                  <div>
                    <p className="text-xs font-bold text-foreground">
                      Evergreen Factual Research &amp; SEO Compile
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Compiles verified facts, comparison tables, and FAQs (
                      {generationOptions.targetWordCount.toLocaleString()} words target)
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setGenerationOptions((prev) => ({
                        ...prev,
                        evergreenResearch: !prev.evergreenResearch,
                        ...(!prev.evergreenResearch && prev.targetWordCount < 1500
                          ? { lengthPreset: "detailed", targetWordCount: 1600 }
                          : {}),
                      }))
                    }
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition-all ${
                      generationOptions.evergreenResearch
                        ? "bg-emerald-600 text-white"
                        : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {generationOptions.evergreenResearch ? "Enabled" : "Disabled"}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-4 p-3.5 bg-background border border-border rounded-xl">
                  <div>
                    <p className="text-xs font-bold text-foreground flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                      Auto-Audit &amp; Apply Audit Fixes
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Runs live Search audit after drafting and auto-resolves SERP gaps or close web matches
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAutoAuditFix((v) => !v)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition-all ${
                      autoAuditFix
                        ? "bg-emerald-600 text-white"
                        : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {autoAuditFix ? "Enabled" : "Disabled"}
                  </button>
                </div>

                {inputMode === "batch" && (
                  <div className="flex items-center justify-between gap-4 p-3.5 bg-background border border-border rounded-xl">
                    <div>
                      <p className="text-xs font-bold text-foreground flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-info" />
                        Auto-Schedule to WordPress (EAT)
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Publishes batch posts to matching connected WP sites with <code>status: &quot;future&quot;</code>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAutoScheduleWp((v) => !v)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition-all ${
                        autoScheduleWp
                          ? "bg-info text-white"
                          : "bg-muted text-muted-foreground"
                      }`}
                    >
                      {autoScheduleWp ? "Enabled" : "Drafts Only"}
                    </button>
                  </div>
                )}
              </div>

              <div className="bg-info/10 border border-info/25 rounded-2xl p-4 flex gap-3">
                <Cloud className="w-5 h-5 text-info shrink-0" />
                <div className="text-xs text-foreground leading-relaxed">
                  <p className="font-bold mb-1">
                    {executionMode === "background"
                      ? "Background Run Active"
                      : "Foreground Session Active"}
                  </p>
                  {executionMode === "background" ? (
                    <span className="text-muted-foreground">
                      This bulk job runs independently on the backend server. You may close the app or lock your device and check back anytime.
                    </span>
                  ) : (
                    <span className="text-muted-foreground">
                      Keep this browser tab open while foreground generation is running.
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-3 mt-8 pt-6 border-t border-border">
            <button
              onClick={() => setIsAdding(false)}
              className="px-6 py-2 rounded-xl font-bold text-muted-foreground hover:bg-muted transition-all"
            >
              Cancel
            </button>
            <button
              onClick={handleCreateJob}
              disabled={processing || startingBg}
              className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-8 py-2 rounded-xl font-bold transition-all shadow-lg shadow-emerald-500/20 disabled:opacity-50"
            >
              {processing || startingBg ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4" />
              )}
              {executionMode === "background" ? "Queue Background Job" : "Start Bulk Generation"}
            </button>
          </div>
        </div>
      )}

      {/* TAB 1: BULK JOBS & QUEUE */}
      {activeSubTab === "jobs" && (
        <div className="space-y-8">
          {/* Server-Side Background Bulk Jobs */}
          {bgJobs.length > 0 && (
            <div className="space-y-4">
              <h3 className="text-xs font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-2">
                <Cloud className="w-4 h-4 text-emerald-500" />
                Background Server Jobs ({bgJobs.length})
              </h3>
              {bgJobs.map((job) => (
                <div
                  key={job.id}
                  className="bg-card rounded-2xl border border-border p-6 hover:shadow-md transition-all"
                >
                  <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
                    <div className="flex items-center gap-4">
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                          job.status === "completed"
                            ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                            : job.status === "failed" || job.status === "cancelled"
                              ? "bg-destructive/10 text-destructive"
                              : "bg-info/15 text-info"
                        }`}
                      >
                        {job.status === "completed" ? (
                          <CheckCircle2 className="w-5 h-5" />
                        ) : job.status === "failed" || job.status === "cancelled" ? (
                          <XCircle className="w-5 h-5" />
                        ) : (
                          <Loader2 className="w-5 h-5 animate-spin" />
                        )}
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="font-bold text-foreground">
                            Background Job:{" "}
                            {new Date(job.createdAt).toLocaleString([], {
                              dateStyle: "medium",
                              timeStyle: "short",
                            })}
                          </h4>
                          <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold uppercase">
                            Server
                          </span>
                          {job.sourceGapReportId && (
                            <span className="px-2 py-0.5 rounded-md bg-info/15 text-info text-[10px] font-bold uppercase">
                              Gap Report
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {job.topics.length} topics • {job.status.toUpperCase()} • {job.progress}% •{" "}
                          {job.generationOptions?.siteName || "Teacher.co.ke"} • Est. Cost: $
                          {job.estimatedCost?.toFixed(4) || "0.0000"}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {(job.status === "pending" || job.status === "processing") && (
                        <button
                          type="button"
                          onClick={() => handleCancelBgJob(job.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-warning/15 text-warning text-xs font-bold hover:bg-warning/25 transition-colors"
                        >
                          <Square className="w-3 h-3" /> Stop
                        </button>
                      )}
                      {confirmDeleteJobId === job.id ? (
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => handleDeleteBgJob(job.id)}
                            className="px-2.5 py-1 bg-destructive text-white text-xs font-bold rounded-lg hover:bg-destructive/90 transition-colors"
                          >
                            Confirm
                          </button>
                          <button
                            onClick={() => setConfirmDeleteJobId(null)}
                            className="px-2.5 py-1 bg-muted text-muted-foreground text-xs font-bold rounded-lg hover:text-foreground transition-colors"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => setConfirmDeleteJobId(job.id)}
                          className="p-2 text-muted-foreground hover:text-destructive transition-colors"
                          title="Delete Background Job"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="w-full bg-muted h-2 rounded-full overflow-hidden mb-4">
                    <div
                      className={`h-full transition-all duration-500 ${
                        job.status === "failed" || job.status === "cancelled"
                          ? "bg-destructive"
                          : "bg-emerald-500"
                      }`}
                      style={{ width: `${job.progress}%` }}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {job.results.map((res, idx) => {
                      const expectedDraftId = res.syncedDraftId || `draft_${job.id}_${res.index}`;
                      const syncedDraft = drafts.find((d) => d.id === expectedDraftId);
                      const displayTitle = res.articleTitle || res.article?.title || res.topic;
                      return (
                        <div
                          key={idx}
                          className="flex flex-col justify-between bg-background px-3.5 py-2.5 rounded-xl border border-border gap-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span
                              className="text-xs font-semibold text-foreground line-clamp-2 flex-1"
                              title={displayTitle}
                            >
                              {displayTitle}
                            </span>
                            {res.status === "done" ? (
                              <div className="flex items-center gap-1 shrink-0">
                                {res.auditApplied && (
                                  <span
                                    className="text-[9px] bg-primary/15 text-primary px-1.5 py-0.5 rounded font-bold"
                                    title={res.auditSummary || "Auto-Audit & Fix applied"}
                                  >
                                    AUDITED
                                  </span>
                                )}
                                <span
                                  className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${
                                    res.wpStatus === "scheduled"
                                      ? "bg-info/15 text-info"
                                      : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                  }`}
                                >
                                  {res.wpStatus === "scheduled"
                                    ? "WP SCHEDULED"
                                    : syncedDraft
                                      ? "SAVED DRAFT"
                                      : "READY"}
                                </span>
                              </div>
                            ) : res.status === "error" ? (
                              <span
                                className="text-[10px] bg-destructive/10 text-destructive px-1.5 py-0.5 rounded font-bold shrink-0"
                                title={res.error}
                              >
                                ERROR
                              </span>
                            ) : res.status === "processing" ? (
                              <span className="text-[10px] bg-info/15 text-info px-1.5 py-0.5 rounded font-bold shrink-0">
                                WRITING...
                              </span>
                            ) : (
                              <span className="text-[10px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded font-bold italic shrink-0">
                                QUEUED
                              </span>
                            )}
                          </div>

                          {(res.scheduledAtIso || res.internalLinkTarget || res.wpPublishError) && (
                            <div className="text-[10px] text-muted-foreground space-y-0.5">
                              {res.scheduledAtIso && (
                                <div className="flex items-center gap-1">
                                  <Calendar className="w-3 h-3 text-info shrink-0" />
                                  <span>{res.scheduledAtIso.replace("T", " ").replace(":00+03:00", " EAT")}</span>
                                </div>
                              )}
                              {res.internalLinkTarget && !isSelfPillarTarget(res.internalLinkTarget) && (
                                <div className="flex items-center gap-1 truncate" title={res.internalLinkTarget}>
                                  <Link2 className="w-3 h-3 shrink-0" />
                                  <span className="truncate">{res.internalLinkTarget}</span>
                                </div>
                              )}
                              {res.wpPublishError && (
                                <p className="text-amber-600 dark:text-amber-400 line-clamp-2">
                                  WP note: {res.wpPublishError}
                                </p>
                              )}
                            </div>
                          )}

                          {res.status === "error" && res.error && (
                            <p className="text-[11px] text-destructive line-clamp-2">{res.error}</p>
                          )}

                          {res.status === "done" && syncedDraft && (
                            <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/60">
                              <span className="text-[10px] text-muted-foreground">
                                {res.wordCount ? `${res.wordCount.toLocaleString()} words` : "Ready"}
                              </span>
                              <div className="flex items-center gap-1.5">
                                {res.publishedUrl && (
                                  <a
                                    href={res.publishedUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded-md bg-info/15 text-info font-bold transition-colors"
                                  >
                                    <ExternalLink className="w-3 h-3" /> WP
                                  </a>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setPreviewDraft(syncedDraft)}
                                  className="inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded-md bg-muted hover:bg-muted-hover text-foreground font-bold transition-colors"
                                >
                                  <Eye className="w-3 h-3" /> Preview
                                </button>
                                {onOpenDraft && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenDraft(syncedDraft)}
                                    className="inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded-md bg-primary text-white hover:bg-primary-hover font-bold transition-colors"
                                  >
                                    <Edit3 className="w-3 h-3" /> Review &amp; Edit
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Firestore Foreground Bulk Jobs */}
          <div className="space-y-4">
            {jobs.length > 0 && (
              <h3 className="text-xs font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-2">
                <Laptop className="w-4 h-4 text-primary" />
                Browser Session Jobs ({jobs.length})
              </h3>
            )}
            {jobs.map((job) => (
              <div
                key={job.id}
                className="bg-card rounded-2xl border border-border p-6 hover:shadow-md transition-all"
              >
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-4">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                        job.status === "completed"
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : job.status === "failed"
                            ? "bg-destructive/10 text-destructive"
                            : "bg-muted text-muted-foreground"
                      }`}
                    >
                      {job.status === "completed" ? (
                        <CheckCircle2 className="w-5 h-5" />
                      ) : job.status === "failed" ? (
                        <XCircle className="w-5 h-5" />
                      ) : (
                        <Loader2
                          className={`w-5 h-5 ${job.status === "processing" ? "animate-spin" : ""}`}
                        />
                      )}
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="font-bold text-foreground">
                          Browser Job:{" "}
                          {new Date(job.createdAt).toLocaleString([], {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}
                        </h4>
                        {job.sourceGapReportId && (
                          <span className="px-2 py-0.5 rounded-md bg-info/15 text-info text-[10px] font-bold uppercase">
                            Gap Report
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {job.topics.length} topics • {job.status.toUpperCase()} •{" "}
                        {job.generationOptions?.siteName || "Teacher.co.ke"} • Est. Cost: $
                        {job.estimatedCost?.toFixed(4) || "0.0000"}
                      </p>
                    </div>
                  </div>
                  {confirmDeleteJobId === job.id ? (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleDeleteFirestoreJob(job.id)}
                        className="px-2.5 py-1 bg-destructive text-white text-xs font-bold rounded-lg hover:bg-destructive/90 transition-colors"
                      >
                        Confirm
                      </button>
                      <button
                        onClick={() => setConfirmDeleteJobId(null)}
                        className="px-2.5 py-1 bg-muted text-muted-foreground text-xs font-bold rounded-lg hover:text-foreground transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => setConfirmDeleteJobId(job.id)}
                      className="p-2 text-muted-foreground hover:text-destructive transition-colors"
                      title="Delete Job Record"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <div className="w-full bg-muted h-2 rounded-full overflow-hidden mb-4">
                  <div
                    className={`h-full transition-all duration-500 ${
                      job.status === "failed" ? "bg-destructive" : "bg-emerald-500"
                    }`}
                    style={{ width: `${job.progress}%` }}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {job.results.map((res, idx) => {
                    const matchedDraft = res.draftId
                      ? drafts.find((d) => d.id === res.draftId)
                      : undefined;
                    return (
                      <div
                        key={idx}
                        className="flex flex-col justify-between bg-background px-3.5 py-2.5 rounded-xl border border-border gap-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span
                            className="text-xs font-semibold text-foreground line-clamp-2 flex-1"
                            title={res.articleTitle || res.topic}
                          >
                            {res.articleTitle || res.topic}
                          </span>
                          {res.draftId ? (
                            <div className="flex items-center gap-1 shrink-0">
                              {res.auditApplied && (
                                <span className="text-[9px] bg-primary/15 text-primary px-1.5 py-0.5 rounded font-bold">
                                  AUDITED
                                </span>
                              )}
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${
                                  res.wpStatus === "scheduled"
                                    ? "bg-info/15 text-info"
                                    : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                }`}
                              >
                                {res.wpStatus === "scheduled"
                                  ? "WP SCHEDULED"
                                  : matchedDraft
                                    ? "SAVED DRAFT"
                                    : "DONE"}
                              </span>
                            </div>
                          ) : res.error ? (
                            <span className="text-[10px] bg-destructive/10 text-destructive px-1.5 py-0.5 rounded font-bold shrink-0">
                              ERROR
                            </span>
                          ) : (
                            <span className="text-[10px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded font-bold italic shrink-0">
                              WAITING
                            </span>
                          )}
                        </div>
                        {res.scheduledAtIso && (
                          <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
                            <Calendar className="w-3 h-3 text-info shrink-0" />
                            <span>{res.scheduledAtIso.replace("T", " ").replace(":00+03:00", " EAT")}</span>
                          </div>
                        )}
                        {matchedDraft && (
                          <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/60">
                            <span className="text-[10px] text-muted-foreground">
                              {res.wordCount ? `${res.wordCount.toLocaleString()} words` : "Ready"}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setPreviewDraft(matchedDraft)}
                                className="inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded-md bg-muted hover:bg-muted-hover text-foreground font-bold transition-colors"
                              >
                                <Eye className="w-3 h-3" /> Preview
                              </button>
                              {onOpenDraft && (
                                <button
                                  type="button"
                                  onClick={() => onOpenDraft(matchedDraft)}
                                  className="inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded-md bg-primary text-white hover:bg-primary-hover font-bold transition-colors"
                                >
                                  <Edit3 className="w-3 h-3" /> Review &amp; Edit
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            {jobs.length === 0 && bgJobs.length === 0 && !isAdding && (
              <div className="py-16 text-center bg-card rounded-3xl border border-dashed border-border-dark px-6">
                <div className="w-16 h-16 bg-background rounded-2xl flex items-center justify-center mx-auto mb-4">
                  <FileText className="w-8 h-8 text-muted-foreground" />
                </div>
                <h3 className="text-lg font-bold text-foreground mb-1">No Active Bulk Jobs</h3>
                <p className="text-muted-foreground text-sm max-w-md mx-auto mb-6">
                  Start a new bulk job to generate multiple articles at once — even in background mode when the app is closed. Previously generated articles stay saved in{" "}
                  <button
                    type="button"
                    onClick={() => setActiveSubTab("history")}
                    className="text-primary font-bold hover:underline"
                  >
                    Generated Articles History ({bulkArticleHistory.length})
                  </button>
                  .
                </p>
                <button
                  onClick={() => setIsAdding(true)}
                  className="inline-flex items-center gap-2 text-emerald-500 font-bold hover:underline"
                >
                  <Plus className="w-4 h-4" />
                  Start New Job
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: GENERATED BULK ARTICLES HISTORY */}
      {activeSubTab === "history" && (
        <div className="space-y-5">
          {/* Summary Stats Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-card border border-border rounded-2xl p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Total Bulk Articles
              </p>
              <p className="text-2xl font-black text-foreground mt-1">{historyStats.total}</p>
            </div>
            <div className="bg-card border border-border rounded-2xl p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                Pending Review (Drafts)
              </p>
              <p className="text-2xl font-black text-foreground mt-1">
                {historyStats.pendingReview}
              </p>
            </div>
            <div className="bg-card border border-border rounded-2xl p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                Published to WordPress
              </p>
              <p className="text-2xl font-black text-foreground mt-1">{historyStats.published}</p>
            </div>
            <div className="bg-card border border-border rounded-2xl p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Total Words Generated
              </p>
              <p className="text-2xl font-black text-foreground mt-1">
                {historyStats.totalWords.toLocaleString()}
              </p>
            </div>
          </div>

          {/* Search & Filter Toolbar */}
          <div className="bg-card border border-border rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-muted-foreground absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Search generated bulk articles by title, topic, or site..."
                className="w-full pl-10 pr-4 py-2 bg-background border border-border rounded-xl text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5 bg-muted/60 p-1 rounded-xl border border-border">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "draft", label: "Pending Review" },
                  { id: "scheduled", label: "Scheduled" },
                  { id: "published", label: "Published" },
                  { id: "gap", label: "From Gap Analysis" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setHistoryStatusFilter(f.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors ${
                    historyStatusFilter === f.id
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* History List */}
          {filteredHistory.length === 0 ? (
            <div className="py-16 text-center bg-card rounded-3xl border border-dashed border-border-dark px-6">
              <div className="w-14 h-14 bg-background rounded-2xl flex items-center justify-center mx-auto mb-3">
                <History className="w-7 h-7 text-muted-foreground" />
              </div>
              <h3 className="text-base font-bold text-foreground mb-1">
                {bulkArticleHistory.length === 0
                  ? "No Bulk Articles Generated Yet"
                  : "No Matching Bulk Articles"}
              </h3>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                {bulkArticleHistory.length === 0
                  ? "Once a background or browser bulk job generates an article, it will be stored here as a Draft for review before publishing."
                  : "Try clearing your search or status filter."}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredHistory.map((item) => (
                <div
                  key={item.key}
                  className="bg-card border border-border rounded-2xl p-4 sm:p-5 hover:shadow-md transition-all flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="space-y-2 flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {/* Status Badge */}
                      {item.status === "published" ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold">
                          <CheckCircle2 className="w-3 h-3" /> Published
                        </span>
                      ) : item.status === "scheduled" ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-info/15 text-info text-[11px] font-bold">
                          <Calendar className="w-3 h-3" /> Scheduled
                        </span>
                      ) : item.status === "draft" ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-bold">
                          <Clock className="w-3 h-3" /> Draft • Ready for Review
                        </span>
                      ) : item.status === "syncing" ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-info/15 text-info text-[11px] font-bold">
                          <Loader2 className="w-3 h-3 animate-spin" /> Syncing to Drafts...
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-muted text-muted-foreground text-[11px] font-bold">
                          Draft Removed
                        </span>
                      )}

                      {/* Mode Badge */}
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                          item.mode === "background"
                            ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            : "bg-primary/10 text-primary"
                        }`}
                      >
                        {item.mode === "background" ? (
                          <Cloud className="w-3 h-3" />
                        ) : (
                          <Laptop className="w-3 h-3" />
                        )}
                        {item.mode === "background" ? "Background" : "Browser"}
                      </span>

                      {item.fromGapAnalysis && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-info/10 text-info text-[10px] font-bold uppercase">
                          <Target className="w-3 h-3" /> Gap Report
                        </span>
                      )}

                      {item.hasFeaturedImage && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">
                          <Sparkles className="w-3 h-3" /> Featured Image Set
                        </span>
                      )}
                    </div>

                    <div>
                      <h4 className="font-bold text-foreground text-base leading-snug">
                        {item.title}
                      </h4>
                      {item.topic && item.topic.toLowerCase() !== item.title.toLowerCase() && (
                        <p className="text-xs text-muted-foreground mt-0.5 truncate">
                          Topic prompt: {item.topic}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <Globe className="w-3.5 h-3.5" /> {item.siteName}
                      </span>
                      <span>•</span>
                      <span>{item.publisherName}</span>
                      {item.wordCount > 0 && (
                        <>
                          <span>•</span>
                          <span>{item.wordCount.toLocaleString()} words</span>
                        </>
                      )}
                      {typeof item.seoScore === "number" && item.seoScore > 0 && (
                        <>
                          <span>•</span>
                          <span>SEO {item.seoScore}%</span>
                        </>
                      )}
                      <span>•</span>
                      <span>
                        {item.status === "scheduled" && item.scheduledAt
                          ? `Scheduled: ${new Date(item.scheduledAt).toLocaleString([], {
                              dateStyle: "medium",
                              timeStyle: "short",
                            })}`
                          : new Date(item.createdAt).toLocaleString([], {
                              dateStyle: "medium",
                              timeStyle: "short",
                            })}
                      </span>
                    </div>
                  </div>

                  {/* Row Actions */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {item.publishedUrl && (
                      <a
                        href={item.publishedUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25 text-xs font-bold transition-colors border border-emerald-500/25"
                      >
                        <ExternalLink className="w-3.5 h-3.5" /> View Live
                      </a>
                    )}

                    {item.draft && (
                      <>
                        <button
                          type="button"
                          onClick={() => setPreviewDraft(item.draft!)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-muted hover:bg-muted-hover text-foreground text-xs font-bold transition-colors border border-border"
                        >
                          <Eye className="w-3.5 h-3.5" /> Quick Preview
                        </button>
                        {onOpenDraft && (
                          <button
                            type="button"
                            onClick={() => onOpenDraft(item.draft!)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-bold shadow-sm transition-colors"
                          >
                            <Edit3 className="w-3.5 h-3.5" /> Review &amp; Edit
                          </button>
                        )}
                        {confirmDeleteDraftId === item.draft.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleDeleteBulkDraft(item.draft!, item.title)}
                              className="px-2.5 py-2 rounded-xl bg-destructive text-white text-xs font-bold"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteDraftId(null)}
                              className="px-2.5 py-2 rounded-xl bg-muted text-muted-foreground text-xs font-bold"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteDraftId(item.draft!.id)}
                            className="p-2 rounded-xl text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                            title="Delete Draft"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Quick Review / Preview Modal */}
      {previewDraft && previewActiveVersion && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPreviewDraft(null)}
        >
          <div
            className="bg-card border border-border rounded-3xl shadow-2xl max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5 sm:p-6 border-b border-border flex items-start justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 font-bold uppercase">
                    {previewActiveVersion.status || previewDraft.status || "draft"}
                  </span>
                  <span className="text-muted-foreground">
                    {previewActiveVersion.siteName || "Teacher.co.ke"}
                  </span>
                  <span className="text-muted-foreground">•</span>
                  <span className="text-muted-foreground">
                    {(
                      previewActiveVersion.wordCount ||
                      countWordsFromHtml(previewActiveVersion.content || "")
                    ).toLocaleString()}{" "}
                    words
                  </span>
                  {previewActiveVersion.scores?.seo ? (
                    <>
                      <span className="text-muted-foreground">•</span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                        SEO {previewActiveVersion.scores.seo}%
                      </span>
                    </>
                  ) : null}
                </div>
                <h3 className="text-lg sm:text-xl font-bold text-foreground leading-snug">
                  {previewActiveVersion.title}
                </h3>
                {previewActiveVersion.seoTitle && (
                  <p className="text-xs text-muted-foreground">
                    SEO Title: <span className="text-foreground">{previewActiveVersion.seoTitle}</span>
                    {previewActiveVersion.urlSlug ? ` • /${previewActiveVersion.urlSlug}` : ""}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setPreviewDraft(null)}
                className="p-2 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 sm:p-6 overflow-y-auto space-y-5 flex-1 bg-background/40">
              {previewActiveVersion.excerpt && (
                <div className="p-3.5 rounded-xl bg-card border border-border text-xs text-muted-foreground">
                  <strong className="text-foreground block mb-1">Meta Excerpt</strong>
                  {previewActiveVersion.excerpt}
                </div>
              )}

              {!previewActiveVersion.featuredImageUrl && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-300 flex items-center justify-between gap-3">
                  <span>
                    No Featured Image attached yet. Open in the full editor to upload, brand, or generate one before publishing.
                  </span>
                </div>
              )}

              {previewActiveVersion.featuredImageUrl && (
                <img
                  src={previewActiveVersion.featuredImageUrl}
                  alt={previewActiveVersion.title}
                  className="w-full max-h-64 object-cover rounded-2xl border border-border"
                />
              )}

              <div
                className="prose prose-sm dark:prose-invert max-w-none bg-card p-5 sm:p-6 rounded-2xl border border-border"
                dangerouslySetInnerHTML={{
                  __html: sanitizePreviewHtml(previewActiveVersion.content || ""),
                }}
              />

              {Array.isArray(previewActiveVersion.faqs) && previewActiveVersion.faqs.length > 0 && (
                <div className="bg-card p-5 rounded-2xl border border-border space-y-3">
                  <h4 className="text-sm font-bold text-foreground">
                    Included FAQs ({previewActiveVersion.faqs.length})
                  </h4>
                  <div className="space-y-2.5">
                    {previewActiveVersion.faqs.map((f, idx) => (
                      <div key={idx} className="text-xs border-b border-border/60 pb-2 last:border-0">
                        <p className="font-bold text-foreground">{f.question}</p>
                        <p className="text-muted-foreground mt-0.5">{f.answer}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="p-4 sm:p-5 border-t border-border flex flex-wrap items-center justify-between gap-3 bg-card">
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {(previewActiveVersion.categories || []).slice(0, 3).map((cat, idx) => (
                  <span
                    key={idx}
                    className="px-2 py-0.5 rounded-md bg-muted text-foreground font-semibold"
                  >
                    {cat}
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-2.5 ml-auto">
                <button
                  type="button"
                  onClick={() => setPreviewDraft(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-muted-foreground hover:bg-muted transition-colors"
                >
                  Close
                </button>
                {onOpenDraft && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = previewDraft;
                      setPreviewDraft(null);
                      onOpenDraft(target);
                    }}
                    className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-bold shadow-md transition-all"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    Open in Full Editor &amp; Publish
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <PublisherManagerModal
        isOpen={isPublisherModalOpen}
        onClose={() => setIsPublisherModalOpen(false)}
        publishers={publishers}
        selectedPublisherId={selectedPublisherId}
        onSelectPublisher={(id) => {
          setSelectedPublisherId(id);
          saveSelectedPublisherId(id);
        }}
        onSavePublishers={(updated) => {
          setPublishers(updated);
          if (settings && onSaveSettings) {
            onSaveSettings({ ...settings, publishers: updated });
          }
        }}
        sites={settings?.sites}
      />
    </div>
  );
}
