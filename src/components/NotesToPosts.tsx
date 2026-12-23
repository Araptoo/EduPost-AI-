import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Bell,
  BellRing,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Globe,
  History,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  Lock,
  Merge,
  Palette,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
  X,
  XCircle,
} from "lucide-react";
import SavedNotesMediaLibrary from "./SavedNotesMediaLibrary";
import UnitMasterDocEditorModal from "./UnitMasterDocEditorModal";
import SecondaryResourcesDrawer from "./SecondaryResourcesDrawer";
import {
  auth,
  clearGoogleDriveToken,
  getGoogleDriveToken,
  setGoogleDriveToken,
  signInWithGooglePopupSafe,
} from "../lib/firebase";
import { GoogleAuthProvider } from "firebase/auth";
import {
  ApiOptimizationSettings,
  ArticleDraft,
  AssessmentTasksMode,
  ImageDistributionMode,
  KicdCurriculumReference,
  NotesCurriculumHierarchy,
  NotesExtractionSession,
  NotesGenerationJob,
  NotesGenerationSettings,
  NotesGenerationUnitResult,
  NotesInputMode,
  NotesOriginalityMode,
  NotesOutputPackaging,
  NotesPublishDestinationConfig,
  NotesPublishDestinationType,
  NotesSplitMode,
  Persona,
  PublisherProfile,
  WPSettings,
  WorkedExamplesMode,
} from "../types";
import { buildUnifiedSiteOptions, formatWpSiteOptionLabel } from "../lib/editorialConfig";
import {
  DEFAULT_NOTES_DESTINATION,
  GRADE_OPTIONS,
  RESOURCE_TYPE_OPTIONS,
  SCHOOL_LEVEL_OPTIONS,
  buildCleanExportFilename,
  buildDefaultHierarchy,
  formatDestinationUnitUrl,
  getKicdWeeklyBaseline,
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
  QaPolishStats,
  bulkCreateNotesJobsApi,
  cancelNotesJobApi,
  createNotesJobApi,
  deleteNotesJobApi,
  deleteNotesSessionApi,
  downloadBookDocxApi,
  downloadJobZipApi,
  extractNotesDocumentApi,
  extractTextNotesApi,
  fetchNotesJobsApi,
  importDriveLinkApi,
  listNotesSessionsApi,
  lookupKicdCurriculumApi,
  polishBookDocxApi,
  publishNotesSeriesToWpApi,
  regenerateUnitDiagramsApi,
  restoreNotesJobApi,
  resumeNotesJobApi,
  retryFailedUnitSectionsApi,
  syncNotesJobsToDrafts,
  updateNotesSessionApi,
} from "../lib/notesSync";
import {
  PersistedResumableJob,
  PersistedSavedOutline,
  PersistedSubjectSlot,
  SubjectSlotStatus,
  defaultEmptySubjectSlots,
  deleteJobFromIdb,
  deleteOutlineFromIdb,
  isJobResumableSnapshot,
  loadPersistedSubjectSlots,
  loadResumableJobsFromIdb,
  loadSavedOutlinesFromIdb,
  saveJobToIdb,
  saveOutlineToIdb,
  savePersistedSubjectSlot,
  syncJobsToIdb,
  useCompletionAlerts,
  useScreenWakeLock,
} from "../lib/notesPersistenceAndAlerts";
import {
  DESIGN_THEME_LIST,
  NotesVisualMode,
  getThemeCssVars,
  resolveExportTheme,
} from "../lib/designThemes";
import { useSecurityPin } from "../context/SecurityPinContext";
import { logActivity } from "../lib/activity";

const KICD_LEVEL_URLS: { label: string; url: string }[] = [
  { label: "Pre-Primary", url: "https://kicd.ac.ke/cbc-materials/curriculum-designs/pre-primary/" },
  { label: "Lower Primary", url: "https://kicd.ac.ke/cbc-materials/curriculum-designs/lower-primary/" },
  { label: "Upper Primary", url: "https://kicd.ac.ke/cbc-materials/curriculum-designs/upper-primary-designs/" },
  { label: "Junior School", url: "https://kicd.ac.ke/cbc-materials/curriculum-designs/junior-school-designs/" },
  { label: "Senior School", url: "https://kicd.ac.ke/cbc-materials/curriculum-designs/senior-school-designs/" },
  { label: "Diploma / SNE", url: "https://kicd.ac.ke/cbc-materials/curriculum-designs/" },
];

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

  const [activeSubTab, setActiveSubTab] = useState<"extract" | "jobs" | "media_library">("extract");
  const [sessions, setSessions] = useState<NotesExtractionSession[]>([]);
  const [activeSession, setActiveSession] = useState<NotesExtractionSession | null>(null);
  const [jobs, setJobs] = useState<NotesGenerationJob[]>([]);
  const [loadingInitial, setLoadingInitial] = useState(true);

  // Upload & Extraction controls (v4: 3-Slot Subject Queue + Drive + KICD + IndexedDB Outlines)
  const slotNotesInputRefs = useRef<Array<HTMLInputElement | null>>([null, null, null]);
  const slotDesignInputRefs = useRef<Array<HTMLInputElement | null>>([null, null, null]);
  const [inputSourceTab, setInputSourceTab] = useState<"upload" | "gdrive_link" | "kicd">("upload");
  const [subjectSlots, setSubjectSlots] = useState<PersistedSubjectSlot[]>(() =>
    defaultEmptySubjectSlots()
  );
  const [slotFiles, setSlotFiles] = useState<Array<{ notes: File[]; curriculum: File[] }>>([
    { notes: [], curriculum: [] },
    { notes: [], curriculum: [] },
    { notes: [], curriculum: [] },
  ]);
  const [activeDriveSlotIndex, setActiveDriveSlotIndex] = useState<0 | 1 | 2>(0);
  const [isStartingAllSlots, setIsStartingAllSlots] = useState(false);
  const [savedOutlines, setSavedOutlines] = useState<PersistedSavedOutline[]>([]);
  const [idbResumableJobs, setIdbResumableJobs] = useState<PersistedResumableJob[]>([]);
  const [showOutlinesDrawer, setShowOutlinesDrawer] = useState(false);
  const [completionToast, setCompletionToast] = useState<{
    id: string;
    title: string;
    body: string;
    isError?: boolean;
    jobId?: string;
  } | null>(null);
  const [outputPackaging, setOutputPackaging] = useState<NotesOutputPackaging>("single");
  const [originalityMode, setOriginalityMode] = useState<NotesOriginalityMode>("preserve");
  const [driveLinkInput, setDriveLinkInput] = useState("");
  const [driveLinkBlockedMsg, setDriveLinkBlockedMsg] = useState("");
  const [pastedTextTitle, setPastedTextTitle] = useState("");
  const [pastedRawText, setPastedRawText] = useState("");
  const [kicdLevel, setKicdLevel] = useState("Senior School");
  const [kicdGrade, setKicdGrade] = useState("Grade 11");
  const [kicdSubject, setKicdSubject] = useState("Chemistry");
  const [kicdUrl, setKicdUrl] = useState("https://kicd.ac.ke/cbc-materials/curriculum-designs/senior-school-designs/");
  const [kicdReference, setKicdReference] = useState<KicdCurriculumReference | null>(null);
  const [alignmentSource, setAlignmentSource] = useState<string>("KICD Online Verified");
  const [isUploadingBlueprint, setIsUploadingBlueprint] = useState(false);
  const [isLookingUpKicd, setIsLookingUpKicd] = useState(false);

  const handleUploadBlueprintPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploadingBlueprint(true);
    try {
      const form = new FormData();
      form.append("curriculumPdf", file);
      form.append("grade", kicdGrade);
      form.append("subject", kicdSubject);
      const res = await fetch("/api/kicd-blueprints/upload", {
        method: "POST",
        body: form,
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Failed to upload curriculum design PDF.");
      }
      if (data.blueprint && data.blueprint.strands?.[0]) {
        const s0 = data.blueprint.strands[0];
        const sub0 = s0.subStrands?.[0];
        setKicdReference({
          level: kicdLevel,
          grade: kicdGrade,
          subject: kicdSubject,
          portalUrl: data.blueprint.sourceUrl || "https://kicd.ac.ke/",
          strand: s0.strandTitle || "Strand",
          subStrand: sub0?.title || "Sub-Strand",
          learningOutcomes: sub0?.specificLearningOutcomes || [],
          keyInquiryQuestions: sub0?.keyInquiryQuestions || [],
          learningExperiences: sub0?.learningExperiences || [],
          sources: [{ title: data.blueprint.sourceFileName || file.name, url: "" }],
          fetchedAt: Date.now(),
        });
        setAlignmentSource(data.alignmentSource || "Scanned PDF Vision OCR");
      }
    } catch (err: any) {
      alert(err?.message || "Failed to parse curriculum PDF.");
    } finally {
      setIsUploadingBlueprint(false);
      if (e.target) e.target.value = "";
    }
  };
  const [downloadingZipJobId, setDownloadingZipJobId] = useState<string | null>(null);
  const [downloadingBookJobId, setDownloadingBookJobId] = useState<string | null>(null);
  const [polishingBookJobId, setPolishingBookJobId] = useState<string | null>(null);
  const [qaPolishStatsByJob, setQaPolishStatsByJob] = useState<Record<string, QaPolishStats>>({});
  const [selectedBulkSessionIds, setSelectedBulkSessionIds] = useState<string[]>([]);
  const [isQueueingBulk, setIsQueueingBulk] = useState(false);
  const [showSystemInstructionsModal, setShowSystemInstructionsModal] = useState(false);
  const [copiedSystemInstructions, setCopiedSystemInstructions] = useState(false);

  const [levelOverride, setLevelOverride] = useState("");
  const [subjectOverride, setSubjectOverride] = useState("");
  const [resourceTypeOverride, setResourceTypeOverride] = useState("");
  const [schoolLevelOverride, setSchoolLevelOverride] = useState("");
  const [splitMode, setSplitMode] = useState<NotesSplitMode>("sub_strands");
  const [autoMergeShortOnExtract, setAutoMergeShortOnExtract] = useState<boolean>(false);
  const [autoMergeMinWords, setAutoMergeMinWords] = useState<number>(280);
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractElapsedSec, setExtractElapsedSec] = useState(0);
  useEffect(() => {
    if (!isExtracting) {
      setExtractElapsedSec(0);
      return;
    }
    const started = Date.now();
    const t = setInterval(() => {
      setExtractElapsedSec(Math.max(1, Math.floor((Date.now() - started) / 1000)));
    }, 500);
    return () => clearInterval(t);
  }, [isExtracting]);
  const [isUpdatingOutline, setIsUpdatingOutline] = useState(false);
  const [expandedUnitMediaId, setExpandedUnitMediaId] = useState<string | null>(null);

  // Generation & Destination Options (default: BetterDocs `docs` under `/study-notes/`)
  const [siteName, setSiteName] = useState<string>("Teacher.co.ke");
  const [selectedThemeOverride, setSelectedThemeOverride] = useState<string>("auto");
  const [targetSiteId, setTargetSiteId] = useState<string>(() => settings?.sites?.[0]?.id || "");
  const [urlBasePrefix, setUrlBasePrefix] = useState<string>("");
  const [destinationConfig, setDestinationConfig] = useState<NotesPublishDestinationConfig>(() => ({
    ...DEFAULT_NOTES_DESTINATION,
  }));
  const [publishMode, setPublishMode] = useState<"draft" | "publish">("draft");
  const [modelMode, setModelMode] = useState<"balanced" | "quality" | "cost">("balanced");
  const [visualMode, setVisualMode] = useState<NotesVisualMode>("original_svg");
  const [generationSettings, setGenerationSettings] = useState<NotesGenerationSettings>(() => {
    const defaults: NotesGenerationSettings = {
      limitImagesPerDocument: false,
      maxImages: 200,
      imageDistributionMode: "auto",
      dryRunDiagrams: false,
      workedExamplesMode: "auto",
      customWorkedExamplesCount: 6,
      includeSubStrandExercises: true,
      subStrandExercisesCount: 5,
      assessmentTasksMode: "auto",
      assessmentTasksCount: 5,
      includeAnswerKey: true,
      queueAsBatchJob: false,
    };
    try {
      const raw = localStorage.getItem("eduauto_notes_gen_settings");
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          limitImagesPerDocument: Boolean(parsed?.limitImagesPerDocument ?? defaults.limitImagesPerDocument),
          maxImages: Math.max(1, Math.min(200, Number(parsed?.maxImages ?? defaults.maxImages) || 200)),
          imageDistributionMode: (["auto", "unlimited", "custom"].includes(parsed?.imageDistributionMode)
            ? parsed.imageDistributionMode
            : defaults.imageDistributionMode) as ImageDistributionMode,
          dryRunDiagrams: Boolean(parsed?.dryRunDiagrams ?? defaults.dryRunDiagrams),
          workedExamplesMode: (["auto", "standard", "extended", "unlimited", "custom"].includes(parsed?.workedExamplesMode)
            ? parsed.workedExamplesMode
            : defaults.workedExamplesMode) as WorkedExamplesMode,
          customWorkedExamplesCount: Math.max(
            1,
            Math.min(20, Number(parsed?.customWorkedExamplesCount ?? defaults.customWorkedExamplesCount) || 6)
          ),
          includeSubStrandExercises: Boolean(
            parsed?.includeSubStrandExercises ?? defaults.includeSubStrandExercises
          ),
          subStrandExercisesCount: Math.max(
            0,
            Math.min(20, Number(parsed?.subStrandExercisesCount ?? defaults.subStrandExercisesCount) || 0)
          ),
          assessmentTasksMode: (["auto", "standard", "comprehensive"].includes(parsed?.assessmentTasksMode)
            ? parsed.assessmentTasksMode
            : defaults.assessmentTasksMode) as AssessmentTasksMode,
          assessmentTasksCount: Math.max(
            0,
            Math.min(20, Number(parsed?.assessmentTasksCount ?? defaults.assessmentTasksCount) || 0)
          ),
          includeAnswerKey: Boolean(parsed?.includeAnswerKey ?? defaults.includeAnswerKey),
          queueAsBatchJob: Boolean(parsed?.queueAsBatchJob ?? defaults.queueAsBatchJob),
        };
      }
    } catch {
      // ignore localStorage read failures
    }
    return defaults;
  });
  useEffect(() => {
    try {
      localStorage.setItem("eduauto_notes_gen_settings", JSON.stringify(generationSettings));
    } catch {
      // ignore localStorage write failures
    }
  }, [generationSettings]);
  const [regeneratingDiagramsKey, setRegeneratingDiagramsKey] = useState<string | null>(null);
  const [retryingSectionsKey, setRetryingSectionsKey] = useState<string | null>(null);
  const [downloadingDocxKey, setDownloadingDocxKey] = useState<string | null>(null);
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
  const [resumingJobId, setResumingJobId] = useState<string | null>(null);
  const [elapsedTick, setElapsedTick] = useState<number>(() => Date.now());
  const draftsRef = useRef<ArticleDraft[]>(drafts);
  useEffect(() => {
    draftsRef.current = drafts;
  }, [drafts]);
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
  const [studioUnit, setStudioUnit] = useState<{
    job: NotesGenerationJob;
    unit: NotesGenerationUnitResult;
  } | null>(null);
  const [secondaryUnit, setSecondaryUnit] = useState<{
    job: NotesGenerationJob;
    unit: NotesGenerationUnitResult;
  } | null>(null);
  const handleJobUpdatedFromModal = useCallback(
    (updatedJob: NotesGenerationJob, updatedUnit: NotesGenerationUnitResult) => {
      setJobs((prev) => prev.map((j) => (j.id === updatedJob.id ? updatedJob : j)));
      setStudioUnit((prev) =>
        prev && prev.job.id === updatedJob.id && prev.unit.unitId === updatedUnit.unitId
          ? { job: updatedJob, unit: updatedUnit }
          : prev
      );
      setSecondaryUnit((prev) =>
        prev && prev.job.id === updatedJob.id && prev.unit.unitId === updatedUnit.unitId
          ? { job: updatedJob, unit: updatedUnit }
          : prev
      );
      setPreviewUnit((prev) =>
        prev && prev.job.id === updatedJob.id && prev.unit.unitId === updatedUnit.unitId
          ? { job: updatedJob, unit: updatedUnit }
          : prev
      );
    },
    []
  );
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

  const {
    permission: alertPermission,
    requestPermission: requestAlertPermission,
    fireSystemNotification,
  } = useCompletionAlerts();
  const prevJobStatusMapRef = useRef<Map<string, NotesGenerationJob["status"]>>(new Map());

  const reconcileJobsSideEffects = useCallback(
    (nextJobs: NotesGenerationJob[], authoritative = false) => {
      if (!Array.isArray(nextJobs)) return;
      syncJobsToIdb(nextJobs).catch(() => {});

      const prevMap = prevJobStatusMapRef.current;
      const isInitialSnapshot = prevMap.size === 0;
      for (const job of nextJobs) {
        if (!job?.id) continue;
        const prevStatus = prevMap.get(job.id);
        const wasActive = prevStatus === "pending" || prevStatus === "processing";
        if (!isInitialSnapshot && wasActive && (job.status === "completed" || job.status === "failed")) {
          const subjectLabel = [job.hierarchy?.grade || job.level, job.hierarchy?.subject || job.subject]
            .filter(Boolean)
            .join(" ")
            .trim() || job.fileName;
          const isError = job.status === "failed";
          const title = isError ? "EduAuto Post Stopped" : "EduAuto Post Complete";
          const body = isError
            ? `${subjectLabel} encountered an error. Tap Resume Generation to continue.`
            : `${subjectLabel} is ready to download.`;
          setCompletionToast({
            id: `${job.id}_${Date.now()}`,
            title,
            body,
            isError,
            jobId: job.id,
          });
          fireSystemNotification({
            title,
            body,
            isError,
            tag: `eduauto-job-${job.id}`,
          }).catch(() => {});
        }
        prevMap.set(job.id, job.status);
      }

      // Sync slot statuses & saved outlines with latest job progress
      const jobById = new Map(nextJobs.map((j) => [j.id, j]));
      const jobBySession = new Map<string, NotesGenerationJob>();
      for (const j of nextJobs) {
        if (j.sessionId && !jobBySession.has(j.sessionId)) {
          jobBySession.set(j.sessionId, j);
        }
      }

      setSubjectSlots((prevSlots) => {
        let changed = false;
        const updated = prevSlots.map((slot) => {
          const linkedJob =
            (slot.jobId ? jobById.get(slot.jobId) : undefined) ||
            (slot.sessionId ? jobBySession.get(slot.sessionId) : undefined);
          if (!linkedJob) {
            if (authoritative && slot.status === "Generating") {
              changed = true;
              const nextSlot: PersistedSubjectSlot = {
                ...slot,
                status: "Error",
                errorMsg: "Job stopped or cleared on server after restart. Click Resume or Re-Parse.",
                updatedAt: Date.now(),
              };
              savePersistedSubjectSlot(nextSlot).catch(() => {});
              return nextSlot;
            }
            return slot;
          }
          const nextSlotStatus: SubjectSlotStatus =
            linkedJob.status === "pending" || linkedJob.status === "processing"
              ? "Generating"
              : linkedJob.status === "completed"
              ? "Completed"
              : linkedJob.status === "failed" || linkedJob.status === "cancelled"
              ? "Error"
              : slot.status;
          if (slot.status !== nextSlotStatus || slot.jobId !== linkedJob.id) {
            changed = true;
            const nextSlot: PersistedSubjectSlot = {
              ...slot,
              jobId: linkedJob.id,
              status: nextSlotStatus,
              errorMsg: linkedJob.status === "failed" ? linkedJob.error || "Generation paused/failed" : undefined,
              updatedAt: Date.now(),
            };
            savePersistedSubjectSlot(nextSlot).catch(() => {});
            return nextSlot;
          }
          return slot;
        });
        return changed ? updated : prevSlots;
      });

      setSavedOutlines((prevOutlines) => {
        let changed = false;
        const nextOutlines = prevOutlines.map((o) => {
          const linked = jobBySession.get(o.id);
          if (!linked) {
            if (
              authoritative &&
              (o.lastJobStatus === "pending" || o.lastJobStatus === "processing")
            ) {
              changed = true;
              const nextRec: PersistedSavedOutline = {
                ...o,
                lastJobStatus: "failed",
                updatedAt: Date.now(),
              };
              saveOutlineToIdb(o.session, {
                slotIndex: o.slotIndex,
                lastJobId: o.lastJobId,
                lastJobStatus: "failed",
                completedStrands: o.completedStrands,
                totalStrands: o.totalStrands,
              }).catch(() => {});
              return nextRec;
            }
            return o;
          }
          const completedStrands = linked.results.filter(
            (r) => r.status === "done" || r.status === "skipped"
          ).length;
          if (
            o.lastJobId !== linked.id ||
            o.lastJobStatus !== linked.status ||
            o.completedStrands !== completedStrands
          ) {
            changed = true;
            const nextRec: PersistedSavedOutline = {
              ...o,
              lastJobId: linked.id,
              lastJobStatus: linked.status,
              completedStrands,
              totalStrands: linked.results.length,
              updatedAt: Date.now(),
            };
            saveOutlineToIdb(o.session, {
              slotIndex: o.slotIndex,
              lastJobId: linked.id,
              lastJobStatus: linked.status,
              completedStrands,
              totalStrands: linked.results.length,
            }).catch(() => {});
            return nextRec;
          }
          return o;
        });
        return changed ? nextOutlines : prevOutlines;
      });
    },
    [fireSystemNotification]
  );

  // Instant IndexedDB hydration on mount before/alongside server fetch
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [slots, outlines, idbJobs] = await Promise.all([
        loadPersistedSubjectSlots(),
        loadSavedOutlinesFromIdb(userId || undefined),
        loadResumableJobsFromIdb(userId || undefined),
      ]);
      if (cancelled) return;
      setSubjectSlots(slots);
      setSavedOutlines(outlines);
      setIdbResumableJobs(idbJobs);
      if (outlines.length > 0) {
        const outlineSessions = outlines.map((o) => o.session).filter(Boolean);
        setSessions((prev) => {
          const map = new Map<string, NotesExtractionSession>();
          for (const s of [...prev, ...outlineSessions]) {
            if (s?.id && !map.has(s.id)) map.set(s.id, s);
          }
          return Array.from(map.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        });
        if (!activeSessionRef.current && outlineSessions[0]) {
          setActiveSession(outlineSessions[0]);
        }
      }
      if (idbJobs.length > 0) {
        setJobs((prev) => (prev.length > 0 ? prev : idbJobs.map((j) => j.job)));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const loadWorkspaceData = useCallback(async () => {
    if (!userId) {
      setLoadingInitial(false);
      return;
    }
    try {
      const [sessList, jobList, idbOutlines] = await Promise.all([
        listNotesSessionsApi(userId, isSuperAdmin),
        fetchNotesJobsApi(userId, isSuperAdmin),
        loadSavedOutlinesFromIdb(userId),
      ]);

      // Merge server sessions with IndexedDB outlines so parsed outlines are never lost
      const mergedMap = new Map<string, NotesExtractionSession>();
      for (const s of sessList) {
        if (s?.id) {
          mergedMap.set(s.id, s);
          saveOutlineToIdb(s).catch(() => {});
        }
      }
      for (const o of idbOutlines) {
        if (o?.session?.id && !mergedMap.has(o.session.id)) {
          mergedMap.set(o.session.id, o.session);
        }
      }
      const mergedSessions = Array.from(mergedMap.values()).sort(
        (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
      );
      setSessions(mergedSessions);
      const refreshedOutlines = await loadSavedOutlinesFromIdb(userId);
      setSavedOutlines(refreshedOutlines);

      if (!activeSessionRef.current && mergedSessions.length > 0) {
        setActiveSession(mergedSessions[0]);
      }
      setJobs(jobList);
      reconcileJobsSideEffects(jobList, true);
    } catch (err: any) {
      console.warn("Failed loading Notes-to-Posts workspace:", err);
    } finally {
      setLoadingInitial(false);
    }
  }, [userId, isSuperAdmin, reconcileJobsSideEffects]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  const hasActiveJobs = useMemo(
    () => jobs.some((j) => j.status === "pending" || j.status === "processing"),
    [jobs]
  );

  const anySlotParsing = useMemo(
    () => subjectSlots.some((s) => s.status === "Parsing"),
    [subjectSlots]
  );

  const wakeLockState = useScreenWakeLock(
    isExtracting || anySlotParsing || hasActiveJobs || isQueueingBulk || isStartingJob || isStartingAllSlots
  );

  const resumableJobsList = useMemo(() => {
    const map = new Map<string, PersistedResumableJob>();
    for (const j of jobs) {
      if (!j?.id) continue;
      if (isJobResumableSnapshot(j)) {
        const completedStrands = j.results.filter((r) => r.status === "done" || r.status === "skipped").length;
        const erroredStrands = j.results.filter((r) => r.status === "error").length;
        map.set(j.id, {
          jobId: j.id,
          userId: j.userId,
          sessionId: j.sessionId,
          subject: j.hierarchy?.subject || j.subject || "Curriculum Notes",
          grade: j.hierarchy?.grade || j.level || "Grade 11",
          fileName: j.fileName,
          status: j.status,
          completedStrands,
          totalStrands: j.results.length,
          erroredStrands,
          outline: j.results.map((r) => ({
            unitId: r.unitId,
            code: r.subStrandCode,
            title: r.title,
            status: r.status,
          })),
          generatedContent: j.results,
          job: j,
          updatedAt: j.updatedAt || Date.now(),
        });
      }
    }
    for (const ij of idbResumableJobs) {
      if (!ij?.jobId || map.has(ij.jobId)) continue;
      if (isJobResumableSnapshot(ij.job)) {
        map.set(ij.jobId, ij);
      }
    }
    return Array.from(map.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }, [jobs, idbResumableJobs]);

  const syncJobsAndDraftsNow = useCallback(async () => {
    if (!userId) return;
    try {
      const res = await syncNotesJobsToDrafts({
        userId,
        isSuperAdmin,
        currentDrafts: draftsRef.current,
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
      reconcileJobsSideEffects(res.jobs, true);
    } catch {
      // ignore poll glitch
    }
  }, [userId, isSuperAdmin, setDrafts, reconcileJobsSideEffects]);

  // Poll active jobs automatically every 3s without resetting timer when drafts change
  useEffect(() => {
    if (!userId || !hasActiveJobs) return;
    let cancelled = false;
    const pollNow = async () => {
      if (cancelled) return;
      await syncJobsAndDraftsNow();
    };

    const timer = setInterval(pollNow, 3000);
    const clockTimer = setInterval(() => setElapsedTick(Date.now()), 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      clearInterval(clockTimer);
    };
  }, [userId, hasActiveJobs, syncJobsAndDraftsNow]);

  // Immediately re-sync jobs & IndexedDB when waking tab / unlocking phone screen
  useEffect(() => {
    if (typeof document === "undefined" || !userId) return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        syncJobsAndDraftsNow();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [userId, syncJobsAndDraftsNow]);

  const updateSlotAndPersist = useCallback(
    (slotIdx: 0 | 1 | 2, updater: (prev: PersistedSubjectSlot) => PersistedSubjectSlot) => {
      setSubjectSlots((prev) =>
        prev.map((s) => {
          if (s.slotIndex !== slotIdx) return s;
          const next = updater(s);
          savePersistedSubjectSlot(next).catch(() => {});
          return next;
        })
      );
    },
    []
  );

  const handleSlotFilesAdded = (
    slotIdx: 0 | 1 | 2,
    kind: "notes" | "curriculum",
    fileList: FileList | File[] | null
  ) => {
    if (!fileList) return;
    const incoming = Array.from(fileList).filter(Boolean);
    if (incoming.length === 0) return;
    setSlotFiles((prev) => {
      const next = prev.map((entry, idx) =>
        idx === slotIdx
          ? {
              ...entry,
              [kind]: [...entry[kind], ...incoming],
            }
          : entry
      );
      const target = next[slotIdx];
      updateSlotAndPersist(slotIdx, (s) => ({
        ...s,
        notesFileNames: target.notes.map((f) => f.name),
        curriculumFileNames: target.curriculum.map((f) => f.name),
        errorMsg: undefined,
      }));
      return next;
    });
    setErrorMsg("");
    setNoticeMsg("");
  };

  const handleRemoveSlotFile = (
    slotIdx: 0 | 1 | 2,
    kind: "notes" | "curriculum",
    fileIndex: number
  ) => {
    setSlotFiles((prev) => {
      const next = prev.map((entry, idx) =>
        idx === slotIdx
          ? {
              ...entry,
              [kind]: entry[kind].filter((_, fIdx) => fIdx !== fileIndex),
            }
          : entry
      );
      const target = next[slotIdx];
      updateSlotAndPersist(slotIdx, (s) => ({
        ...s,
        notesFileNames: target.notes.map((f) => f.name),
        curriculumFileNames: target.curriculum.map((f) => f.name),
      }));
      return next;
    });
  };

  const handleClearSlot = (slotIdx: 0 | 1 | 2) => {
    setSlotFiles((prev) =>
      prev.map((entry, idx) => (idx === slotIdx ? { notes: [], curriculum: [] } : entry))
    );
    updateSlotAndPersist(slotIdx, () => ({
      slotIndex: slotIdx,
      subjectLabel: "",
      gradeLabel: "",
      status: "Idle",
      notesFileNames: [],
      curriculumFileNames: [],
      session: null,
      sessionId: undefined,
      jobId: undefined,
      errorMsg: undefined,
      updatedAt: Date.now(),
    }));
  };

  const [showDrivePicker, setShowDrivePicker] = useState(false);
  const [driveFiles, setDriveFiles] = useState<any[]>([]);
  const [isFetchingDrive, setIsFetchingDrive] = useState(false);
  const isConnectingDriveRef = useRef(false);

  const ensureGoogleDriveToken = async (includeReadonly: boolean): Promise<string | null> => {
    const existing = getGoogleDriveToken();
    if (existing) return existing;
    if (isConnectingDriveRef.current) return null;
    isConnectingDriveRef.current = true;
    try {
      const provider = new GoogleAuthProvider();
      if (includeReadonly) {
        provider.addScope("https://www.googleapis.com/auth/drive.readonly");
      }
      provider.addScope("https://www.googleapis.com/auth/drive.file");
      const result = await signInWithGooglePopupSafe(provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const accessToken = credential?.accessToken || "";
      if (!accessToken) {
        throw new Error("No access token obtained from Google Drive.");
      }
      setGoogleDriveToken(accessToken);
      return accessToken;
    } catch (err: any) {
      setErrorMsg("Google Drive connection failed: " + (err?.message || "Sign-in cancelled"));
      return null;
    } finally {
      isConnectingDriveRef.current = false;
    }
  };

  const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  };

  const handleOpenGoogleDrivePicker = async () => {
    const currentToken = await ensureGoogleDriveToken(true);
    if (!currentToken) return;

    setShowDrivePicker(true);
    setIsFetchingDrive(true);
    try {
      const res = await fetch("https://www.googleapis.com/drive/v3/files?pageSize=40&fields=files(id,name,mimeType,webViewLink,size)", {
        headers: { Authorization: `Bearer ${currentToken}` },
      });
      const data = await res.json();
      if (res.status === 401) {
        clearGoogleDriveToken();
        throw new Error("Google Drive session expired. Please reconnect and try again.");
      }
      if (!res.ok) throw new Error(data?.error?.message || "Failed to list Google Drive files");
      setDriveFiles(data.files || []);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to fetch Google Drive files");
    } finally {
      setIsFetchingDrive(false);
    }
  };

  const handleImportDriveFile = async (fileItem: any) => {
    const token = getGoogleDriveToken();
    if (!token) {
      setErrorMsg("Google Drive session expired. Please click Import from Google Drive again.");
      return;
    }
    try {
      setIsExtracting(true);
      setShowDrivePicker(false);
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileItem.id}?alt=media`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        clearGoogleDriveToken();
        throw new Error("Google Drive session expired. Please reconnect.");
      }
      if (!res.ok) throw new Error("Failed to download file from Google Drive");
      const blob = await res.blob();
      const file = new File([blob], fileItem.name, { type: fileItem.mimeType || "application/pdf" });
      handleSlotFilesAdded(activeDriveSlotIndex, "notes", [file]);
      setNoticeMsg(
        `Imported "${fileItem.name}" into Slot ${activeDriveSlotIndex + 1} (Notes / Draft). Click Parse Outline on Slot ${activeDriveSlotIndex + 1}.`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to import file from Google Drive");
    } finally {
      setIsExtracting(false);
    }
  };

  const handleDownloadUnitDocx = async (
    u: NotesGenerationUnitResult,
    job: NotesGenerationJob
  ) => {
    const key = `${job.id}_${u.unitId}`;
    if (downloadingDocxKey === key) return;
    setDownloadingDocxKey(key);
    try {
      const grade = job.hierarchy?.grade || job.level || "Grade 11";
      const subject = job.hierarchy?.subject || job.subject || "Curriculum Notes";
      const exportTheme = resolveExportTheme(selectedThemeOverride, grade, subject);
      const mode: NotesOriginalityMode = job.originalityMode || originalityMode;
      const packaging: NotesOutputPackaging = job.outputPackaging || outputPackaging;
      console.log("EduAuto DOCX Export:", {
        selectedThemeOverride: exportTheme.selectedThemeOverride,
        resolvedThemeId: exportTheme.resolvedThemeId,
        secondaryHex: exportTheme.secondaryHex,
        grade,
        subject,
        fontPt: exportTheme.fontPt,
        lineSpacing: exportTheme.lineSpacing,
      });

      const res = await fetch("/api/notes/download-docx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          unit: u,
          hierarchy: job.hierarchy || { grade, subject },
          siteName: siteName || job.siteName || "Teacher.co.ke",
          selectedThemeOverride: exportTheme.selectedThemeOverride,
          mode,
          outputPackaging: packaging,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || "Failed to generate .docx document");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const safeFile = buildCleanExportFilename({
        grade,
        subject,
        slug: u.slug,
        title: u.title,
        ext: "docx",
      });
      a.download = safeFile;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setNoticeMsg(`Downloaded "${u.title}" as A4 .docx (${exportTheme.theme.label}).`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to download .docx");
    } finally {
      setDownloadingDocxKey(null);
    }
  };

  const handleDownloadJobZip = async (job: NotesGenerationJob) => {
    if (!userId || downloadingZipJobId === job.id) return;
    setDownloadingZipJobId(job.id);
    setErrorMsg("");
    try {
      const grade = job.hierarchy?.grade || job.level || "Grade 11";
      const subject = job.hierarchy?.subject || job.subject || "Curriculum Notes";
      const exportTheme = resolveExportTheme(selectedThemeOverride, grade, subject);
      console.log("EduAuto DOCX Export:", {
        selectedThemeOverride: exportTheme.selectedThemeOverride,
        resolvedThemeId: exportTheme.resolvedThemeId,
        secondaryHex: exportTheme.secondaryHex,
        grade,
        subject,
        fontPt: exportTheme.fontPt,
        lineSpacing: exportTheme.lineSpacing,
      });
      const blob = await downloadJobZipApi({
        jobId: job.id,
        userId,
        isSuperAdmin,
        siteName: siteName || job.siteName || "Teacher.co.ke",
        mode: job.originalityMode || originalityMode,
        outputPackaging: "split",
        selectedThemeOverride: exportTheme.selectedThemeOverride,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = buildCleanExportFilename({
        grade,
        subject,
        slug: "study-pack",
        ext: "zip",
      });
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setNoticeMsg(`Downloaded all completed .docx lessons for "${job.fileName}" (${exportTheme.theme.label}) as a .zip archive.`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to create .zip download.");
    } finally {
      setDownloadingZipJobId(null);
    }
  };

  const handleDownloadBookDocx = async (job: NotesGenerationJob) => {
    if (!userId || downloadingBookJobId === job.id) return;
    setDownloadingBookJobId(job.id);
    setErrorMsg("");
    try {
      const grade = job.hierarchy?.grade || job.level || "Grade 11";
      const subject = job.hierarchy?.subject || job.subject || "Curriculum Notes";
      const exportTheme = resolveExportTheme(selectedThemeOverride, grade, subject);
      const blob = await downloadBookDocxApi({
        jobId: job.id,
        userId,
        isSuperAdmin,
        siteName: siteName || job.siteName || "Teacher.co.ke",
        mode: job.originalityMode || originalityMode,
        selectedThemeOverride: exportTheme.selectedThemeOverride,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = buildCleanExportFilename({
        grade,
        subject,
        slug: "complete-study-book",
        ext: "docx",
      });
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setNoticeMsg(`Downloaded Complete Book (.docx) with front matter, strand page breaks & end-of-book examination for "${job.fileName}".`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to download Complete Book (.docx).");
    } finally {
      setDownloadingBookJobId(null);
    }
  };

  const handlePolishBookDocx = async (job: NotesGenerationJob) => {
    if (!userId || polishingBookJobId === job.id) return;
    setPolishingBookJobId(job.id);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const grade = job.hierarchy?.grade || job.level || "Grade 11";
      const subject = job.hierarchy?.subject || job.subject || "Curriculum Notes";
      const exportTheme = resolveExportTheme(selectedThemeOverride, grade, subject);
      const { blob, fileName, qaStats } = await polishBookDocxApi({
        jobId: job.id,
        userId,
        isSuperAdmin,
        siteName: siteName || job.siteName || "Teacher.co.ke",
        mode: job.originalityMode || originalityMode,
        selectedThemeOverride: exportTheme.selectedThemeOverride,
        designTheme: exportTheme.resolvedThemeId,
      });
      if (qaStats) {
        setQaPolishStatsByJob((prev) => ({ ...prev, [job.id]: qaStats }));
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setNoticeMsg(
        `Final KICD QA Polish complete for "${job.fileName}"${
          qaStats
            ? ` (${qaStats.unitsAudited} units audited, ${qaStats.spacingAndLatexFixes} LaTeX/escape fixes, ${qaStats.verifiedFigures} verified figures).`
            : "."
        }`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to run Final KICD QA Polish (.docx).");
    } finally {
      setPolishingBookJobId(null);
    }
  };

  const handleRegenerateUnitDiagrams = async (
    u: NotesGenerationUnitResult,
    job: NotesGenerationJob
  ) => {
    const key = `${job.id}_${u.unitId}`;
    if (regeneratingDiagramsKey === key) return;
    setRegeneratingDiagramsKey(key);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const exportTheme = resolveExportTheme(
        selectedThemeOverride,
        job.hierarchy?.grade || job.level,
        job.hierarchy?.subject || job.subject
      );
      const effectiveGenSettings = job.generationSettings || generationSettings;
      const computedMaxDiagrams =
        effectiveGenSettings.limitImagesPerDocument || effectiveGenSettings.imageDistributionMode === "custom"
          ? Math.max(1, Math.min(200, effectiveGenSettings.maxImages))
          : undefined;
      const data = await regenerateUnitDiagramsApi({
        jobId: job.id,
        unitId: u.unitId,
        userId,
        isSuperAdmin,
        designTheme: exportTheme.resolvedThemeId,
        ...(typeof computedMaxDiagrams === "number" ? { maxDiagrams: computedMaxDiagrams } : {}),
        generationSettings: effectiveGenSettings,
      });
      if (data?.job?.id) {
        setJobs((prev) => prev.map((j) => (j.id === data.job.id ? data.job : j)));
      }
      if (previewUnit && previewUnit.unit.unitId === u.unitId && previewUnit.job.id === job.id) {
        setPreviewUnit({ job: data.job, unit: data.unit });
      }
      setNoticeMsg(
        `Generated ${data.unit?.mediaPlacements?.length || 0} original copyright-free diagram(s) for "${u.title}".`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to generate original diagrams.");
    } finally {
      setRegeneratingDiagramsKey(null);
    }
  };

  const handleRetryFailedSections = async (
    u: NotesGenerationUnitResult,
    job: NotesGenerationJob
  ) => {
    const key = `${job.id}_${u.unitId}`;
    if (retryingSectionsKey === key) return;
    setRetryingSectionsKey(key);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const data = await retryFailedUnitSectionsApi({
        jobId: job.id,
        unitId: u.unitId,
        userId,
        isSuperAdmin,
      });
      if (data?.job?.id) {
        setJobs((prev) => prev.map((j) => (j.id === data.job.id ? data.job : j)));
      }
      if (previewUnit && previewUnit.unit.unitId === u.unitId && previewUnit.job.id === job.id) {
        setPreviewUnit({ job: data.job, unit: data.unit });
      }
      if (studioUnit && studioUnit.unit.unitId === u.unitId && studioUnit.job.id === job.id) {
        setStudioUnit({ job: data.job, unit: data.unit });
      }
      setNoticeMsg(
        data.remainingErrors > 0
          ? `Resumed ${data.retriedCount} section(s) for "${u.title}", but ${data.remainingErrors} section(s) still need retry (check API quota/daily token limit in Settings and click Resume Failed Sections again).`
          : `Successfully resumed and repaired all ${data.retriedCount} incomplete section(s) for "${u.title}".`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to resume incomplete sections.");
    } finally {
      setRetryingSectionsKey(null);
    }
  };

  const handleSaveUnitToDrive = async (u: NotesGenerationUnitResult, job: NotesGenerationJob) => {
    const currentToken = await ensureGoogleDriveToken(false);
    if (!currentToken) return;

    try {
      const grade = job.hierarchy?.grade || job.level || "Grade 11";
      const subject = job.hierarchy?.subject || job.subject || "Curriculum Notes";
      const exportTheme = resolveExportTheme(selectedThemeOverride, grade, subject);
      const mode: NotesOriginalityMode = job.originalityMode || originalityMode;
      const packaging: NotesOutputPackaging = job.outputPackaging || outputPackaging;
      console.log("EduAuto DOCX Export:", {
        selectedThemeOverride: exportTheme.selectedThemeOverride,
        resolvedThemeId: exportTheme.resolvedThemeId,
        secondaryHex: exportTheme.secondaryHex,
        grade,
        subject,
        fontPt: exportTheme.fontPt,
        lineSpacing: exportTheme.lineSpacing,
      });

      const res = await fetch("/api/notes/download-docx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          unit: u,
          hierarchy: job.hierarchy || { grade, subject },
          siteName: siteName || job.siteName || "Teacher.co.ke",
          selectedThemeOverride: exportTheme.selectedThemeOverride,
          mode,
          outputPackaging: packaging,
        }),
      });
      if (!res.ok) throw new Error("Failed to generate .docx document");
      const arrayBuffer = await res.arrayBuffer();
      const base64Data = arrayBufferToBase64(arrayBuffer);
      const fileName = buildCleanExportFilename({
        grade,
        subject,
        slug: u.slug,
        title: u.title,
        ext: "docx",
      });

      const uploadRes = await fetch("/api/drive/upload-buffer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: currentToken,
          fileName,
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          base64Data,
        }),
      });
      const uploadData = await uploadRes.json();
      if (uploadRes.status === 401) {
        clearGoogleDriveToken();
        throw new Error("Google Drive session expired. Please reconnect and try again.");
      }
      if (!uploadRes.ok) throw new Error(uploadData?.error || "Failed to upload to Google Drive");
      setNoticeMsg(`Saved "${u.title}" (.docx) to Google Drive successfully!`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to save to Google Drive");
    }
  };

  const persistExtractedSession = useCallback(
    async (session: NotesExtractionSession, slotIndex?: 0 | 1 | 2) => {
      if (!session?.id) return;
      setActiveSession(session);
      setSessions((prev) => [session, ...prev.filter((s) => s && s.id !== session.id)]);
      await saveOutlineToIdb(session, slotIndex !== undefined ? { slotIndex } : undefined);
      const updatedOutlines = await loadSavedOutlinesFromIdb(userId || undefined);
      setSavedOutlines(updatedOutlines);
    },
    [userId]
  );

  const handleParseSlot = async (slotIdx: 0 | 1 | 2): Promise<NotesExtractionSession | null> => {
    if (!userId) return null;
    const filesForSlot = slotFiles[slotIdx];
    const slot = subjectSlots[slotIdx];
    const hasNotes = filesForSlot.notes.length > 0;
    const hasDesign = filesForSlot.curriculum.length > 0;
    if (!hasNotes && !hasDesign) {
      setErrorMsg(`Slot ${slotIdx + 1}: Add a Notes/Draft file, a KICD Curriculum Design, or both.`);
      return null;
    }

    const effectiveMode: NotesInputMode =
      hasNotes && hasDesign
        ? "HYBRID_DUAL_INPUT"
        : hasDesign
        ? "KICD_CURRICULUM_DESIGN"
        : "SAMPLE_EXISTING_NOTES";

    const totalCount = filesForSlot.notes.length + filesForSlot.curriculum.length;
    const effectivePackaging: NotesOutputPackaging =
      effectiveMode !== "HYBRID_DUAL_INPUT" && totalCount > 1 && outputPackaging === "single"
        ? "merge"
        : outputPackaging;

    updateSlotAndPersist(slotIdx, (s) => ({
      ...s,
      status: "Parsing",
      inputMode: effectiveMode,
      errorMsg: undefined,
    }));
    setIsExtracting(true);
    setErrorMsg("");
    setNoticeMsg("");

    try {
      const session = await extractNotesDocumentApi({
        userId,
        files:
          effectiveMode === "HYBRID_DUAL_INPUT"
            ? undefined
            : effectiveMode === "KICD_CURRICULUM_DESIGN"
            ? filesForSlot.curriculum
            : filesForSlot.notes,
        blueprintFiles: effectiveMode === "HYBRID_DUAL_INPUT" ? filesForSlot.curriculum : undefined,
        referenceFiles: effectiveMode === "HYBRID_DUAL_INPUT" ? filesForSlot.notes : undefined,
        inputMode: effectiveMode,
        levelOverride: slot.gradeLabel.trim() || levelOverride || undefined,
        subjectOverride: slot.subjectLabel.trim() || subjectOverride || undefined,
        resourceTypeOverride: resourceTypeOverride || undefined,
        schoolLevelOverride: schoolLevelOverride || undefined,
        splitMode,
        outputPackaging: effectivePackaging,
        autoMergeShortUnits: autoMergeShortOnExtract,
        autoMergeMinWords,
        kicdReference: kicdReference || undefined,
      });

      const resolvedGrade = session.hierarchy?.grade || session.level || slot.gradeLabel;
      const resolvedSubject = session.hierarchy?.subject || session.subject || slot.subjectLabel;

      updateSlotAndPersist(slotIdx, (s) => ({
        ...s,
        gradeLabel: resolvedGrade,
        subjectLabel: resolvedSubject,
        status: "Parsed",
        inputMode: session.inputMode || effectiveMode,
        sessionId: session.id,
        session,
        errorMsg: undefined,
      }));

      await persistExtractedSession(session, slotIdx);
      setNoticeMsg(
        `Slot ${slotIdx + 1} (${resolvedGrade} ${resolvedSubject}) parsed ${session.units.length} unit(s) and saved to Outlines History.`
      );
      await logActivity(
        "notes_extract",
        `Extracted Slot ${slotIdx + 1} "${session.fileName}" (${session.units.length} units, mode: ${session.inputMode || effectiveMode})`
      );
      return session;
    } catch (err: any) {
      const msg = err?.message || `Slot ${slotIdx + 1} parsing failed.`;
      updateSlotAndPersist(slotIdx, (s) => ({
        ...s,
        status: "Error",
        errorMsg: msg,
      }));
      setErrorMsg(msg);
      return null;
    } finally {
      setIsExtracting(false);
    }
  };

  const handleParseReadySlots = async () => {
    for (const idx of [0, 1, 2] as const) {
      const f = slotFiles[idx];
      const s = subjectSlots[idx];
      if ((f.notes.length > 0 || f.curriculum.length > 0) && s.status !== "Parsed" && s.status !== "Generating") {
        await handleParseSlot(idx);
      }
    }
  };

  const handleImportDriveLink = async () => {
    if (!userId || !driveLinkInput.trim() || isExtracting) return;
    setIsExtracting(true);
    setErrorMsg("");
    setNoticeMsg("");
    setDriveLinkBlockedMsg("");
    try {
      const res = await importDriveLinkApi({
        userId,
        driveUrl: driveLinkInput.trim(),
        level: levelOverride || undefined,
        subject: subjectOverride || undefined,
        resourceType: resourceTypeOverride || undefined,
        schoolLevel: schoolLevelOverride || undefined,
        splitMode,
        outputPackaging,
        kicdReference: kicdReference || undefined,
      });
      if (!res.ok || !res.session) {
        setDriveLinkBlockedMsg(
          res.error ||
            "Google Drive blocked direct access. Make sure sharing is set to 'Anyone with the link can view' or paste extracted text below."
        );
        return;
      }
      await persistExtractedSession(res.session);
      setNoticeMsg(
        `Imported "${res.session.fileName}" from Google Drive link (${res.session.units.length} unit(s)) and saved to Outlines History.`
      );
    } catch (err: any) {
      setDriveLinkBlockedMsg(err?.message || "Failed to fetch Google Drive link.");
    } finally {
      setIsExtracting(false);
    }
  };

  const handleExtractPastedText = async () => {
    if (!userId || pastedRawText.trim().length < 40 || isExtracting) return;
    setIsExtracting(true);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const session = await extractTextNotesApi({
        userId,
        title: pastedTextTitle.trim() || "pasted-curriculum-notes",
        rawText: pastedRawText,
        level: levelOverride || undefined,
        subject: subjectOverride || undefined,
        resourceType: resourceTypeOverride || undefined,
        schoolLevel: schoolLevelOverride || undefined,
        splitMode,
        outputPackaging,
        kicdReference: kicdReference || undefined,
      });
      await persistExtractedSession(session);
      setNoticeMsg(`Extracted ${session.units.length} curriculum unit(s) from pasted text and saved to Outlines History.`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to extract pasted text.");
    } finally {
      setIsExtracting(false);
    }
  };

  const handleLookupKicd = async () => {
    if (isLookingUpKicd) return;
    setIsLookingUpKicd(true);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const ref = await lookupKicdCurriculumApi({
        level: kicdLevel,
        grade: kicdGrade,
        subject: kicdSubject,
        url: kicdUrl,
      });
      setKicdReference(ref);
      setLevelOverride(kicdGrade);
      setSubjectOverride(kicdSubject);
      setNoticeMsg(
        `Loaded KICD Curriculum Design reference for ${ref.grade} ${ref.subject}${ref.groundingUsed ? " (Search grounded)" : ""}. It will guide note generation & assessments.`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to look up KICD curriculum design.");
    } finally {
      setIsLookingUpKicd(false);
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
        saveOutlineToIdb(updated).then(async () => {
          setSavedOutlines(await loadSavedOutlinesFromIdb(userId || undefined));
        }).catch(() => {});
        setSubjectSlots((prevSlots) =>
          prevSlots.map((slot) => {
            if (slot.sessionId !== updated.id) return slot;
            const nextSlot = { ...slot, session: updated, updatedAt: Date.now() };
            savePersistedSubjectSlot(nextSlot).catch(() => {});
            return nextSlot;
          })
        );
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
        saveOutlineToIdb(updated).then(async () => {
          setSavedOutlines(await loadSavedOutlinesFromIdb(userId || undefined));
        }).catch(() => {});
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

  const handleStartGenerationForSession = async (
    targetSession: NotesExtractionSession,
    slotIdx?: 0 | 1 | 2
  ) => {
    if (!userId || !targetSession || isStartingJob) return;
    const selectedCount = targetSession.units.filter((u) => u.selected).length;
    if (selectedCount === 0) {
      setErrorMsg("Select at least one sub-strand/lesson unit before starting generation.");
      return;
    }
    if (destinationConfig.type === "custom" && !destinationConfig.customPostType?.trim()) {
      setErrorMsg("Enter a WordPress Custom Post Type REST base slug (e.g. lesson_notes) before starting.");
      return;
    }

    const sessHierarchy =
      targetSession.hierarchy ||
      buildDefaultHierarchy({
        level: targetSession.level,
        subject: targetSession.subject,
        fileName: targetSession.fileName,
        fileType: targetSession.fileType,
      });

    setIsStartingJob(true);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      saveSelectedPublisherId(selectedPublisherId);
      const publisher = resolvePublisherById(selectedPublisherId, publishers);
      const persona = personas.find((p) => p.id === selectedPersonaId);
      const normalizedDest = normalizeDestinationConfig(destinationConfig);
      const exportTheme = resolveExportTheme(
        selectedThemeOverride,
        sessHierarchy.grade,
        sessHierarchy.subject
      );
      const activeSite = settings?.sites?.find((s) => s.id === targetSiteId) || settings?.sites?.[0];
      const job = await createNotesJobApi({
        userId,
        sessionId: targetSession.id,
        siteName,
        siteLogoUrl: activeSite?.brandAssets?.logoUrl,
        targetSiteId,
        urlBasePrefix,
        destination: normalizedDest,
        hierarchy: sessHierarchy,
        publishMode,
        publisherId: publisher.id,
        publisherProfile: publisher,
        personaId: persona?.id,
        personaInstructions: persona?.instructions,
        modelMode,
        designTheme: exportTheme.resolvedThemeId,
        visualMode,
        originalityMode,
        outputPackaging: targetSession.outputPackaging || outputPackaging,
        generationSettings,
        kicdReference: kicdReference || targetSession.kicdReference,
        optimization,
      });

      if (job?.id) {
        setJobs((prev) => [job, ...prev.filter((j) => j && j.id !== job.id)]);
        saveJobToIdb(job).catch(() => {});
        reconcileJobsSideEffects([job]);
        if (slotIdx !== undefined) {
          updateSlotAndPersist(slotIdx, (s) => ({
            ...s,
            status: "Generating",
            jobId: job.id,
            errorMsg: undefined,
          }));
        }
      }
      if (targetSiteId) {
        setJobsSiteId(targetSiteId);
        setJobsSiteOverridden(false);
      }
      setShowOutlinesDrawer(false);
      setActiveSubTab("jobs");
      setNoticeMsg(
        `Started background curriculum batch for ${selectedCount} lessons (${sessHierarchy.grade} ${sessHierarchy.subject}) targeting ${describeDestinationLabel(normalizedDest)}.`
      );
      setTimeout(() => {
        fetchNotesJobsApi(userId, isSuperAdmin)
          .then((latest) => {
            if (latest.length > 0) {
              setJobs(latest);
              reconcileJobsSideEffects(latest);
            }
          })
          .catch(() => {});
      }, 1000);
      await logActivity(
        "notes_job_start",
        `Started Notes-to-Posts batch for "${targetSession.fileName}" (${selectedCount} lessons → ${normalizedDest.type})`
      );
    } catch (err: any) {
      const rawMsg = err?.message || "Failed to start Notes-to-Posts generation job.";
      const isMissingSession = /extracted notes session not found/i.test(rawMsg);
      const friendlyMsg = isMissingSession
        ? `This parsed outline's source file is no longer on the server (e.g. after a restart). Please re-upload or click "Re-Parse" for "${targetSession.fileName}".`
        : rawMsg;
      if (isMissingSession && slotIdx !== undefined) {
        updateSlotAndPersist(slotIdx, (s) => ({
          ...s,
          status: "Error",
          errorMsg: "Source session expired on server — re-upload or click Re-Parse.",
        }));
      }
      setErrorMsg(friendlyMsg);
    } finally {
      setIsStartingJob(false);
    }
  };

  const handleStartGenerationJob = async () => {
    if (!activeSession) return;
    await handleStartGenerationForSession(activeSession);
  };

  const handleStartAllParsedSlots = async () => {
    if (!userId || isStartingAllSlots) return;
    if (destinationConfig.type === "custom" && !destinationConfig.customPostType?.trim()) {
      setErrorMsg("Enter a WordPress Custom Post Type REST base slug before starting all slots.");
      return;
    }

    setIsStartingAllSlots(true);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const readySessions: Array<{ slotIdx: 0 | 1 | 2; session: NotesExtractionSession }> = [];
      for (const idx of [0, 1, 2] as const) {
        const slot = subjectSlots[idx];
        const files = slotFiles[idx];
        if (slot.session && slot.status !== "Generating") {
          if (slot.session.units.some((u) => u.selected)) {
            readySessions.push({ slotIdx: idx, session: slot.session });
          }
        } else if ((files.notes.length > 0 || files.curriculum.length > 0) && slot.status !== "Generating") {
          const parsedSess = await handleParseSlot(idx);
          if (parsedSess && parsedSess.units.some((u) => u.selected)) {
            readySessions.push({ slotIdx: idx, session: parsedSess });
          }
        }
      }

      if (readySessions.length === 0) {
        setErrorMsg("Add and parse at least 1 Subject Slot before clicking Start All Parsed Slots.");
        return;
      }

      saveSelectedPublisherId(selectedPublisherId);
      const publisher = resolvePublisherById(selectedPublisherId, publishers);
      const persona = personas.find((p) => p.id === selectedPersonaId);
      const normalizedDest = normalizeDestinationConfig(destinationConfig);
      const activeSite = settings?.sites?.find((s) => s.id === targetSiteId) || settings?.sites?.[0];

      const items = readySessions.map(({ session: sess }) => {
        const sessHierarchy =
          sess.hierarchy ||
          buildDefaultHierarchy({
            level: sess.level,
            subject: sess.subject,
            fileName: sess.fileName,
            fileType: sess.fileType,
          });
        const exportTheme = resolveExportTheme(
          selectedThemeOverride,
          sessHierarchy.grade,
          sessHierarchy.subject
        );
        return {
          userId,
          sessionId: sess.id,
          siteName,
          siteLogoUrl: activeSite?.brandAssets?.logoUrl,
          targetSiteId,
          urlBasePrefix,
          destination: normalizedDest,
          hierarchy: sessHierarchy,
          publishMode,
          publisherId: publisher.id,
          publisherProfile: publisher,
          personaId: persona?.id,
          personaInstructions: persona?.instructions,
          modelMode,
          designTheme: exportTheme.resolvedThemeId,
          visualMode,
          originalityMode,
          outputPackaging: sess.outputPackaging || outputPackaging,
          generationSettings,
          kicdReference: sess.kicdReference || kicdReference || undefined,
          optimization,
        };
      });

      const res = await bulkCreateNotesJobsApi(items);
      if (res.jobs.length > 0) {
        setJobs((prev) => {
          const seen = new Set(res.jobs.map((j) => j.id));
          return [...res.jobs, ...prev.filter((j) => j && !seen.has(j.id))];
        });
        reconcileJobsSideEffects(res.jobs);
        readySessions.forEach(({ slotIdx, session: sess }, i) => {
          const matchedJob = res.jobs.find((j) => j.sessionId === sess.id) || res.jobs[i];
          if (matchedJob) {
            updateSlotAndPersist(slotIdx, (s) => ({
              ...s,
              status: "Generating",
              jobId: matchedJob.id,
              errorMsg: undefined,
            }));
          }
        });
      }
      setActiveSubTab("jobs");
      setNoticeMsg(
        `Started ${res.jobs.length} concurrent book slot(s) (${res.activeWorkers}/${res.maxConcurrentBooks} concurrent books, shared 5-worker image pool).`
      );
      await logActivity(
        "notes_bulk_queue",
        `Started ${res.jobs.length} Subject Queue slots into concurrent multi-book runner`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to start parsed Subject Queue slots.");
    } finally {
      setIsStartingAllSlots(false);
    }
  };

  const handleDeleteSavedOutline = async (outlineId: string) => {
    await deleteOutlineFromIdb(outlineId);
    if (userId) {
      await deleteNotesSessionApi(outlineId, userId, isSuperAdmin).catch(() => {});
    }
    setSavedOutlines((prev) => prev.filter((o) => o.id !== outlineId));
    setSessions((prev) => prev.filter((s) => s.id !== outlineId));
    setSubjectSlots((prev) =>
      prev.map((slot) => {
        if (slot.sessionId !== outlineId) return slot;
        const cleared: PersistedSubjectSlot = {
          ...slot,
          status: "Idle",
          sessionId: undefined,
          session: null,
          updatedAt: Date.now(),
        };
        savePersistedSubjectSlot(cleared).catch(() => {});
        return cleared;
      })
    );
    if (activeSession?.id === outlineId) {
      setActiveSession(null);
    }
    setNoticeMsg("Deleted saved outline from browser history & server store.");
  };

  const handleQueueBulkBooks = async () => {
    if (!userId || isQueueingBulk || selectedBulkSessionIds.length === 0) return;
    if (destinationConfig.type === "custom" && !destinationConfig.customPostType?.trim()) {
      setErrorMsg("Enter a WordPress Custom Post Type REST base slug before queuing books.");
      return;
    }
    const targetSessions = sessions.filter(
      (s) => selectedBulkSessionIds.includes(s.id) && s.units.some((u) => u.selected)
    );
    if (targetSessions.length === 0) {
      setErrorMsg("Selected book sessions have no enabled units.");
      return;
    }

    setIsQueueingBulk(true);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      saveSelectedPublisherId(selectedPublisherId);
      const publisher = resolvePublisherById(selectedPublisherId, publishers);
      const persona = personas.find((p) => p.id === selectedPersonaId);
      const normalizedDest = normalizeDestinationConfig(destinationConfig);
      const activeSite = settings?.sites?.find((s) => s.id === targetSiteId) || settings?.sites?.[0];

      const items = targetSessions.map((sess) => {
        const sessHierarchy =
          sess.hierarchy ||
          buildDefaultHierarchy({
            level: sess.level,
            subject: sess.subject,
            fileName: sess.fileName,
            fileType: sess.fileType,
          });
        const exportTheme = resolveExportTheme(
          selectedThemeOverride,
          sessHierarchy.grade,
          sessHierarchy.subject
        );
        return {
          userId,
          sessionId: sess.id,
          siteName,
          siteLogoUrl: activeSite?.brandAssets?.logoUrl,
          targetSiteId,
          urlBasePrefix,
          destination: normalizedDest,
          hierarchy: sessHierarchy,
          publishMode,
          publisherId: publisher.id,
          publisherProfile: publisher,
          personaId: persona?.id,
          personaInstructions: persona?.instructions,
          modelMode,
          designTheme: exportTheme.resolvedThemeId,
          visualMode,
          originalityMode,
          outputPackaging: sess.outputPackaging || outputPackaging,
          generationSettings,
          kicdReference: sess.kicdReference || kicdReference || undefined,
          optimization,
        };
      });

      const res = await bulkCreateNotesJobsApi(items);
      if (res.jobs.length > 0) {
        setJobs((prev) => {
          const seen = new Set(res.jobs.map((j) => j.id));
          return [...res.jobs, ...prev.filter((j) => j && !seen.has(j.id))];
        });
        reconcileJobsSideEffects(res.jobs);
      }
      setSelectedBulkSessionIds([]);
      setActiveSubTab("jobs");
      setNoticeMsg(
        `Queued ${res.jobs.length} book(s) into the multi-book runner (${res.activeWorkers}/${res.maxConcurrentBooks} concurrent book slots active).`
      );
      await logActivity(
        "notes_bulk_queue",
        `Queued ${res.jobs.length} curriculum books into multi-book runner`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to queue bulk curriculum books.");
    } finally {
      setIsQueueingBulk(false);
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

  const handleResumeJob = async (jobId: string) => {
    if (!userId || resumingJobId) return;
    setResumingJobId(jobId);
    setErrorMsg("");
    try {
      const updated = await resumeNotesJobApi(jobId, userId, isSuperAdmin);
      setJobs((prev) => prev.map((j) => (j && j.id === updated.id ? updated : j)));
      reconcileJobsSideEffects([updated]);
      setElapsedTick(Date.now());
      setActiveSubTab("jobs");
      setNoticeMsg("Resumed generation cleanly from the next unfinished strand.");
    } catch (err: any) {
      const isMissingOnServer =
        err?.status === 404 || /notes job not found/i.test(String(err?.message || ""));
      if (isMissingOnServer) {
        const snapshot =
          idbResumableJobs.find((j) => j.jobId === jobId)?.job ||
          jobs.find((j) => j.id === jobId);
        if (snapshot) {
          try {
            const restored = await restoreNotesJobApi({
              userId,
              isSuperAdmin,
              job: snapshot,
            });
            setJobs((prev) => [
              restored.job,
              ...prev.filter((j) => j && j.id !== restored.job.id),
            ]);
            saveJobToIdb(restored.job).catch(() => {});
            reconcileJobsSideEffects([restored.job]);
            setElapsedTick(Date.now());
            setActiveSubTab("jobs");
            if (restored.sessionMissing) {
              setNoticeMsg(
                restored.job.error ||
                  "Restored your completed strands from browser backup. Re-upload the PDF to finish remaining strands."
              );
            } else {
              setNoticeMsg("Restored job from browser backup and resumed from the next unfinished strand.");
            }
            return;
          } catch (restoreErr: any) {
            setErrorMsg(restoreErr?.message || "Could not restore saved job from browser backup.");
            return;
          }
        }
        // No local backup available — drop the stale ghost entry
        await deleteJobFromIdb(jobId);
        setIdbResumableJobs((prev) => prev.filter((j) => j.jobId !== jobId));
        setErrorMsg("That job is no longer available on the server. Removed the stale entry.");
        return;
      }
      setErrorMsg(err?.message || "Failed to resume batch job.");
    } finally {
      setResumingJobId(null);
    }
  };

  const handleDismissResumableJob = async (jobId: string) => {
    await deleteJobFromIdb(jobId);
    setIdbResumableJobs((prev) => prev.filter((j) => j.jobId !== jobId));
  };

  const handleDeleteJob = async (job: NotesGenerationJob) => {
    const confirmed = await requirePinConfirmation({
      category: "delete",
      actionLabel: `Delete batch record "${job.fileName}" (${job.results.length} units)`,
    });
    if (!confirmed) return;

    const ok = await deleteNotesJobApi(job.id, userId, isSuperAdmin);
    await deleteJobFromIdb(job.id);
    setIdbResumableJobs((prev) => prev.filter((j) => j.jobId !== job.id));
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

  const preFlightFigureStats = useMemo(() => {
    if (!activeSession) return { detected: 0, willGenerate: 0, cap: 200 };
    const selected = activeSession.units.filter((u) => u.selected && !u.isFrontMatter);
    let detected = 0;
    for (const u of selected) {
      const preview = u.rawTextPreview || "";
      const explicitAnchors = (preview.match(/\[\[(?:FIG|FIGURE|DIAGRAM)[^\]]*\]\]|\[VISUAL_[^\]]+\]/gi) || []).length;
      const subHeadingCount = (preview.match(/^\s*\d+\.\d+\.\d+\b/gm) || []).length;
      const estimatedForUnit = Math.max(
        explicitAnchors,
        u.mediaIds?.length || 0,
        subHeadingCount > 0 ? Math.ceil(subHeadingCount * 0.65) : Math.max(1, Math.round((u.allocatedLessons || 2) / 3))
      );
      detected += estimatedForUnit;
    }
    const cap =
      generationSettings.imageDistributionMode === "unlimited" && !generationSettings.limitImagesPerDocument
        ? 200
        : Math.max(1, Math.min(200, Number(generationSettings.maxImages ?? 200) || 200));
    return {
      detected,
      willGenerate: Math.min(detected, cap),
      cap,
    };
  }, [
    activeSession,
    generationSettings.imageDistributionMode,
    generationSettings.limitImagesPerDocument,
    generationSettings.maxImages,
  ]);

  const queueStats = useMemo(() => {
    const processing = jobs.filter((j) => j.status === "processing").length;
    const pending = jobs.filter((j) => j.status === "pending").length;
    return { processing, pending };
  }, [jobs]);

  const systemInstructionsPromptText = useMemo(() => {
    const grade = activeHierarchy.grade || kicdGrade || "Grade 11";
    const subject = activeHierarchy.subject || kicdSubject || "Curriculum Notes";
    return `You are EduAuto KICD Curriculum Notes Architect & Senior QA Editor for ${grade} ${subject} (Kenya 2026 Competency-Based Education / KICD Curriculum Design).

MANDATORY QUALITY & EXPORT STANDARDS:
1. KICD Alignment & Depth: Follow exact Strand -> Sub-Strand -> Leaf Sub-Section order, Specific Learning Outcomes (SLOs), Key Inquiry Questions (KIQs), and proportional 2026 weekly lesson depth. Ground all examples in real Kenyan contexts and institutions (KSh currency uniformly — never KES/$).
2. No Duplicated Sub-Strand Overviews: When a sub-strand (e.g. 2.1) has child sub-sections (2.1.1, 2.1.2), output ONLY a concise 2-3 sentence overview under 2.1. Place all detailed tables, derivations, and worked examples strictly inside leaf sub-sections.
3. Inline Anchored Diagrams: Whenever a visual aids understanding, insert an exact standalone placeholder marker where the figure belongs:
   [[FIG:CODE_SHORT_TOPIC|Caption: Concise student-friendly figure caption]]
   Never dump diagrams at the end, never emit duplicate IDs, and never leave unresolved [[...]] tags.
4. Clean Mathematical & Text Encoding: Never emit raw LaTeX delimiters ($...$, \\frac{}{}, \\times), escaped \\n or \\t literals, or UTF-8 mojibake. Render clean Unicode symbols (×, ÷, ±, °, →, ≤, ≥, √) and structured HTML tables/fractions.
5. Word TOC & Page Structure: Maintain strict Title -> Heading 1 (STRAND X) -> Heading 2 (X.Y Sub-Strand) -> Heading 3 (X.Y.Z Sub-Section). Start every Strand on a new page and place each Marking Scheme / Answer Key on the page after its Revision Questions.`;
  }, [activeHierarchy.grade, activeHierarchy.subject, kicdGrade, kicdSubject]);

  return (
    <div className="w-full max-w-7xl mx-auto px-3 sm:px-5 lg:px-8 py-4 sm:py-6 space-y-5 min-w-0 overflow-x-hidden">
      {/* Page Header & View Switcher */}
      <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4 border-b border-border pb-4 min-w-0">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground leading-tight">
            Curriculum Notes to Posts
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1 max-w-2xl">
            Upload PDF, Word, Excel, or PowerPoint notes. Extract clean diagrams and split sub-strands deterministically before AI SEO structuring.
          </p>
        </div>

        <div className="flex flex-wrap items-stretch gap-1.5 w-full xl:w-auto max-w-full">
          {wakeLockState.locked && (
            <div
              title="Screen Wake Lock is holding your device awake while jobs run"
              className="px-2.5 py-2 text-[11px] font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 rounded-xl border border-emerald-500/30 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>Wake Lock On</span>
            </div>
          )}

          <button
            type="button"
            onClick={async () => {
              const res = await requestAlertPermission();
              if (res === "granted") {
                setNoticeMsg("Completion Alerts enabled! You will get a popup & chime when a book finishes.");
              } else if (res === "denied") {
                setErrorMsg("Notifications are blocked in browser settings. In-app toast & chime remain active.");
              }
            }}
            className={`px-3 py-2 text-xs font-semibold rounded-xl border flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              alertPermission === "granted"
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                : "bg-card hover:bg-muted text-foreground border-border"
            }`}
          >
            {alertPermission === "granted" ? (
              <BellRing className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Bell className="w-3.5 h-3.5 text-primary shrink-0" />
            )}
            <span>
              {alertPermission === "granted"
                ? "Completion Alerts On"
                : alertPermission === "denied"
                ? "Alerts Blocked"
                : "Enable Completion Alerts"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowOutlinesDrawer(true)}
            className="px-3 py-2 text-xs font-semibold bg-card hover:bg-muted text-foreground rounded-xl border border-border flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <History className="w-3.5 h-3.5 text-primary shrink-0" />
            <span className="tabular-nums">Outlines &amp; Queue History ({savedOutlines.length})</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setCopiedSystemInstructions(false);
              setShowSystemInstructionsModal(true);
            }}
            className="px-3 py-2 text-xs font-semibold bg-card hover:bg-muted text-foreground rounded-xl border border-border flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-primary shrink-0" />
            <span>System Instructions</span>
          </button>

          <div className="flex flex-wrap items-stretch gap-1.5 p-1 bg-muted rounded-xl border border-border flex-1 xl:flex-none max-w-full">
          <button
            type="button"
            onClick={() => setActiveSubTab("extract")}
            className={`flex-1 sm:flex-none justify-center px-3 sm:px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 min-w-0 ${
              activeSubTab === "extract"
                ? "bg-card text-foreground shadow-sm border border-border"
                : "text-muted-foreground hover:text-foreground border border-transparent"
            }`}
          >
            <Layers className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Upload &amp; Outline</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab("jobs")}
            className={`flex-1 sm:flex-none justify-center px-3 sm:px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 min-w-0 ${
              activeSubTab === "jobs"
                ? "bg-card text-foreground shadow-sm border border-border"
                : "text-muted-foreground hover:text-foreground border border-transparent"
            }`}
          >
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate tabular-nums">Batch Jobs ({jobs.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab("media_library")}
            className={`w-full sm:w-auto sm:flex-none justify-center px-3 sm:px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 min-w-0 ${
              activeSubTab === "media_library"
                ? "bg-card text-foreground shadow-sm border border-border"
                : "text-muted-foreground hover:text-foreground border border-transparent"
            }`}
          >
            <FolderOpen className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Saved Notes &amp; Media (.docx)</span>
          </button>
          </div>
        </div>
      </div>

      {/* Completion Toast Banner */}
      {completionToast && (
        <div
          role="status"
          className={`p-4 rounded-xl border flex flex-wrap items-center justify-between gap-3 shadow-sm ${
            completionToast.isError
              ? "bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-200"
              : "bg-emerald-500/15 border-emerald-500/30 text-emerald-800 dark:text-emerald-200"
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <BellRing className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-xs font-bold">{completionToast.title}</div>
              <div className="text-xs opacity-90">{completionToast.body}</div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setActiveSubTab("jobs");
                setCompletionToast(null);
              }}
              className="px-3 py-1.5 text-xs font-semibold bg-background border border-border rounded-lg text-foreground hover:bg-muted"
            >
              Open Batch Jobs
            </button>
            <button
              type="button"
              onClick={() => setCompletionToast(null)}
              className="p-1 rounded-lg hover:bg-background/50"
              aria-label="Dismiss completion alert"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Unfinished / Resumable Generation Banner */}
      {resumableJobsList.length > 0 && (
        <div className="p-4 rounded-2xl bg-primary/5 border border-primary/25 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-primary">
              <RotateCcw className="w-4 h-4 shrink-0" />
              <span>
                Unfinished Generation Detected ({resumableJobsList.length} resumable job
                {resumableJobsList.length === 1 ? "" : "s"} saved in IndexedDB)
              </span>
            </div>
            <span className="text-[11px] text-muted-foreground">
              Resumes directly from the next unfinished strand without losing generated text or images
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {resumableJobsList.slice(0, 3).map((rj) => {
              const onServer = jobs.some((j) => j.id === rj.jobId);
              return (
                <div
                  key={`resume_banner_${rj.jobId}`}
                  className="p-3 rounded-xl bg-card border border-border flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-foreground truncate">
                      {rj.grade} {rj.subject}
                    </div>
                    <div className="text-[11px] text-muted-foreground tabular-nums truncate">
                      {rj.completedStrands}/{rj.totalStrands} strands done · {onServer ? rj.status : "browser backup"}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleResumeJob(rj.jobId)}
                      disabled={resumingJobId === rj.jobId}
                      className="px-2.5 py-1.5 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      {resumingJobId === rj.jobId ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      {onServer ? "Resume" : "Restore"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDismissResumableJob(rj.jobId)}
                      title="Dismiss saved backup"
                      aria-label="Dismiss saved backup"
                      className="p-1.5 text-muted-foreground hover:text-destructive rounded-lg hover:bg-destructive/10 transition-colors"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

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
          <div className="bg-card border border-border rounded-2xl p-4 sm:p-6 space-y-5 min-w-0">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 min-w-0">
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-bold text-foreground leading-snug">
                  Stage 1 · Deterministic Document &amp; Diagram Extraction
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Strips watermarks &amp; repeated logos locally with zero LLM token cost before building your sub-strand outline.
                </p>
              </div>
              {sessions.length > 0 && (
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0 min-w-0">
                  <label className="text-xs font-medium text-muted-foreground whitespace-nowrap">
                    Recent session:
                  </label>
                  <select
                    value={activeSession?.id || ""}
                    onChange={(e) => {
                      const found = sessions.find((s) => s.id === e.target.value) || null;
                      setActiveSession(found);
                    }}
                    className="px-3 py-1.5 text-xs bg-muted border border-border rounded-lg text-foreground w-full sm:w-auto sm:max-w-[240px] min-w-0"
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

            {/* v3: 3 Input Source Tabs */}
            <div className="grid grid-cols-1 sm:flex sm:flex-wrap gap-2 border-b border-border pb-3">
              {[
                { id: "upload" as const, label: "1. Upload File(s)" },
                { id: "gdrive_link" as const, label: "2. Paste Google Drive Link" },
                { id: "kicd" as const, label: "3. Reference KICD Curriculum Design" },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setInputSourceTab(t.id)}
                  className={`px-3.5 py-2 text-xs font-semibold rounded-xl border transition-colors text-left sm:text-center ${
                    inputSourceTab === t.id
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-muted/40 text-foreground border-border hover:bg-muted"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start min-w-0">
              {/* Left / Full Column for 3-Slot Subject Queue */}
              <div className={inputSourceTab === "upload" ? "lg:col-span-12 flex flex-col gap-4 min-w-0" : "lg:col-span-6 flex flex-col gap-3 min-w-0"}>
                {inputSourceTab === "upload" && (
                  <>
                    {/* 3-Slot Subject Queue Header & Batch Actions */}
                    <div className="rounded-xl border border-border bg-muted/30 p-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-bold uppercase tracking-wider text-foreground">
                            3-Subject Concurrent Queue (Slot 1 · Slot 2 · Slot 3)
                          </span>
                          <span className="text-[11px] text-muted-foreground">
                            Run any slot with Notes only, KICD Curriculum Design only, or both together
                          </span>
                        </div>
                        {(() => {
                          const baseline = getKicdWeeklyBaseline(
                            schoolLevelOverride || levelOverride || "Grade 11",
                            subjectOverride || "Business Studies"
                          );
                          return (
                            <div className="text-[11px] text-muted-foreground tabular-nums">
                              2026 KICD Baseline ({baseline.schoolLevel}): <strong className="text-foreground">{baseline.weeklyLessons} lessons/week</strong> · {baseline.lessonDurationMinutes} min · Full-book target{" "}
                              <strong className="text-foreground">
                                {formatNumber(baseline.bookTargetWordsMin)}–{formatNumber(baseline.bookTargetWordsMax)} words
                              </strong>{" "}
                              · Outlines auto-save to IndexedDB immediately upon parsing
                            </div>
                          );
                        })()}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <div className="flex items-center gap-1 bg-background border border-border rounded-xl p-1">
                          <select
                            value={activeDriveSlotIndex}
                            onChange={(e) => setActiveDriveSlotIndex(Number(e.target.value) as 0 | 1 | 2)}
                            aria-label="Target slot for Google Drive import"
                            className="px-2 py-1 text-[11px] bg-transparent text-foreground font-semibold focus:outline-none"
                          >
                            <option value={0}>Slot 1</option>
                            <option value={1}>Slot 2</option>
                            <option value={2}>Slot 3</option>
                          </select>
                          <button
                            type="button"
                            onClick={handleOpenGoogleDrivePicker}
                            className="px-2.5 py-1 bg-info/10 hover:bg-info/20 text-info rounded-lg text-[11px] font-bold flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                            Import Drive
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={handleParseReadySlots}
                          disabled={
                            isExtracting ||
                            !slotFiles.some((f) => f.notes.length > 0 || f.curriculum.length > 0)
                          }
                          className="px-3.5 py-2 text-xs font-semibold bg-card hover:bg-muted text-foreground border border-border rounded-xl flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                        >
                          {isExtracting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5 text-primary" />}
                          Parse Ready Slots
                        </button>

                        <button
                          type="button"
                          onClick={handleStartAllParsedSlots}
                          disabled={
                            isStartingAllSlots ||
                            isExtracting ||
                            (!subjectSlots.some((s) => s.session && s.status !== "Generating") &&
                              !slotFiles.some((f) => f.notes.length > 0 || f.curriculum.length > 0))
                          }
                          className="px-4 py-2 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-xl flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                        >
                          {isStartingAllSlots ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Play className="w-3.5 h-3.5" />
                          )}
                          Start All Parsed Slots (
                          {subjectSlots.filter((s) => s.session && s.status !== "Generating").length}/3)
                        </button>
                      </div>
                    </div>

                    {/* 3 Subject Slots Grid */}
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                      {subjectSlots.map((slot) => {
                        const slotIdx = slot.slotIndex;
                        const files = slotFiles[slotIdx] || { notes: [], curriculum: [] };
                        const hasAnySlotFile = files.notes.length > 0 || files.curriculum.length > 0;
                        const detectedSlotMode =
                          files.notes.length > 0 && files.curriculum.length > 0
                            ? "Hybrid Dual (Design + Notes)"
                            : files.curriculum.length > 0
                            ? "KICD Design Only"
                            : files.notes.length > 0
                            ? "Notes / Draft Only"
                            : slot.session?.inputMode || "Empty";

                        const statusColorClass =
                          slot.status === "Parsed"
                            ? "bg-primary/10 text-primary border-primary/30"
                            : slot.status === "Generating" || slot.status === "Parsing"
                            ? "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                            : slot.status === "Completed"
                            ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                            : slot.status === "Error"
                            ? "bg-destructive/10 text-destructive border-destructive/30"
                            : "bg-muted text-muted-foreground border-border";

                        return (
                          <div
                            key={`subject_slot_${slotIdx}`}
                            className={`rounded-2xl border p-4 space-y-3 flex flex-col justify-between transition-colors ${
                              activeSession?.id && activeSession.id === slot.session?.id
                                ? "border-primary bg-primary/[0.03]"
                                : "border-border bg-background"
                            }`}
                          >
                            <div className="space-y-3">
                              {/* Slot Header & Status Badge */}
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-xs font-bold text-foreground">
                                    Slot {slotIdx + 1}
                                  </span>
                                  <span className="text-[11px] text-muted-foreground truncate">
                                    {detectedSlotMode}
                                  </span>
                                </div>
                                <span
                                  className={`px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider rounded-md border shrink-0 ${statusColorClass}`}
                                >
                                  {slot.status}
                                </span>
                              </div>

                              {/* Subject / Grade Labels */}
                              <div className="grid grid-cols-2 gap-2">
                                <input
                                  type="text"
                                  value={slot.subjectLabel}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    updateSlotAndPersist(slotIdx, (s) => ({ ...s, subjectLabel: val }));
                                  }}
                                  placeholder="Subject (e.g. Biology)"
                                  aria-label={`Slot ${slotIdx + 1} Subject`}
                                  className="px-2.5 py-1.5 text-xs bg-card border border-border rounded-lg text-foreground"
                                />
                                <input
                                  type="text"
                                  list="notes-grade-options"
                                  value={slot.gradeLabel}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    updateSlotAndPersist(slotIdx, (s) => ({ ...s, gradeLabel: val }));
                                  }}
                                  placeholder="Grade (e.g. Grade 11)"
                                  aria-label={`Slot ${slotIdx + 1} Grade`}
                                  className="px-2.5 py-1.5 text-xs bg-card border border-border rounded-lg text-foreground"
                                />
                              </div>

                              {/* Two Independent Optional File Dropzones */}
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
                                {/* a) Notes / Draft File(s) */}
                                <div className="space-y-1">
                                  <div
                                    onDragOver={(e) => e.preventDefault()}
                                    onDrop={(e) => {
                                      e.preventDefault();
                                      handleSlotFilesAdded(slotIdx, "notes", e.dataTransfer.files);
                                    }}
                                    onClick={() => slotNotesInputRefs.current[slotIdx]?.click()}
                                    className="border border-dashed border-border hover:border-primary/60 bg-muted/30 rounded-xl p-2.5 cursor-pointer transition-colors"
                                  >
                                    <input
                                      ref={(el) => {
                                        slotNotesInputRefs.current[slotIdx] = el;
                                      }}
                                      type="file"
                                      multiple
                                      accept=".pdf,.docx,.xlsx,.xls,.csv,.pptx,.txt,.md"
                                      className="hidden"
                                      onChange={(e) => {
                                        handleSlotFilesAdded(slotIdx, "notes", e.target.files);
                                        e.target.value = "";
                                      }}
                                    />
                                    <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                                      <FileText className="w-4 h-4 text-primary shrink-0" />
                                      <span className="truncate">Notes / Draft File(s)</span>
                                      <span className="text-[10px] font-normal text-muted-foreground ml-auto shrink-0">
                                        optional
                                      </span>
                                    </div>
                                    <p className="text-[11px] text-muted-foreground mt-0.5 truncate">
                                      {files.notes.length > 0
                                        ? `${files.notes.length} notes file(s) attached`
                                        : slot.notesFileNames.length > 0
                                        ? `Last: ${slot.notesFileNames.join(", ")}`
                                        : "DOCX / PDF / TXT / MD / PPTX"}
                                    </p>
                                  </div>
                                  {files.notes.length > 0 && (
                                    <div className="space-y-1 max-h-20 overflow-y-auto">
                                      {files.notes.map((f, fIdx) => (
                                        <div
                                          key={`s${slotIdx}_n_${fIdx}`}
                                          className="px-2 py-1 rounded-md bg-muted/40 border border-border flex items-center justify-between gap-1.5 text-[11px]"
                                        >
                                          <span className="truncate text-foreground">{f.name}</span>
                                          <button
                                            type="button"
                                            onClick={() => handleRemoveSlotFile(slotIdx, "notes", fIdx)}
                                            className="text-destructive hover:opacity-80 shrink-0"
                                            aria-label={`Remove ${f.name}`}
                                          >
                                            <X className="w-3 h-3" />
                                          </button>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>

                                {/* b) KICD Curriculum Design */}
                                <div className="space-y-1">
                                  <div
                                    onDragOver={(e) => e.preventDefault()}
                                    onDrop={(e) => {
                                      e.preventDefault();
                                      handleSlotFilesAdded(slotIdx, "curriculum", e.dataTransfer.files);
                                    }}
                                    onClick={() => slotDesignInputRefs.current[slotIdx]?.click()}
                                    className="border border-dashed border-primary/40 hover:border-primary bg-primary/[0.04] rounded-xl p-2.5 cursor-pointer transition-colors"
                                  >
                                    <input
                                      ref={(el) => {
                                        slotDesignInputRefs.current[slotIdx] = el;
                                      }}
                                      type="file"
                                      multiple
                                      accept=".pdf,.docx,.txt,.md"
                                      className="hidden"
                                      onChange={(e) => {
                                        handleSlotFilesAdded(slotIdx, "curriculum", e.target.files);
                                        e.target.value = "";
                                      }}
                                    />
                                    <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                                      <BookOpen className="w-4 h-4 text-primary shrink-0" />
                                      <span className="truncate">KICD Curriculum Design</span>
                                      <span className="text-[10px] font-normal text-muted-foreground ml-auto shrink-0">
                                        optional
                                      </span>
                                    </div>
                                    <p className="text-[11px] text-muted-foreground mt-0.5 truncate">
                                      {files.curriculum.length > 0
                                        ? `${files.curriculum.length} curriculum file(s) attached`
                                        : slot.curriculumFileNames.length > 0
                                        ? `Last: ${slot.curriculumFileNames.join(", ")}`
                                        : "PDF / DOCX / TXT"}
                                    </p>
                                  </div>
                                  {files.curriculum.length > 0 && (
                                    <div className="space-y-1 max-h-20 overflow-y-auto">
                                      {files.curriculum.map((f, fIdx) => (
                                        <div
                                          key={`s${slotIdx}_c_${fIdx}`}
                                          className="px-2 py-1 rounded-md bg-muted/40 border border-border flex items-center justify-between gap-1.5 text-[11px]"
                                        >
                                          <span className="truncate text-foreground">{f.name}</span>
                                          <button
                                            type="button"
                                            onClick={() => handleRemoveSlotFile(slotIdx, "curriculum", fIdx)}
                                            className="text-destructive hover:opacity-80 shrink-0"
                                            aria-label={`Remove ${f.name}`}
                                          >
                                            <X className="w-3 h-3" />
                                          </button>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </div>

                              {/* Persisted Outline Summary if Parsed */}
                              {slot.session && (
                                <div className="p-2.5 rounded-lg bg-muted/40 border border-border text-[11px] space-y-0.5">
                                  <div className="font-semibold text-foreground truncate">
                                    {slot.session.level} {slot.session.subject}
                                  </div>
                                  <div className="text-muted-foreground tabular-nums">
                                    {slot.session.units.filter((u) => u.selected).length}/{slot.session.units.length} sub-strands selected · Saved in IndexedDB
                                  </div>
                                </div>
                              )}

                              {slot.errorMsg && (
                                <p className="text-[11px] text-destructive leading-snug">{slot.errorMsg}</p>
                              )}
                            </div>

                            {/* Slot Actions */}
                            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-border">
                              <button
                                type="button"
                                onClick={() => handleParseSlot(slotIdx)}
                                disabled={!hasAnySlotFile || slot.status === "Parsing" || isExtracting}
                                className="flex-1 px-2.5 py-1.5 text-[11px] font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-lg disabled:opacity-45 flex items-center justify-center gap-1 whitespace-nowrap"
                              >
                                {slot.status === "Parsing" ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Wand2 className="w-3 h-3" />
                                )}
                                {slot.session ? "Re-Parse" : "Parse Outline"}
                              </button>
                              {slot.session && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setActiveSession(slot.session!)}
                                    className="px-2.5 py-1.5 text-[11px] font-semibold bg-card hover:bg-muted text-foreground border border-border rounded-lg whitespace-nowrap"
                                  >
                                    Edit Outline
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleStartGenerationForSession(slot.session!, slotIdx)}
                                    disabled={isStartingJob || slot.status === "Generating"}
                                    className="px-2.5 py-1.5 text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg disabled:opacity-50 whitespace-nowrap"
                                  >
                                    Generate
                                  </button>
                                </>
                              )}
                              {(hasAnySlotFile || slot.session) && (
                                <button
                                  type="button"
                                  onClick={() => handleClearSlot(slotIdx)}
                                  title={`Clear Slot ${slotIdx + 1}`}
                                  className="p-1.5 text-muted-foreground hover:text-destructive rounded-lg border border-border hover:bg-destructive/10"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}

                {inputSourceTab === "gdrive_link" && (
                  <div className="space-y-3 p-4 rounded-xl border border-border bg-muted/30 flex-1">
                    <div>
                      <label className="block text-xs font-semibold text-foreground mb-1">
                        Public Google Drive / Docs Share Link
                      </label>
                      <div className="flex flex-wrap sm:flex-nowrap gap-2">
                        <input
                          type="url"
                          value={driveLinkInput}
                          onChange={(e) => setDriveLinkInput(e.target.value)}
                          placeholder="https://drive.google.com/file/d/.../view"
                          className="flex-1 min-w-0 px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                        />
                        <button
                          type="button"
                          onClick={handleImportDriveLink}
                          disabled={!driveLinkInput.trim() || isExtracting}
                          className="px-4 py-2 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-lg disabled:opacity-50 whitespace-nowrap"
                        >
                          {isExtracting ? "Fetching..." : "Fetch Link"}
                        </button>
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-1">
                        Supports <code className="font-mono">/file/d/&lt;ID&gt;/</code>,{" "}
                        <code className="font-mono">/document/d/&lt;ID&gt;/</code>, and{" "}
                        <code className="font-mono">?id=&lt;ID&gt;</code>. Set Drive sharing to{" "}
                        <strong>Anyone with the link can view</strong>.
                      </p>
                    </div>

                    {driveLinkBlockedMsg && (
                      <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200">
                        {driveLinkBlockedMsg}
                      </div>
                    )}

                    <div className="pt-2 border-t border-border space-y-2">
                      <label className="block text-xs font-semibold text-foreground">
                        Paste Extracted Text (Fallback for View-Only / Restricted Files)
                      </label>
                      <input
                        type="text"
                        value={pastedTextTitle}
                        onChange={(e) => setPastedTextTitle(e.target.value)}
                        placeholder="Title (e.g. Grade 11 Chemistry Notes)"
                        className="w-full px-3 py-1.5 text-xs bg-background border border-border rounded-lg text-foreground"
                      />
                      <textarea
                        rows={5}
                        value={pastedRawText}
                        onChange={(e) => setPastedRawText(e.target.value)}
                        placeholder="Paste copied text from Google Drive or PDF here..."
                        className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground resize-y"
                      />
                      <button
                        type="button"
                        onClick={handleExtractPastedText}
                        disabled={pastedRawText.trim().length < 40 || isExtracting}
                        className="w-full py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg disabled:opacity-50"
                      >
                        Extract Outline from Pasted Text
                      </button>
                    </div>
                  </div>
                )}

                {inputSourceTab === "kicd" && (
                  <div className="space-y-3 p-4 rounded-xl border border-border bg-muted/30 flex-1">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                          Level
                        </label>
                        <select
                          value={kicdLevel}
                          onChange={(e) => {
                            const nextLvl = e.target.value;
                            setKicdLevel(nextLvl);
                            const matched = KICD_LEVEL_URLS.find((k) => k.label === nextLvl);
                            if (matched) setKicdUrl(matched.url);
                          }}
                          className="w-full px-2.5 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                        >
                          {KICD_LEVEL_URLS.map((l) => (
                            <option key={l.label} value={l.label}>
                              {l.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                          Grade
                        </label>
                        <input
                          type="text"
                          list="notes-grade-options"
                          value={kicdGrade}
                          onChange={(e) => setKicdGrade(e.target.value)}
                          className="w-full px-2.5 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                          Learning Area / Subject
                        </label>
                        <input
                          type="text"
                          value={kicdSubject}
                          onChange={(e) => setKicdSubject(e.target.value)}
                          placeholder="e.g. Chemistry"
                          className="w-full px-2.5 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                        KICD Curriculum Design Portal URL
                      </label>
                      <input
                        type="url"
                        value={kicdUrl}
                        onChange={(e) => setKicdUrl(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono bg-background border border-border rounded-lg text-foreground"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={handleLookupKicd}
                      disabled={isLookingUpKicd}
                      className="w-full py-2.5 px-4 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-xl flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      {isLookingUpKicd ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Looking up Official KICD Design...
                        </>
                      ) : (
                        <>
                          <BookOpen className="w-4 h-4" />
                          Lookup KICD Outcomes &amp; Alignment
                        </>
                      )}
                    </button>

                    {kicdReference && (
                      <div className="p-3 rounded-xl bg-background border border-primary/25 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-primary">
                              KICD Alignment Active: {kicdReference.grade} {kicdReference.subject}
                            </span>
                            <span className="px-2 py-0.5 text-[10px] font-semibold rounded-full bg-primary/10 text-primary border border-primary/20">
                              {alignmentSource}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <label className="cursor-pointer px-2.5 py-1 text-[11px] font-medium rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-1 shadow-sm">
                              <Upload className="w-3 h-3" />
                              {isUploadingBlueprint ? "Parsing PDF..." : "Override PDF"}
                              <input
                                type="file"
                                accept=".pdf"
                                className="hidden"
                                onChange={handleUploadBlueprintPdf}
                                disabled={isUploadingBlueprint}
                              />
                            </label>
                            <button
                              type="button"
                              onClick={() => {
                                setKicdReference(null);
                                setAlignmentSource("None");
                              }}
                              className="text-[11px] text-muted-foreground hover:text-destructive px-1"
                            >
                              Clear
                            </button>
                          </div>
                        </div>
                        {kicdReference.strand && (
                          <p>
                            <strong>Strand:</strong> {kicdReference.strand}
                          </p>
                        )}
                        {kicdReference.subStrand && (
                          <p>
                            <strong>Sub-Strand:</strong> {kicdReference.subStrand}
                          </p>
                        )}
                        {kicdReference.learningOutcomes.length > 0 && (
                          <div>
                            <strong>Specific Learning Outcomes:</strong>
                            <ul className="list-disc pl-4 mt-0.5 space-y-0.5 text-muted-foreground">
                              {kicdReference.learningOutcomes.map((o, i) => (
                                <li key={i}>{o}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {kicdReference.keyInquiryQuestions.length > 0 && (
                          <div>
                            <strong>Key Inquiry Questions:</strong>
                            <ul className="list-disc pl-4 mt-0.5 space-y-0.5 text-muted-foreground">
                              {kicdReference.keyInquiryQuestions.map((q, i) => (
                                <li key={i}>{q}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {kicdReference.learningExperiences.length > 0 && (
                          <div>
                            <strong>Suggested Learning Experiences:</strong>
                            <ul className="list-disc pl-4 mt-0.5 space-y-0.5 text-muted-foreground">
                              {kicdReference.learningExperiences.map((ex, i) => (
                                <li key={i}>{ex}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Right / Bottom Column: Extraction, Packaging & Originality Controls */}
              <div className={inputSourceTab === "upload" ? "lg:col-span-12 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 content-start min-w-0 pt-2 border-t border-border" : "lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-3 content-start min-w-0"}>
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
                    placeholder="Auto-detect (e.g. Chemistry)"
                    className="w-full px-3 py-2 text-sm bg-background border border-border rounded-lg text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                </div>

                {/* Output Packaging Mode */}
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-muted-foreground mb-1">
                    Output Packaging Mode (Merge / Split)
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {[
                      { id: "single" as const, label: "Keep As-Is (1 → 1)" },
                      { id: "merge" as const, label: "Merge Into One" },
                      { id: "split" as const, label: "Split By Sub-Strand" },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setOutputPackaging(opt.id)}
                        className={`px-3 py-2 text-xs font-semibold rounded-lg border transition-colors ${
                          outputPackaging === opt.id
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-background text-foreground border-border hover:bg-muted"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Originality / Rewrite Mode */}
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-muted-foreground mb-1">
                    Originality / Rewrite Mode
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setOriginalityMode("preserve")}
                      className={`px-3 py-2 text-xs font-semibold rounded-lg border text-left transition-colors ${
                        originalityMode === "preserve"
                          ? "bg-primary/10 text-primary border-primary"
                          : "bg-background text-foreground border-border hover:bg-muted"
                      }`}
                    >
                      Preserve Mode (Keep exact formulas &amp; definitions)
                    </button>
                    <button
                      type="button"
                      onClick={() => setOriginalityMode("rewrite")}
                      className={`px-3 py-2 text-xs font-semibold rounded-lg border text-left transition-colors ${
                        originalityMode === "rewrite"
                          ? "bg-emerald-600/10 text-emerald-700 dark:text-emerald-300 border-emerald-500"
                          : "bg-background text-foreground border-border hover:bg-muted"
                      }`}
                    >
                      Original Rewrite Mode (Fresh prose &amp; Kenyan examples)
                    </button>
                  </div>
                </div>

                {outputPackaging === "split" && (
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-muted-foreground mb-1">
                      Heading Split Strategy
                    </label>
                    <select
                      value={splitMode}
                      onChange={(e) => setSplitMode(e.target.value as NotesSplitMode)}
                      className="w-full px-3 py-2 text-sm bg-background border border-border rounded-lg text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                    >
                      <option value="sub_strands">
                        Split by Sub-Strand / Lesson (1 doc per Sub-Strand)
                      </option>
                      <option value="strands">
                        Split by Major Strand / Chapter
                      </option>
                      <option value="compact_sections">
                        Split by Sub-Strand + Compact Section Chunks
                      </option>
                    </select>
                  </div>
                )}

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

                {inputSourceTab === "upload" && isExtracting && (
                  <div className="sm:col-span-2 lg:col-span-4 p-3.5 rounded-xl bg-primary/5 border border-primary/20 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-primary inline-flex items-center gap-1.5">
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        {extractElapsedSec < 5
                          ? "1. Parsing PDF pages & stripping watermarks..."
                          : "2. Extracting outline, tables & sub-strands..."}
                      </span>
                      <span className="text-muted-foreground tabular-nums">
                        Elapsed {Math.floor(extractElapsedSec / 60)}:
                        {String(extractElapsedSec % 60).padStart(2, "0")} ·{" "}
                        {Math.min(94, extractElapsedSec < 5 ? 18 + extractElapsedSec * 9 : 60 + Math.min(34, (extractElapsedSec - 5) * 3))}%
                      </span>
                    </div>
                    <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full bg-primary transition-all duration-500"
                        style={{
                          width: `${Math.min(
                            94,
                            extractElapsedSec < 5
                              ? 18 + extractElapsedSec * 9
                              : 60 + Math.min(34, (extractElapsedSec - 5) * 3)
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                )}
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
                      {activeSession.inputMode && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-foreground">{activeSession.inputMode}</span>
                        </>
                      )}
                      {typeof activeSession.bookTargetWordCount === "number" && activeSession.bookTargetWordCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            Book target ~{formatNumber(activeSession.bookTargetWordCount)} words
                            {activeSession.kicdWeeklyLessons ? ` (${activeSession.kicdWeeklyLessons} lessons/wk)` : ""}
                          </span>
                        </>
                      )}
                    </div>
                    <h3 className="text-lg font-bold text-foreground mt-1">
                      {activeSession.level} · {activeSession.subject}
                    </h3>
                    {((activeSession.blueprintFileNames && activeSession.blueprintFileNames.length > 0) ||
                      (activeSession.referenceFileNames && activeSession.referenceFileNames.length > 0)) && (
                      <p className="text-[11px] text-muted-foreground mt-1">
                        {activeSession.blueprintFileNames?.length
                          ? `Blueprint: ${activeSession.blueprintFileNames.join(", ")}`
                          : ""}
                        {activeSession.blueprintFileNames?.length && activeSession.referenceFileNames?.length ? " · " : ""}
                        {activeSession.referenceFileNames?.length
                          ? `Reference Depth Bank: ${activeSession.referenceFileNames.join(", ")}`
                          : ""}
                      </p>
                    )}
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

                  <div>
                    <label className="block text-xs font-semibold text-muted-foreground mb-1 flex items-center gap-1">
                      <Palette className="w-3.5 h-3.5 text-primary" />
                      A4 Design Theme (.docx Export)
                    </label>
                    <select
                      value={selectedThemeOverride}
                      onChange={(e) => setSelectedThemeOverride(e.target.value)}
                      className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground mb-1.5"
                    >
                      <option value="auto">Auto (Match Grade &amp; Subject)</option>
                      <option value="savanna_spark">Savanna Spark (Teacher.co.ke Signature)</option>
                      {DESIGN_THEME_LIST.filter((t) => t.key !== "savanna_spark").map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                    {(() => {
                      const resolved = resolveExportTheme(
                        selectedThemeOverride,
                        activeHierarchy.grade,
                        activeHierarchy.subject
                      );
                      return (
                        <div className="p-2 rounded-lg bg-muted/40 border border-border flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                            <span
                              className="inline-block w-3 h-3 rounded-sm border border-border"
                              style={{ backgroundColor: resolved.theme.colors.primary }}
                              title="Primary"
                            />
                            <span
                              className="inline-block w-3 h-3 rounded-sm border border-border"
                              style={{ backgroundColor: resolved.theme.colors.accent }}
                              title="Accent"
                            />
                            {resolved.resolvedThemeId === "savanna_spark" && (
                              <span
                                className="inline-block w-3 h-3 rounded-sm border border-border"
                                style={{ backgroundColor: `#${resolved.secondaryHex}` }}
                                title="Subject Group Accent"
                              />
                            )}
                            <span
                              className="inline-block w-3 h-3 rounded-sm border border-border"
                              style={{ backgroundColor: resolved.theme.colors.tint }}
                              title="Tint"
                            />
                            <span className="font-medium text-foreground">
                              {resolved.theme.label}
                            </span>
                          </div>
                          <span className="text-[10px] text-muted-foreground">
                            A4 • {resolved.theme.fonts.body} {resolved.fontPt}pt • {resolved.lineSpacing}×
                          </span>
                        </div>
                      );
                    })()}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-muted-foreground mb-1 flex items-center gap-1">
                      <Sparkles className="w-3.5 h-3.5 text-primary" />
                      Diagrams &amp; Visuals Source
                    </label>
                    <select
                      value={visualMode}
                      onChange={(e) => setVisualMode(e.target.value as NotesVisualMode)}
                      className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                    >
                      <option value="original_svg">
                        Original Copyright-Free Diagrams (Recommended)
                      </option>
                      <option value="hybrid">
                        Hybrid (Original Diagrams + PDF Images)
                      </option>
                      <option value="extracted">
                        Extracted Source PDF Images Only
                      </option>
                    </select>
                  </div>
                </div>

                {/* Content Depth, Image Distribution & Assessment Settings */}
                <div className="p-3.5 rounded-xl bg-muted/30 border border-border space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5 text-primary" />
                      Diagram Distribution, Worked Examples, Practice Exercises &amp; Cost Controls
                    </span>
                    <div className="flex flex-wrap items-center gap-4">
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={generationSettings.limitImagesPerDocument}
                          onChange={(e) =>
                            setGenerationSettings((prev) => ({
                              ...prev,
                              limitImagesPerDocument: e.target.checked,
                              imageDistributionMode: e.target.checked
                                ? "custom"
                                : prev.imageDistributionMode === "custom"
                                ? "auto"
                                : prev.imageDistributionMode,
                            }))
                          }
                          className="rounded border-border text-primary focus:ring-primary"
                        />
                        <span>Limit images per document</span>
                      </label>
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={Boolean(generationSettings.dryRunDiagrams)}
                          onChange={(e) =>
                            setGenerationSettings((prev) => ({
                              ...prev,
                              dryRunDiagrams: e.target.checked,
                            }))
                          }
                          className="rounded border-border text-primary focus:ring-primary"
                        />
                        <span>Dry-Run Diagrams (Preview &amp; approve prompts first)</span>
                      </label>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                        Image Distribution Mode
                      </label>
                      <select
                        value={generationSettings.imageDistributionMode}
                        onChange={(e) => {
                          const mode = e.target.value as ImageDistributionMode;
                          setGenerationSettings((prev) => ({
                            ...prev,
                            imageDistributionMode: mode,
                            limitImagesPerDocument: mode === "custom" ? true : mode === "unlimited" ? false : prev.limitImagesPerDocument,
                          }));
                        }}
                        className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                      >
                        <option value="auto">Auto — 1–2 diagrams per sub-strand (Recommended)</option>
                        <option value="unlimited">Unlimited — generate every needed diagram/graph</option>
                        <option value="custom">Custom Cap (uses Max images)</option>
                      </select>

                      <div className="mt-2 space-y-1.5">
                        <div className="flex items-center gap-2">
                          <label className="text-[11px] font-medium text-muted-foreground whitespace-nowrap">
                            Max images cap:
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={200}
                            value={generationSettings.maxImages}
                            onChange={(e) =>
                              setGenerationSettings((prev) => ({
                                ...prev,
                                maxImages: Math.max(1, Math.min(200, Number(e.target.value) || 200)),
                              }))
                            }
                            className="w-20 px-2.5 py-1 text-xs bg-background border border-border rounded-lg text-foreground tabular-nums"
                          />
                          <span className="text-[10px] text-muted-foreground tabular-nums">(1–200)</span>
                        </div>
                        <div className="px-2.5 py-1.5 rounded-lg bg-background border border-border text-[11px] text-muted-foreground tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span>
                            Detected figures: <strong className="text-foreground">{preFlightFigureStats.detected}</strong>
                          </span>
                          <span aria-hidden="true">|</span>
                          <span>
                            Will generate: <strong className="text-foreground">{preFlightFigureStats.willGenerate}</strong>{" "}
                            <span className="text-[10px]">(min({preFlightFigureStats.detected}, {preFlightFigureStats.cap}))</span>
                          </span>
                        </div>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                        Worked Examples per Sub-Strand
                      </label>
                      <select
                        value={generationSettings.workedExamplesMode}
                        onChange={(e) =>
                          setGenerationSettings((prev) => ({
                            ...prev,
                            workedExamplesMode: e.target.value as WorkedExamplesMode,
                          }))
                        }
                        className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                      >
                        <option value="auto">Auto — 1 per core concept/method (Recommended)</option>
                        <option value="standard">Standard (3: Easy / Moderate / Challenging)</option>
                        <option value="extended">Extended (5+ graded examples)</option>
                        <option value="unlimited">Unlimited — cover every concept &amp; variation</option>
                        <option value="custom">Custom Count (1–20)</option>
                      </select>

                      {generationSettings.workedExamplesMode === "custom" && (
                        <div className="mt-2 flex items-center gap-2">
                          <label className="text-[11px] font-medium text-muted-foreground whitespace-nowrap">
                            Examples count:
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={20}
                            value={generationSettings.customWorkedExamplesCount ?? 6}
                            onChange={(e) =>
                              setGenerationSettings((prev) => ({
                                ...prev,
                                customWorkedExamplesCount: Math.max(1, Math.min(20, Number(e.target.value) || 1)),
                              }))
                            }
                            className="w-20 px-2.5 py-1 text-xs bg-background border border-border rounded-lg text-foreground tabular-nums"
                          />
                          <span className="text-[10px] text-muted-foreground">(1–20)</span>
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                        End-of-Strand Summary &amp; Exam Tasks
                      </label>
                      <select
                        value={generationSettings.assessmentTasksMode}
                        onChange={(e) =>
                          setGenerationSettings((prev) => ({
                            ...prev,
                            assessmentTasksMode: e.target.value as AssessmentTasksMode,
                          }))
                        }
                        className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground"
                      >
                        <option value="auto">Auto — Summary, Checklist, Glossary &amp; Mixed Exam Qs</option>
                        <option value="standard">Standard (3–5 Tasks + Marking Scheme)</option>
                        <option value="comprehensive">Comprehensive (8–12 CBC/KNEC Tasks + Marking Scheme)</option>
                      </select>
                      <div className="mt-2 flex items-center gap-2">
                        <label className="text-[11px] font-medium text-muted-foreground whitespace-nowrap">
                          Tasks count:
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={20}
                          value={generationSettings.assessmentTasksCount ?? 5}
                          onChange={(e) =>
                            setGenerationSettings((prev) => ({
                              ...prev,
                              assessmentTasksCount: Math.max(0, Math.min(20, Number(e.target.value) || 0)),
                            }))
                          }
                          className="w-20 px-2.5 py-1 text-xs bg-background border border-border rounded-lg text-foreground tabular-nums"
                        />
                        <span className="text-[10px] text-muted-foreground">(0–20)</span>
                      </div>
                    </div>
                  </div>

                  {/* Sub-strand Practice Exercises + Answer Key + Overnight Batch Toggle */}
                  <div className="pt-2 border-t border-border flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex flex-wrap items-center gap-4">
                      <label className="inline-flex items-center gap-2 font-medium text-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={generationSettings.includeSubStrandExercises !== false}
                          onChange={(e) =>
                            setGenerationSettings((prev) => ({
                              ...prev,
                              includeSubStrandExercises: e.target.checked,
                            }))
                          }
                          className="rounded border-border text-primary focus:ring-primary"
                        />
                        <span>Include End-of-Sub-Strand Practice Exercises</span>
                      </label>
                      {generationSettings.includeSubStrandExercises !== false && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] text-muted-foreground">Questions/section:</span>
                          <input
                            type="number"
                            min={0}
                            max={20}
                            value={generationSettings.subStrandExercisesCount ?? 5}
                            onChange={(e) =>
                              setGenerationSettings((prev) => ({
                                ...prev,
                                subStrandExercisesCount: Math.max(0, Math.min(20, Number(e.target.value) || 0)),
                              }))
                            }
                            className="w-16 px-2 py-1 text-xs bg-background border border-border rounded-lg text-foreground tabular-nums"
                          />
                        </div>
                      )}
                      <label className="inline-flex items-center gap-2 font-medium text-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={generationSettings.includeAnswerKey !== false}
                          onChange={(e) =>
                            setGenerationSettings((prev) => ({
                              ...prev,
                              includeAnswerKey: e.target.checked,
                            }))
                          }
                          className="rounded border-border text-primary focus:ring-primary"
                        />
                        <span>Include Answer Key / Marking Scheme</span>
                      </label>
                    </div>

                    <label className="inline-flex items-center gap-2 font-medium text-foreground cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={Boolean(generationSettings.queueAsBatchJob)}
                        onChange={(e) =>
                          setGenerationSettings((prev) => ({
                            ...prev,
                            queueAsBatchJob: e.target.checked,
                          }))
                        }
                        className="rounded border-border text-primary focus:ring-primary"
                      />
                      <span>Queue Secondary Jobs as Overnight Batch (50% cheaper)</span>
                    </label>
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
                    className="w-full sm:w-auto justify-center px-5 py-2.5 bg-primary hover:bg-primary-hover text-primary-foreground text-sm font-semibold rounded-xl transition-colors disabled:opacity-50 flex items-center gap-2 whitespace-nowrap"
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

                {sessions.length > 1 && (
                  <div className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div>
                        <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                          Bulk Multi-Book Queue (Max 3 Concurrent Books)
                        </span>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          Select multiple extracted book sessions to queue in parallel alongside 5 global image workers.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleQueueBulkBooks}
                        disabled={isQueueingBulk || selectedBulkSessionIds.length === 0}
                        className="px-3.5 py-2 text-xs font-semibold bg-card hover:bg-muted text-foreground border border-border rounded-lg flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 shrink-0"
                      >
                        {isQueueingBulk ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Layers className="w-3.5 h-3.5 text-primary" />
                        )}
                        Queue Selected Books ({selectedBulkSessionIds.length} · Max 3 Concurrent)
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-40 overflow-y-auto">
                      {sessions.map((s) => {
                        const checked = selectedBulkSessionIds.includes(s.id);
                        const selectedUnits = s.units.filter((u) => u.selected).length;
                        return (
                          <label
                            key={`bulk_${s.id}`}
                            className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                              checked
                                ? "bg-primary/5 border-primary/40 text-foreground"
                                : "bg-background border-border text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setSelectedBulkSessionIds((prev) =>
                                  e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id)
                                );
                              }}
                              className="rounded border-border text-primary focus:ring-primary shrink-0"
                            />
                            <span className="truncate font-medium text-foreground flex-1">
                              {s.level} {s.subject}
                            </span>
                            <span className="text-[10px] tabular-nums shrink-0">
                              {selectedUnits}/{s.units.length}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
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
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <div className="px-3 py-1.5 rounded-xl bg-muted/50 border border-border text-[11px] font-medium text-foreground tabular-nums whitespace-nowrap">
                  Queue: <strong>{queueStats.processing}</strong> Active · <strong>{queueStats.pending}</strong> Pending · Max 3 Concurrent
                </div>
                {settings?.sites?.length ? (
                  <select
                    value={jobsSiteId}
                    onChange={(e) => {
                      setJobsSiteOverridden(true);
                      setJobsSiteId(e.target.value);
                    }}
                    aria-label="Target WordPress site for publishing"
                    className="px-3 py-2 text-xs bg-background border border-border rounded-xl text-foreground w-full sm:w-auto max-w-full min-w-0"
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
                  className="px-4 py-2 text-xs font-semibold bg-muted hover:bg-muted-hover text-foreground rounded-xl border border-border flex items-center gap-2 whitespace-nowrap"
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
                const pendingCount = job.results.filter((r) => r.status === "pending").length;
                const activeUnitIndex = job.results.findIndex((r) => r.status === "processing");
                const activeUnit = activeUnitIndex >= 0 ? job.results[activeUnitIndex] : null;
                const elapsedSec = Math.max(0, Math.floor((elapsedTick - (job.createdAt || elapsedTick)) / 1000));
                const elapsedMin = Math.floor(elapsedSec / 60);
                const elapsedRemSec = elapsedSec % 60;
                const elapsedLabel = `${elapsedMin}:${String(elapsedRemSec).padStart(2, "0")}`;
                const idleSec = Math.max(0, Math.floor((elapsedTick - (job.updatedAt || job.createdAt || elapsedTick)) / 1000));
                const canResume =
                  (isRunning && idleSec >= 15) ||
                  ((job.status === "failed" || job.status === "cancelled") && (pendingCount > 0 || errCount > 0)) ||
                  (job.status === "completed" && errCount > 0);
                const isResuming = resumingJobId === job.id;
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
                          {canResume && (
                            <button
                              type="button"
                              onClick={() => handleResumeJob(job.id)}
                              disabled={isResuming}
                              className="px-3 py-1.5 text-xs font-semibold bg-primary/10 hover:bg-primary/20 text-primary border border-primary/25 rounded-lg flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                            >
                              {isResuming ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Play className="w-3.5 h-3.5" />
                              )}
                              {errCount > 0 && !isRunning ? "Retry Failed Units" : "Resume Batch"}
                            </button>
                          )}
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
                                onClick={() => handleDownloadBookDocx(job)}
                                disabled={downloadingBookJobId === job.id}
                                className="px-3.5 py-2 text-xs font-semibold bg-indigo-600/10 hover:bg-indigo-600/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 rounded-xl flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                                title="Download all completed strands stitched into a single 100+ page A4 Book (.docx) with Cover, TOC, Strand breaks & End-of-Book Exam"
                              >
                                {downloadingBookJobId === job.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <BookOpen className="w-3.5 h-3.5" />
                                )}
                                Download Complete Book (.docx)
                              </button>
                              <button
                                type="button"
                                onClick={() => handlePolishBookDocx(job)}
                                disabled={polishingBookJobId === job.id}
                                className="px-3.5 py-2 text-xs font-semibold bg-primary/10 hover:bg-primary/20 text-primary border border-primary/30 rounded-xl flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                                title="Run Final KICD QA Polish: repairs LaTeX/escapes/mojibake, verifies anchored figures, enforces Heading 1-3 Word TOC & exports polished Book (.docx)"
                              >
                                {polishingBookJobId === job.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <ShieldCheck className="w-3.5 h-3.5" />
                                )}
                                Final KICD QA Polish (.docx)
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDownloadJobZip(job)}
                                disabled={downloadingZipJobId === job.id}
                                className="px-3.5 py-2 text-xs font-semibold bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 rounded-xl flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                                title="Download all completed lessons as a single .zip of themed A4 .docx files"
                              >
                                {downloadingZipJobId === job.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <FileText className="w-3.5 h-3.5" />
                                )}
                                Download All (.zip)
                              </button>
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

                      {qaPolishStatsByJob[job.id] && (
                        <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/5 border border-emerald-500/25 text-xs text-foreground flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
                          <span className="font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                            Final KICD QA Polish Verified
                          </span>
                          <span>
                            Units Audited: <strong>{qaPolishStatsByJob[job.id].unitsAudited}</strong>
                          </span>
                          <span>
                            LaTeX / Escape Fixes: <strong>{qaPolishStatsByJob[job.id].spacingAndLatexFixes}</strong>
                          </span>
                          <span>
                            Currency Fixes: <strong>{qaPolishStatsByJob[job.id].currencyFixes}</strong>
                          </span>
                          <span>
                            Duplicate Figures Removed: <strong>{qaPolishStatsByJob[job.id].duplicateFiguresRemoved}</strong>
                          </span>
                          <span>
                            Leaked Tags Stripped: <strong>{qaPolishStatsByJob[job.id].leakedTokensStripped}</strong>
                          </span>
                          <span>
                            Verified Figures: <strong>{qaPolishStatsByJob[job.id].verifiedFigures}</strong>
                          </span>
                        </div>
                      )}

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

                      {/* Live 4-Stage Progress Panel + Token Efficiency Metrics */}
                      <div className="space-y-3">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                          {[
                            { id: 1, label: "1. Parsing PDF pages", done: true, active: false },
                            { id: 2, label: "2. Extracting outline", done: true, active: false },
                            {
                              id: 3,
                              label: "3. Generating sections",
                              done:
                                job.status === "completed" ||
                                job.currentStage === "diagrams_docx" ||
                                job.currentStage === "completed",
                              active: isRunning && job.currentStage !== "diagrams_docx",
                            },
                            {
                              id: 4,
                              label: "4. Diagrams & .DOCX",
                              done: job.status === "completed" || job.currentStage === "completed",
                              active: isRunning && job.currentStage === "diagrams_docx",
                            },
                          ].map((st) => (
                            <div
                              key={st.id}
                              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border ${
                                st.done
                                  ? "bg-emerald-500/5 border-emerald-500/20 text-emerald-700 dark:text-emerald-300 font-medium"
                                  : st.active
                                  ? "bg-primary/10 border-primary/25 text-primary font-semibold"
                                  : "bg-muted/40 border-border text-muted-foreground"
                              }`}
                            >
                              {st.done ? (
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              ) : st.active ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                              ) : (
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                              )}
                              <span className="truncate">{st.label}</span>
                            </div>
                          ))}
                        </div>

                        {isRunning && (
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-primary font-medium">
                            <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                              {job.currentStageLabel
                                ? job.currentStageLabel
                                : activeUnit
                                ? `3. Generating lesson ${activeUnitIndex + 1} of ${job.results.length}: ${activeUnit.subStrandCode} ${activeUnit.title}`
                                : job.status === "pending" && idleSec >= 10
                                ? "Worker delayed — click Resume Batch or wait for auto-resume"
                                : "Starting curriculum batch worker..."}
                            </span>
                            <span className="text-muted-foreground tabular-nums shrink-0">
                              Elapsed {elapsedLabel} · {job.progress}%
                            </span>
                          </div>
                        )}
                        {job.error && (
                          <div className="px-3 py-2 rounded-lg bg-destructive/10 border border-destructive/20 text-xs text-destructive">
                            {job.error}
                          </div>
                        )}
                        <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden">
                          <div
                            className={`h-full bg-primary transition-all duration-300 ${
                              isRunning && job.progress === 0 ? "animate-pulse" : ""
                            }`}
                            style={{ width: `${isRunning && job.progress === 0 ? 5 : job.progress}%` }}
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground tabular-nums">
                          <span>
                            Progress: <strong className="text-foreground">{doneCount}/{job.results.length}</strong> lessons ready
                            {job.totalSectionsCount && job.totalSectionsCount > 0 && isRunning
                              ? ` · Section ${job.completedSectionsCount || 0}/${job.totalSectionsCount}`
                              : ""}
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

                              {/* Live streaming subheading checklist (1.1.1 -> 1.1.20 checkmarks) */}
                              {Array.isArray(u.subSections) && u.subSections.length > 0 && (() => {
                                const firstSubError = u.subSections.find((s) => s.status === "error" && s.error)?.error;
                                return (
                                  <div className="pt-1.5 space-y-1.5">
                                    {firstSubError && (
                                      <div className="flex items-start gap-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
                                        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                        <span className="leading-snug">{firstSubError}</span>
                                      </div>
                                    )}
                                    <div className="flex flex-wrap gap-1.5">
                                      {u.subSections.map((sec, secIdx) => (
                                        <span
                                          key={`${u.unitId}_${sec.code || "sec"}_${secIdx}`}
                                          title={`${sec.code ? `${sec.code} ` : ""}${sec.title}${sec.wordCount ? ` (${sec.wordCount} words)` : ""}${sec.error ? ` — ${sec.error}` : ""}`}
                                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] tabular-nums max-w-[230px] ${
                                            sec.status === "done"
                                              ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300 font-medium"
                                              : sec.status === "processing"
                                              ? "bg-primary/10 border-primary/25 text-primary font-semibold"
                                              : sec.status === "error"
                                              ? "bg-amber-500/10 border-amber-500/25 text-amber-700 dark:text-amber-300"
                                              : "bg-muted/40 border-border text-muted-foreground"
                                          }`}
                                        >
                                          {sec.status === "done" ? (
                                            <Check className="w-2.5 h-2.5 shrink-0" />
                                          ) : sec.status === "processing" ? (
                                            <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                                          ) : sec.status === "error" ? (
                                            <AlertCircle className="w-2.5 h-2.5 shrink-0" />
                                          ) : (
                                            <Clock className="w-2.5 h-2.5 shrink-0" />
                                          )}
                                          <span className="truncate">
                                            {sec.code} {sec.title}
                                          </span>
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                );
                              })()}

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
                                    <span>
                                      {formatNumber(u.wordCount)}
                                      {u.targetWordCount ? ` / ~${formatNumber(u.targetWordCount)}` : ""} words
                                    </span>
                                  </>
                                )}
                                {typeof u.mediaCount === "number" && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{u.mediaCount} diagrams</span>
                                  </>
                                )}
                                {u.visualBudgetSummary && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>
                                      Visual Budget: SVG {u.visualBudgetSummary.tier1CodeCount} · Tables{" "}
                                      {u.visualBudgetSummary.tier2TableCount} · AI{" "}
                                      {u.visualBudgetSummary.tier3ImageCount} (P1:{u.visualBudgetSummary.p1Count}/P2:
                                      {u.visualBudgetSummary.p2Count}/P3:{u.visualBudgetSummary.p3Count})
                                    </span>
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
                                {(() => {
                                  const failedSubCount = (u.subSections || []).filter(
                                    (s) => s.status === "error" || s.status === "pending"
                                  ).length;
                                  if (failedSubCount === 0) return null;
                                  const isRetryingThisUnit = retryingSectionsKey === `${job.id}_${u.unitId}`;
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => handleRetryFailedSections(u, job)}
                                      disabled={isRetryingThisUnit}
                                      className="px-3 py-1.5 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap shadow-sm disabled:opacity-50"
                                      title="Continue generating only the failed or incomplete orange (!) sections from where it stopped without regenerating completed sections"
                                    >
                                      {isRetryingThisUnit ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <RefreshCw className="w-3.5 h-3.5" />
                                      )}
                                      {isRetryingThisUnit
                                        ? "Resuming..."
                                        : `Resume Failed Sections (${failedSubCount})`}
                                    </button>
                                  );
                                })()}
                                {u.dryRunDiagrams && u.dryRunDiagrams.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => setStudioUnit({ job, unit: u })}
                                    className="px-3 py-1.5 text-xs font-semibold bg-amber-500 text-white hover:bg-amber-600 rounded-lg flex items-center gap-1.5 whitespace-nowrap shadow-sm"
                                  >
                                    <Sparkles className="w-3.5 h-3.5" />
                                    Approve Diagrams ({u.dryRunDiagrams.length})
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setStudioUnit({ job, unit: u })}
                                  className="px-3 py-1.5 text-xs font-semibold bg-primary/10 hover:bg-primary/20 text-primary rounded-lg border border-primary/25 flex items-center gap-1.5 whitespace-nowrap"
                                  title="Edit individual sections in place, run $0 preflight linter, reuse/edit diagrams, and export clean TTS/Print/Questions-only DOCX"
                                >
                                  <Wand2 className="w-3.5 h-3.5" />
                                  In-Place Studio
                                  {u.lintReport && !u.lintReport.passed ? ` (${u.lintReport.errorCount})` : ""}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setSecondaryUnit({ job, unit: u })}
                                  className="px-3 py-1.5 text-xs font-semibold bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 rounded-lg border border-emerald-500/30 flex items-center gap-1.5 whitespace-nowrap"
                                  title="Spin off Topical Q&A Banks, Exams & Separate Marking Schemes, KICD CBC Lesson Plans, and Records of Work"
                                >
                                  <ShieldCheck className="w-3.5 h-3.5" />
                                  Spin-Off Resources
                                </button>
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
                                  onClick={() => handleRegenerateUnitDiagrams(u, job)}
                                  disabled={regeneratingDiagramsKey === `${job.id}_${u.unitId}`}
                                  className="px-3 py-1.5 text-xs font-semibold bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 rounded-lg border border-amber-500/30 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                                  title="Generate brand-new original copyright-free SVG & 300 DPI PNG diagrams for this unit"
                                >
                                  {regeneratingDiagramsKey === `${job.id}_${u.unitId}` ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Sparkles className="w-3.5 h-3.5" />
                                  )}
                                  {regeneratingDiagramsKey === `${job.id}_${u.unitId}`
                                    ? "Drawing..."
                                    : "Original Diagrams"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDownloadUnitDocx(u, job)}
                                  disabled={downloadingDocxKey === `${job.id}_${u.unitId}`}
                                  className="px-3 py-1.5 text-xs font-semibold bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 rounded-lg border border-emerald-500/30 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                                  title="Download formatted A4 Word document (.docx) with tables, subscripts, and diagrams"
                                >
                                  {downloadingDocxKey === `${job.id}_${u.unitId}` ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <FileText className="w-3.5 h-3.5" />
                                  )}
                                  {downloadingDocxKey === `${job.id}_${u.unitId}`
                                    ? "Building..."
                                    : "Download .docx"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleSaveUnitToDrive(u, job)}
                                  className="px-3 py-1.5 text-xs font-semibold bg-info/10 hover:bg-info/20 text-info rounded-lg border border-info/30 flex items-center gap-1.5 whitespace-nowrap"
                                  title="Upload and save formatted Word document (.docx) to Google Drive"
                                >
                                  <FolderOpen className="w-3.5 h-3.5" />
                                  Save to Drive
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

      {activeSubTab === "media_library" && (
        <SavedNotesMediaLibrary
          sites={settings?.sites || []}
          drafts={drafts}
          setDrafts={setDrafts}
          onOpenDraft={onOpenDraft}
        />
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

              {(() => {
                const pGrade = previewUnit.job.hierarchy?.grade || previewUnit.job.level;
                const pSubject = previewUnit.job.hierarchy?.subject || previewUnit.job.subject;
                const resolvedPreview = resolveExportTheme(selectedThemeOverride, pGrade, pSubject);
                return (
                  <article
                    className="notes-article-preview max-w-none text-sm leading-relaxed"
                    style={getThemeCssVars(resolvedPreview.theme, pSubject) as React.CSSProperties}
                    dangerouslySetInnerHTML={{
                      __html: sanitizePreviewHtml(previewUnit.unit.contentHtml || ""),
                    }}
                  />
                );
              })()}
            </div>

            <div className="px-6 py-3.5 border-t border-border flex flex-wrap items-center justify-between gap-3 bg-muted/20">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Palette className="w-3.5 h-3.5 text-primary" />
                <select
                  value={selectedThemeOverride}
                  onChange={(e) => setSelectedThemeOverride(e.target.value)}
                  className="px-2.5 py-1 text-xs bg-background border border-border rounded-lg text-foreground"
                >
                  <option value="auto">Auto (Match Grade &amp; Subject)</option>
                  <option value="savanna_spark">Savanna Spark (Teacher.co.ke Signature)</option>
                  {DESIGN_THEME_LIST.filter((t) => t.key !== "savanna_spark").map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.label}
                    </option>
                  ))}
                </select>
                <span className="hidden sm:inline">
                  • Tags: {(previewUnit.unit.tags || []).join(", ") || "—"}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleRegenerateUnitDiagrams(previewUnit.unit, previewUnit.job)}
                  disabled={
                    regeneratingDiagramsKey === `${previewUnit.job.id}_${previewUnit.unit.unitId}`
                  }
                  className="px-3 py-2 text-xs font-semibold bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 rounded-xl border border-amber-500/30 flex items-center gap-1.5 disabled:opacity-50"
                >
                  {regeneratingDiagramsKey === `${previewUnit.job.id}_${previewUnit.unit.unitId}` ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  New Diagrams
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadUnitDocx(previewUnit.unit, previewUnit.job)}
                  disabled={
                    downloadingDocxKey === `${previewUnit.job.id}_${previewUnit.unit.unitId}`
                  }
                  className="px-3 py-2 text-xs font-semibold bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 rounded-xl border border-emerald-500/30 flex items-center gap-1.5 disabled:opacity-50"
                >
                  {downloadingDocxKey === `${previewUnit.job.id}_${previewUnit.unit.unitId}` ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FileText className="w-3.5 h-3.5" />
                  )}
                  Download A4 .docx
                </button>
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

      {/* Google Drive Picker Modal */}
      {showDrivePicker && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-2xl w-full max-h-[80vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-6 py-4 border-b border-border flex items-center justify-between">
              <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                <FolderOpen className="w-5 h-5 text-info" />
                Select File from Google Drive
              </h3>
              <button
                type="button"
                onClick={() => setShowDrivePicker(false)}
                className="p-1.5 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 overflow-y-auto flex-1 space-y-3">
              {isFetchingDrive ? (
                <div className="py-12 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
                  <Loader2 className="w-5 h-5 animate-spin text-info" />
                  Loading your Google Drive files...
                </div>
              ) : driveFiles.length === 0 ? (
                <div className="py-12 text-center text-xs text-muted-foreground">
                  No files found in your Google Drive.
                </div>
              ) : (
                <div className="space-y-2">
                  {driveFiles.map((df) => (
                    <div
                      key={df.id}
                      onClick={() => handleImportDriveFile(df)}
                      className="p-3 bg-background hover:bg-muted/40 border border-border rounded-xl flex items-center justify-between gap-3 cursor-pointer transition-colors"
                    >
                      <div className="min-w-0 flex items-center gap-3">
                        <FileText className="w-5 h-5 text-primary shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-foreground truncate">{df.name}</div>
                          <div className="text-[10px] text-muted-foreground truncate font-mono">{df.mimeType}</div>
                        </div>
                      </div>
                      <span className="px-2.5 py-1 text-xs font-semibold bg-primary/10 text-primary rounded-lg shrink-0">
                        Import
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MasterDoc In-Place Section Editor & Zero-Token Re-Exporter Modal */}
      {studioUnit && (
        <UnitMasterDocEditorModal
          job={studioUnit.job}
          unit={studioUnit.unit}
          userId={userId}
          isSuperAdmin={isSuperAdmin}
          selectedThemeOverride={selectedThemeOverride}
          onJobUpdated={handleJobUpdatedFromModal}
          onClose={() => setStudioUnit(null)}
        />
      )}

      {/* Bulk Secondary Resources Studio Drawer */}
      {secondaryUnit && (
        <SecondaryResourcesDrawer
          job={secondaryUnit.job}
          unit={secondaryUnit.unit}
          userId={userId}
          isSuperAdmin={isSuperAdmin}
          onJobUpdated={handleJobUpdatedFromModal}
          onClose={() => setSecondaryUnit(null)}
        />
      )}

      {/* KICD QA System Instructions Modal */}
      {showSystemInstructionsModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden shadow-xl">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-primary shrink-0" />
                  <span>Google AI Studio System Instructions · KICD QA Standard</span>
                </h3>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Auto-populated for <strong>{activeHierarchy.grade || kicdGrade}</strong> ·{" "}
                  <strong>{activeHierarchy.subject || kicdSubject}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSystemInstructionsModal(false)}
                className="p-1.5 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground shrink-0"
                aria-label="Close system instructions"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto flex-1 space-y-3">
              <pre className="p-4 rounded-xl bg-muted/40 border border-border text-xs font-mono text-foreground whitespace-pre-wrap leading-relaxed select-all">
                {systemInstructionsPromptText}
              </pre>
            </div>
            <div className="px-5 py-3.5 border-t border-border flex items-center justify-end gap-2 bg-muted/20">
              <button
                type="button"
                onClick={() => setShowSystemInstructionsModal(false)}
                className="px-3.5 py-2 text-xs font-medium bg-background hover:bg-muted text-foreground border border-border rounded-lg"
              >
                Close
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(systemInstructionsPromptText);
                    setCopiedSystemInstructions(true);
                    setTimeout(() => setCopiedSystemInstructions(false), 2500);
                  } catch {
                    setErrorMsg("Clipboard write denied; select text above to copy manually.");
                  }
                }}
                className="px-4 py-2 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-lg flex items-center gap-1.5 whitespace-nowrap"
              >
                {copiedSystemInstructions ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    Copied Instructions
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy System Instructions
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Saved Outlines & Queue History Drawer (IndexedDB + Server Synced) */}
      {showOutlinesDrawer && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex justify-end">
          <div className="bg-card border-l border-border w-full max-w-xl h-full flex flex-col shadow-2xl">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <History className="w-4 h-4 text-primary shrink-0" />
                  <span>Outlines &amp; Queue History ({savedOutlines.length})</span>
                </h3>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Every parsed outline is saved in IndexedDB immediately so refreshing or switching slots never loses your work.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOutlinesDrawer(false)}
                className="p-1.5 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground shrink-0"
                aria-label="Close outlines drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1 space-y-3">
              {savedOutlines.length === 0 ? (
                <div className="py-12 text-center space-y-2 text-xs text-muted-foreground">
                  <FolderOpen className="w-8 h-8 mx-auto opacity-60" />
                  <p className="font-semibold text-foreground">No saved outlines yet</p>
                  <p>Parse any subject in Slot 1, Slot 2, or Slot 3 to store its outline permanently.</p>
                </div>
              ) : (
                savedOutlines.map((item) => {
                  const selectedUnits = item.session.units.filter((u) => u.selected).length;
                  const totalUnits = item.session.units.length;
                  const isActive = activeSession?.id === item.id;
                  return (
                    <div
                      key={`hist_${item.id}`}
                      className={`p-3.5 rounded-xl border space-y-2.5 ${
                        isActive ? "border-primary bg-primary/[0.04]" : "border-border bg-background"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-foreground truncate">
                            {item.grade} · {item.subject}
                          </div>
                          <div className="text-[11px] text-muted-foreground truncate">
                            {item.fileName} · {selectedUnits}/{totalUnits} sub-strands
                            {item.inputMode ? ` · ${item.inputMode}` : ""}
                          </div>
                        </div>
                        {item.lastJobStatus && (
                          <span className="px-2 py-0.5 text-[10px] font-semibold rounded-md border border-border bg-muted text-foreground uppercase shrink-0">
                            {item.lastJobStatus}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleStartGenerationForSession(item.session, item.slotIndex)}
                          disabled={isStartingJob || selectedUnits === 0}
                          className="px-3 py-1.5 text-[11px] font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-lg flex items-center gap-1 disabled:opacity-50"
                        >
                          <Play className="w-3 h-3" />
                          Generate Notes
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveSession(item.session);
                            setActiveSubTab("extract");
                            setShowOutlinesDrawer(false);
                          }}
                          className="px-3 py-1.5 text-[11px] font-semibold bg-card hover:bg-muted text-foreground border border-border rounded-lg flex items-center gap-1"
                        >
                          <Edit3 className="w-3 h-3" />
                          Edit Outline
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSavedOutline(item.id)}
                          className="px-2.5 py-1.5 text-[11px] font-semibold text-destructive hover:bg-destructive/10 border border-border rounded-lg flex items-center gap-1 ml-auto"
                        >
                          <Trash2 className="w-3 h-3" />
                          Delete
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
