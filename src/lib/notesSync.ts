import { doc, setDoc } from "firebase/firestore";
import { db, handleFirestoreError, OperationType, sanitizeForFirestore } from "./firebase";
import {
  ArticleDraft,
  ArticleVersion,
  BatchQueueRecord,
  DiagramLibraryEntry,
  DryRunDiagramProposal,
  ExamPaperFormat,
  ExamType,
  HybridDiagramType,
  KicdCurriculumReference,
  MasterDocJson,
  NotesCurriculumHierarchy,
  NotesExtractionSession,
  NotesGenerationJob,
  NotesGenerationSettings,
  NotesGenerationUnitResult,
  NotesInputMode,
  NotesOriginalityMode,
  NotesOutputPackaging,
  NotesPublishDestinationConfig,
  NotesSplitMode,
  UploadedImageMetadata,
  WPSite,
} from "../types";
import { countWordsFromHtml } from "./articlePresets";
import { normalizeContentScores } from "./editorialConfig";
import { recordPublishedUrlInCatalog } from "./publishedCatalog";
import { saveDraftsLocally } from "./storage";

async function parseApiJson(res: Response): Promise<any> {
  const raw = await res.text().catch(() => "");
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { _nonJsonError: raw.slice(0, 200) };
  }
}

export async function extractNotesDocumentApi(params: {
  userId: string;
  file?: File;
  files?: File[];
  blueprintFiles?: File[];
  referenceFiles?: File[];
  inputMode?: NotesInputMode;
  levelOverride?: string;
  subjectOverride?: string;
  resourceTypeOverride?: string;
  schoolLevelOverride?: string;
  splitMode?: NotesSplitMode;
  outputPackaging?: NotesOutputPackaging;
  autoMergeShortUnits?: boolean;
  autoMergeMinWords?: number;
  kicdReference?: KicdCurriculumReference;
}): Promise<NotesExtractionSession> {
  const form = new FormData();
  const orderedFiles = params.files && params.files.length > 0 ? params.files : params.file ? [params.file] : [];
  const bpFiles = params.blueprintFiles || [];
  const refFiles = params.referenceFiles || [];
  if (orderedFiles.length === 0 && bpFiles.length === 0 && refFiles.length === 0) {
    throw new Error("No file selected for extraction.");
  }
  for (const f of orderedFiles) {
    form.append("files", f);
  }
  for (const f of bpFiles) {
    form.append("blueprintFiles", f);
  }
  for (const f of refFiles) {
    form.append("referenceFiles", f);
  }
  form.append("userId", params.userId);
  if (params.inputMode) form.append("inputMode", params.inputMode);
  if (params.levelOverride?.trim()) form.append("level", params.levelOverride.trim());
  if (params.subjectOverride?.trim()) form.append("subject", params.subjectOverride.trim());
  if (params.resourceTypeOverride?.trim()) form.append("resourceType", params.resourceTypeOverride.trim());
  if (params.schoolLevelOverride?.trim()) form.append("schoolLevel", params.schoolLevelOverride.trim());
  if (params.splitMode) form.append("splitMode", params.splitMode);
  if (params.outputPackaging) form.append("outputPackaging", params.outputPackaging);
  if (params.kicdReference) form.append("kicdReference", JSON.stringify(params.kicdReference));
  if (typeof params.autoMergeShortUnits === "boolean") {
    form.append("autoMergeShortUnits", params.autoMergeShortUnits ? "true" : "false");
  }
  if (typeof params.autoMergeMinWords === "number") {
    form.append("autoMergeMinWords", String(params.autoMergeMinWords));
  }

  let lastErr: Error | null = null;
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch("/api/notes/extract", {
        method: "POST",
        body: form,
      });
      const data = await parseApiJson(res);
      if (!res.ok) {
        if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < MAX_ATTEMPTS) {
          lastErr = new Error(`Temporary server timeout (HTTP ${res.status}) while parsing document.`);
          await new Promise((r) => setTimeout(r, attempt * 1500));
          continue;
        }
        const fallbackMsg =
          res.status === 413
            ? "File is too large for upload (HTTP 413). Compress the PDF or split it into smaller parts."
            : res.status === 504 || res.status === 502
            ? `Parsing timed out on the server (HTTP ${res.status}). Retry or split a very large PDF.`
            : data?._nonJsonError
            ? `Failed to extract document (HTTP ${res.status}). Please retry.`
            : "Failed to extract document notes.";
        throw new Error(data?.error || fallbackMsg);
      }
      if (!data?.session?.id) {
        throw new Error("Server returned an incomplete extraction session.");
      }
      return data.session as NotesExtractionSession;
    } catch (err: any) {
      const isNetworkError =
        err?.name === "TypeError" || /failed to fetch|networkerror|load failed/i.test(String(err?.message || ""));
      if (isNetworkError && attempt < MAX_ATTEMPTS) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, attempt * 1500));
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error("Failed to extract document notes.");
}

export async function importDriveLinkApi(params: {
  userId: string;
  driveUrl: string;
  level?: string;
  subject?: string;
  resourceType?: string;
  schoolLevel?: string;
  splitMode?: NotesSplitMode;
  outputPackaging?: NotesOutputPackaging;
  kicdReference?: KicdCurriculumReference;
}): Promise<{ ok: boolean; session?: NotesExtractionSession; restricted?: boolean; error?: string }> {
  const res = await fetch("/api/notes/import-drive-link", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await parseApiJson(res);
  if (!res.ok) {
    return {
      ok: false,
      restricted: Boolean(data?.restricted),
      error: data?.error || "Could not fetch file from Google Drive link.",
    };
  }
  return { ok: true, session: data?.session as NotesExtractionSession };
}

export async function extractTextNotesApi(params: {
  userId: string;
  title?: string;
  rawText: string;
  level?: string;
  subject?: string;
  resourceType?: string;
  schoolLevel?: string;
  splitMode?: NotesSplitMode;
  outputPackaging?: NotesOutputPackaging;
  kicdReference?: KicdCurriculumReference;
}): Promise<NotesExtractionSession> {
  const res = await fetch("/api/notes/extract-text", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await parseApiJson(res);
  if (!res.ok || !data?.session?.id) {
    throw new Error(data?.error || "Failed to extract pasted curriculum text.");
  }
  return data.session as NotesExtractionSession;
}

export async function lookupKicdCurriculumApi(params: {
  level: string;
  grade: string;
  subject: string;
  url?: string;
}): Promise<KicdCurriculumReference> {
  const res = await fetch("/api/notes/kicd-lookup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await parseApiJson(res);
  if (!res.ok || !data?.reference) {
    throw new Error(data?.error || "Failed to fetch KICD curriculum reference.");
  }
  return data.reference as KicdCurriculumReference;
}

export async function downloadJobZipApi(params: {
  jobId: string;
  userId: string;
  isSuperAdmin?: boolean;
  unitIds?: string[];
  siteName?: string;
  mode?: NotesOriginalityMode;
  outputPackaging?: NotesOutputPackaging;
  selectedThemeOverride?: string;
}): Promise<Blob> {
  const res = await fetch("/api/notes/download-zip", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await parseApiJson(res);
    throw new Error(err?.error || "Failed to download ZIP package.");
  }
  return await res.blob();
}

export async function downloadBookDocxApi(params: {
  jobId: string;
  userId: string;
  isSuperAdmin?: boolean;
  unitIds?: string[];
  siteName?: string;
  mode?: NotesOriginalityMode;
  selectedThemeOverride?: string;
}): Promise<Blob> {
  const res = await fetch("/api/notes/download-book-docx", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await parseApiJson(res);
    throw new Error(err?.error || "Failed to download Complete Book (.docx).");
  }
  return await res.blob();
}

export interface QaPolishStats {
  unitsAudited: number;
  spacingAndLatexFixes: number;
  currencyFixes: number;
  openerFixes: number;
  duplicateFiguresRemoved: number;
  leakedTokensStripped: number;
  verifiedFigures: number;
}

export async function polishBookDocxApi(params: {
  jobId: string;
  userId: string;
  isSuperAdmin?: boolean;
  unitIds?: string[];
  siteName?: string;
  mode?: NotesOriginalityMode;
  selectedThemeOverride?: string;
  designTheme?: string;
}): Promise<{ blob: Blob; fileName: string; qaStats: QaPolishStats | null }> {
  const res = await fetch("/api/notes/qa-polish-docx", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await parseApiJson(res);
    throw new Error(err?.error || "Failed to run Final KICD QA Polish (.docx).");
  }
  let qaStats: QaPolishStats | null = null;
  const statsHeader = res.headers.get("X-QA-Polish-Stats");
  if (statsHeader) {
    try {
      qaStats = JSON.parse(statsHeader) as QaPolishStats;
    } catch {
      qaStats = null;
    }
  }
  const cd = res.headers.get("Content-Disposition") || "";
  const match = cd.match(/filename="([^"]+)"/i);
  const fileName = match?.[1] || "complete-study-book-qa-polished.docx";
  const blob = await res.blob();
  return { blob, fileName, qaStats };
}

export async function listNotesSessionsApi(
  userId: string,
  isSuperAdmin = false
): Promise<NotesExtractionSession[]> {
  if (!userId) return [];
  const res = await fetch(
    `/api/notes/sessions?userId=${encodeURIComponent(userId)}&all=${isSuperAdmin ? "true" : "false"}`
  );
  if (!res.ok) return [];
  const data = await parseApiJson(res);
  return Array.isArray(data?.sessions)
    ? data.sessions.filter((s: any): s is NotesExtractionSession => Boolean(s && s.id))
    : [];
}

export async function updateNotesSessionApi(params: {
  sessionId: string;
  userId: string;
  isSuperAdmin?: boolean;
  level?: string;
  subject?: string;
  hierarchy?: Partial<NotesCurriculumHierarchy>;
  units?: {
    id: string;
    title?: string;
    slug?: string;
    strandTitle?: string;
    menuOrder?: number;
    selected?: boolean;
  }[];
  mergeUnitIdWithPrevious?: string;
  autoMergeMinWords?: number;
}): Promise<NotesExtractionSession> {
  const res = await fetch(`/api/notes/sessions/${encodeURIComponent(params.sessionId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Failed to update notes outline.");
  if (!data?.session?.id) {
    throw new Error("Server returned an incomplete session update.");
  }
  return data.session as NotesExtractionSession;
}

export async function deleteNotesSessionApi(
  sessionId: string,
  userId: string,
  isSuperAdmin = false
): Promise<boolean> {
  if (!sessionId || !userId) return false;
  const res = await fetch(
    `/api/notes/sessions/${encodeURIComponent(sessionId)}?userId=${encodeURIComponent(userId)}&all=${isSuperAdmin ? "true" : "false"}`,
    { method: "DELETE" }
  );
  if (!res.ok) return false;
  const data = await parseApiJson(res);
  return Boolean(data?.success);
}

export async function fetchNotesJobsApi(
  userId: string,
  isSuperAdmin = false
): Promise<NotesGenerationJob[]> {
  if (!userId) return [];
  const res = await fetch(
    `/api/notes-jobs?userId=${encodeURIComponent(userId)}&all=${isSuperAdmin ? "true" : "false"}`
  );
  if (!res.ok) return [];
  const data = await parseApiJson(res);
  return Array.isArray(data?.jobs)
    ? data.jobs.filter((j: any): j is NotesGenerationJob => Boolean(j && j.id))
    : [];
}

export type CreateNotesJobPayload = {
  userId: string;
  sessionId: string;
  siteName: string;
  siteLogoUrl?: string;
  targetSiteId?: string;
  urlBasePrefix?: string;
  destination?: NotesPublishDestinationConfig;
  hierarchy?: NotesCurriculumHierarchy;
  publishMode?: "draft" | "publish";
  publisherId?: string;
  publisherProfile?: any;
  personaId?: string;
  personaInstructions?: string;
  modelMode?: "balanced" | "quality" | "cost";
  designTheme?: string;
  visualMode?: "original_svg" | "hybrid" | "extracted";
  originalityMode?: NotesOriginalityMode;
  outputPackaging?: NotesOutputPackaging;
  generationSettings?: NotesGenerationSettings;
  kicdReference?: KicdCurriculumReference;
  optimization?: any;
};

function sanitizeCreateNotesPayload(payload: CreateNotesJobPayload): CreateNotesJobPayload {
  if (!payload.generationSettings) return payload;
  return {
    ...payload,
    generationSettings: {
      ...payload.generationSettings,
      maxImages: Math.max(1, Math.min(200, Number(payload.generationSettings.maxImages ?? 200) || 200)),
    },
  };
}

export async function createNotesJobApi(payload: CreateNotesJobPayload): Promise<NotesGenerationJob> {
  const res = await fetch("/api/notes-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sanitizeCreateNotesPayload(payload)),
  });
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Failed to start Notes-to-Posts generation job.");
  if (!data?.job?.id) {
    throw new Error("Server returned an incomplete job record.");
  }
  return data.job as NotesGenerationJob;
}

export async function bulkCreateNotesJobsApi(
  items: CreateNotesJobPayload[]
): Promise<{ jobs: NotesGenerationJob[]; activeWorkers: number; maxConcurrentBooks: number }> {
  const res = await fetch("/api/notes-jobs/bulk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items: items.map(sanitizeCreateNotesPayload) }),
  });
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Failed to queue bulk Notes-to-Posts books.");
  return {
    jobs: Array.isArray(data?.jobs) ? (data.jobs as NotesGenerationJob[]) : [],
    activeWorkers: Number(data?.activeWorkers || 0),
    maxConcurrentBooks: Number(data?.maxConcurrentBooks || 3),
  };
}

export async function regenerateUnitDiagramsApi(payload: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
  designTheme?: string;
  maxDiagrams?: number;
  generationSettings?: NotesGenerationSettings;
}): Promise<{ job: NotesGenerationJob; unit: NotesGenerationUnitResult }> {
  const res = await fetch(
    `/api/notes-jobs/${encodeURIComponent(payload.jobId)}/units/${encodeURIComponent(payload.unitId)}/regenerate-diagrams`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: payload.userId,
        isSuperAdmin: payload.isSuperAdmin,
        designTheme: payload.designTheme,
        maxDiagrams: payload.maxDiagrams,
        generationSettings: payload.generationSettings,
      }),
    }
  );
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Failed to generate original diagrams.");
  return data;
}

export async function listDiagramLibraryApi(subject?: string): Promise<DiagramLibraryEntry[]> {
  const q = subject ? `?subject=${encodeURIComponent(subject)}` : "";
  const res = await fetch(`/api/notes/diagram-library${q}`);
  if (!res.ok) return [];
  const data = await parseApiJson(res);
  return Array.isArray(data?.entries) ? data.entries : [];
}

export async function ensureUnitMasterDocApi(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
}): Promise<{ job: NotesGenerationJob; unit: NotesGenerationUnitResult; masterDoc: MasterDocJson }> {
  const res = await fetch(
    `/api/notes-jobs/${encodeURIComponent(params.jobId)}/units/${encodeURIComponent(params.unitId)}/ensure-master-doc`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Failed to load master_doc.json.");
  return data;
}

export async function retryFailedUnitSectionsApi(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
}): Promise<{
  job: NotesGenerationJob;
  unit: NotesGenerationUnitResult;
  retriedCount: number;
  remainingErrors: number;
}> {
  const res = await fetch(
    `/api/notes-jobs/${encodeURIComponent(params.jobId)}/units/${encodeURIComponent(params.unitId)}/retry-failed-sections`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Failed to retry failed sub-sections.");
  return data;
}

export async function approveDryRunDiagramsApi(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
  proposals: DryRunDiagramProposal[];
}): Promise<{ job: NotesGenerationJob; unit: NotesGenerationUnitResult }> {
  const res = await fetch(
    `/api/notes-jobs/${encodeURIComponent(params.jobId)}/units/${encodeURIComponent(params.unitId)}/dry-run-approve`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Failed to generate approved diagrams.");
  return data;
}

export async function editUnitSectionInPlaceApi(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
  sectionId: string;
  action:
    | "rewrite_simplify"
    | "add_kenyan_example"
    | "fix_expand"
    | "regenerate_qa"
    | "change_difficulty_mix"
    | "add_diagram"
    | "edit_diagram"
    | "reuse_diagram";
  customInstruction?: string;
  difficultyMix?: string;
  diagramPayload?: {
    diagramId?: string;
    libraryEntryId?: string;
    title?: string;
    diagramType?: HybridDiagramType;
    imagePrompt?: string;
    steps?: string[];
    keyPoint?: string;
  };
}): Promise<{ job: NotesGenerationJob; unit: NotesGenerationUnitResult }> {
  const res = await fetch(
    `/api/notes-jobs/${encodeURIComponent(params.jobId)}/units/${encodeURIComponent(params.unitId)}/in-place-edit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Failed to edit section in place.");
  return data;
}

export async function restoreUnitVersionApi(params: {
  jobId: string;
  unitId: string;
  versionId: string;
  userId: string;
  isSuperAdmin?: boolean;
}): Promise<{ job: NotesGenerationJob; unit: NotesGenerationUnitResult }> {
  const res = await fetch(
    `/api/notes-jobs/${encodeURIComponent(params.jobId)}/units/${encodeURIComponent(params.unitId)}/restore-version`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Failed to restore snapshot version.");
  return data;
}

export async function runPreflightLintApi(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
  repair?: boolean;
}): Promise<{ job: NotesGenerationJob; unit: NotesGenerationUnitResult }> {
  const res = await fetch(
    `/api/notes-jobs/${encodeURIComponent(params.jobId)}/units/${encodeURIComponent(params.unitId)}/preflight-lint`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Preflight lint failed.");
  return data;
}

export async function exportUnitZeroTokenFormatApi(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
  format: "questions_docx" | "marking_docx" | "tts_txt" | "tts_md" | "print_html" | "master_json";
  selectedThemeOverride?: string;
}): Promise<{ blob: Blob; fileName: string }> {
  const res = await fetch(
    `/api/notes-jobs/${encodeURIComponent(params.jobId)}/units/${encodeURIComponent(params.unitId)}/export-format`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );
  if (!res.ok) {
    const err = await parseApiJson(res);
    throw new Error(err?.error || "Zero-token export failed.");
  }
  const cd = res.headers.get("Content-Disposition") || "";
  const match = cd.match(/filename="([^"]+)"/i);
  const blob = await res.blob();
  return { blob, fileName: match?.[1] || `export-${params.format}` };
}

export async function generateSecondaryResourceApi(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
  kind: "question_bank" | "exam_pack" | "lesson_plans" | "records_of_work";
  selectedSectionCodes?: string[];
  questionCount?: number;
  difficultyFocus?: string;
  examType?: ExamType;
  totalMarks?: number;
  duration?: string;
  paperFormat?: ExamPaperFormat;
  term?: string;
  startingWeek?: number;
  lessonsPerWeek?: number;
  queueAsBatch?: boolean;
}): Promise<{
  job: NotesGenerationJob;
  unit: NotesGenerationUnitResult;
  queuedBatch?: BatchQueueRecord;
  cachedTokensSaved?: number;
}> {
  const res = await fetch(
    `/api/notes-jobs/${encodeURIComponent(params.jobId)}/units/${encodeURIComponent(params.unitId)}/secondary/generate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Failed to generate secondary curriculum resource.");
  return data;
}

export async function exportSecondaryResourceApi(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
  exportKind:
    | "student_exam_docx"
    | "teacher_marking_docx"
    | "qa_questions_docx"
    | "qa_answers_docx"
    | "lesson_plans_docx"
    | "records_work_docx"
    | "records_work_csv"
    | "records_work_xlsx";
  examId?: string;
}): Promise<{ blob: Blob; fileName: string }> {
  const res = await fetch(
    `/api/notes-jobs/${encodeURIComponent(params.jobId)}/units/${encodeURIComponent(params.unitId)}/secondary/export`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );
  if (!res.ok) {
    const err = await parseApiJson(res);
    throw new Error(err?.error || "Failed to export secondary resource.");
  }
  const cd = res.headers.get("Content-Disposition") || "";
  const match = cd.match(/filename="([^"]+)"/i);
  const blob = await res.blob();
  return { blob, fileName: match?.[1] || `${params.exportKind}.docx` };
}

export async function listBatchQueueApi(userId: string, isSuperAdmin = false): Promise<BatchQueueRecord[]> {
  const res = await fetch(
    `/api/notes/batches?userId=${encodeURIComponent(userId)}&all=${isSuperAdmin ? "true" : "false"}`
  );
  if (!res.ok) return [];
  const data = await parseApiJson(res);
  return Array.isArray(data?.batches) ? data.batches : [];
}

export async function refreshBatchStatusApi(batchId: string): Promise<BatchQueueRecord | null> {
  const res = await fetch(`/api/notes/batches/${encodeURIComponent(batchId)}/refresh`, {
    method: "POST",
  });
  if (!res.ok) return null;
  const data = await parseApiJson(res);
  return data?.batch || null;
}

export async function resumeNotesJobApi(
  jobId: string,
  userId: string,
  isSuperAdmin = false
): Promise<NotesGenerationJob> {
  const res = await fetch(`/api/notes-jobs/${encodeURIComponent(jobId)}/resume`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, isSuperAdmin }),
  });
  const data = await parseApiJson(res);
  if (!res.ok) {
    const err = new Error(data?.error || "Failed to resume curriculum batch job.") as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  if (!data?.job?.id) {
    throw new Error("Server returned an incomplete resumed job record.");
  }
  return data.job as NotesGenerationJob;
}

export async function restoreNotesJobApi(params: {
  userId: string;
  isSuperAdmin?: boolean;
  job: NotesGenerationJob;
}): Promise<{ job: NotesGenerationJob; sessionMissing: boolean; resumed: boolean }> {
  const res = await fetch("/api/notes-jobs/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await parseApiJson(res);
  if (!res.ok || !data?.job?.id) {
    throw new Error(data?.error || "Failed to restore saved batch job.");
  }
  return {
    job: data.job as NotesGenerationJob,
    sessionMissing: Boolean(data?.sessionMissing),
    resumed: Boolean(data?.resumed),
  };
}

export async function cancelNotesJobApi(
  jobId: string,
  userId: string,
  isSuperAdmin = false
): Promise<NotesGenerationJob | null> {
  const res = await fetch(`/api/notes-jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, isSuperAdmin }),
  });
  if (!res.ok) return null;
  const data = await parseApiJson(res);
  return data?.job?.id ? (data.job as NotesGenerationJob) : null;
}

export async function deleteNotesJobApi(
  jobId: string,
  userId: string,
  isSuperAdmin = false
): Promise<boolean> {
  const res = await fetch(
    `/api/notes-jobs/${encodeURIComponent(jobId)}?userId=${encodeURIComponent(userId)}&isSuperAdmin=${isSuperAdmin ? "true" : "false"}`,
    { method: "DELETE" }
  );
  return res.ok;
}

export async function publishNotesSeriesToWpApi(params: {
  jobId: string;
  userId: string;
  wpSite: WPSite;
  publishStatus: "draft" | "publish";
  unitIds?: string[];
  destinationOverride?: Partial<NotesPublishDestinationConfig>;
  hierarchyOverride?: Partial<NotesCurriculumHierarchy>;
  isSuperAdmin?: boolean;
}): Promise<{
  job: NotesGenerationJob;
  publishedCount: number;
  failedCount: number;
  errors: string[];
}> {
  const res = await fetch(`/api/notes-jobs/${encodeURIComponent(params.jobId)}/publish-wp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      userId: params.userId,
      wpSite: params.wpSite,
      publishStatus: params.publishStatus,
      unitIds: params.unitIds,
      destinationOverride: params.destinationOverride,
      hierarchyOverride: params.hierarchyOverride,
      isSuperAdmin: params.isSuperAdmin,
    }),
  });
  const data = await parseApiJson(res);
  if (!res.ok) {
    throw new Error(
      data?.error ||
        (res.status === 504 || res.status === 502
          ? "WordPress publishing timed out on the gateway, though posts may still be saving on the server. Refreshing batch status..."
          : `Failed to publish curriculum series to WordPress (HTTP ${res.status}).`)
    );
  }
  let resolvedJob: NotesGenerationJob | undefined = data?.job?.id ? data.job : undefined;
  if (!resolvedJob) {
    const latestJobs = await fetchNotesJobsApi(params.userId, Boolean(params.isSuperAdmin));
    resolvedJob = latestJobs.find((j) => j.id === params.jobId);
  }
  if (!resolvedJob) {
    throw new Error("WordPress publish finished, but the updated job payload was missing.");
  }
  return {
    job: resolvedJob,
    publishedCount: Number(data?.publishedCount ?? 0),
    failedCount: Number(data?.failedCount ?? 0),
    errors: Array.isArray(data?.errors) ? data.errors : [],
  };
}

let inFlightNotesSync: Promise<{ jobs: NotesGenerationJob[]; newlySyncedCount: number }> | null = null;

/**
 * Idempotently syncs completed Notes-to-Posts units into Firestore drafts + localforage
 * so each generated sub-strand lesson can be reviewed/edited in ArticleEditor or tracked in Dashboard.
 */
export async function syncNotesJobsToDrafts(params: {
  userId: string;
  isSuperAdmin?: boolean;
  currentDrafts: ArticleDraft[];
  onDraftsUpdated?: (nextDrafts: ArticleDraft[]) => void;
  onMergeDrafts?: (newDrafts: ArticleDraft[]) => void;
}): Promise<{ jobs: NotesGenerationJob[]; newlySyncedCount: number }> {
  if (inFlightNotesSync) return inFlightNotesSync;

  inFlightNotesSync = (async () => {
    const { userId, isSuperAdmin = false, currentDrafts, onDraftsUpdated, onMergeDrafts } = params;
    const jobs = await fetchNotesJobsApi(userId, isSuperAdmin);
    if (jobs.length === 0) return { jobs, newlySyncedCount: 0 };

    let workingDrafts = [...currentDrafts];
    const newlyChangedDrafts: ArticleDraft[] = [];
    const updatedJobs = [...jobs];

    for (let jIdx = 0; jIdx < updatedJobs.length; jIdx++) {
      const job = updatedJobs[jIdx];
      if (job.userId !== userId && !isSuperAdmin) continue;

      const toMark: { unitId: string; draftId: string }[] = [];

      for (const item of job.results || []) {
        if (item.status !== "done" || !item.contentHtml) continue;

        const deterministicDraftId = `ndraft_${job.id}_${item.index}`.slice(0, 90);
        const existing = workingDrafts.find((d) => d.id === deterministicDraftId);

        const isLivePermalink = Boolean(
          item.publishedUrl &&
            !item.publishedUrl.includes("?p=") &&
            !item.publishedUrl.includes("&p=") &&
            !item.publishedUrl.includes("&preview=true")
        );
        const draftStatus: "draft" | "published" = isLivePermalink ? "published" : "draft";

        const existingActiveVer = existing
          ? (existing.versions || []).find((v) => v.id === existing.activeVersionId) ||
            (existing.versions || [])[0]
          : undefined;
        const serverSyncVersionTs = item.lastWpSyncAt || 0;
        const contentUpdatedOnServer = Boolean(
          serverSyncVersionTs > 0 &&
            existingActiveVer &&
            (existingActiveVer.createdAt || 0) < serverSyncVersionTs
        );

        const needsUpdate =
          !existing ||
          !item.syncedDraftId ||
          existing.status !== draftStatus ||
          contentUpdatedOnServer ||
          (item.publishedUrl && existing.publishedUrl !== item.publishedUrl) ||
          (item.wpPostId && existing.wpPostId !== item.wpPostId);

        if (!needsUpdate) continue;

        const now = Date.now();
        const versionId = `nv_${job.id}_${item.index}`.slice(0, 90);
        const categories = Array.from(
          new Set(
            (item.hierarchyChain && item.hierarchyChain.length > 0
              ? item.hierarchyChain
              : [item.primaryCategory, ...(item.secondaryCategories || [])]
            ).filter((c): c is string => typeof c === "string" && c.trim().length > 0)
          )
        );

        const uploadedImages: UploadedImageMetadata[] = (item.mediaPlacements || [])
          .slice(0, 45)
          .map((mp) => ({
            id: mp.mediaId,
            url: mp.wpMediaUrl || mp.url,
            name: mp.seoFileName,
            alt: mp.altText,
            caption: mp.caption,
            seoFileName: mp.seoFileName,
            optimized: true,
            mimeType: "image/webp",
          }));

        const version: ArticleVersion = {
          id: existing?.activeVersionId || versionId,
          draftId: deterministicDraftId,
          userId: job.userId,
          versionNumber: 1,
          title: item.title.slice(0, 480),
          seoTitle: item.seoTitle || null,
          urlSlug: item.slug,
          siteName: job.siteName || "Teacher.co.ke",
          faqs: item.faqs || [],
          content: item.contentHtml,
          publisherId: job.publisherId || null,
          publisherName: job.publisherName || null,
          excerpt: item.metaDescription || item.excerpt || "",
          seoKeywords: item.seoKeywords || [],
          tags: item.tags || [],
          categories,
          scores: normalizeContentScores(item.scores),
          featuredImageUrl: item.featuredImageUrl || null,
          createdAt: item.lastWpSyncAt || item.completedAt || now,
          status: draftStatus,
          publishedUrl: item.publishedUrl || "",
          targetSiteId: item.wpSiteId || job.targetSiteId || "",
          wpPostId: item.wpPostId || "",
          scheduledAt: null,
          personaId: job.personaId || "",
          postPurpose: "evergreen_pillar",
          wordCount: item.wordCount || countWordsFromHtml(item.contentHtml),
          isEvergreen: true,
        };

        const draftToPersist: ArticleDraft = {
          id: deterministicDraftId,
          userId: job.userId,
          activeVersionId: version.id,
          type: "article",
          status: draftStatus,
          targetSiteId: item.wpSiteId || job.targetSiteId || null,
          wpPostId: item.wpPostId || null,
          publishedUrl: item.publishedUrl || null,
          versions: [version],
          imageSuggestions: [],
          uploadedImages,
          createdAt: existing?.createdAt || item.completedAt || now,
          generationSource: "notes_pipeline",
          sourceTopic: `${item.subStrandCode} ${item.title}`,
          notesJobId: job.id,
          notesSessionId: job.sessionId,
          notesUnitSlug: item.slug,
          ...(job.destination ? { notesDestination: job.destination } : {}),
          ...(job.hierarchy ? { notesHierarchy: job.hierarchy } : {}),
          ...(typeof item.menuOrder === "number" ? { notesMenuOrder: item.menuOrder } : {}),
        };

        try {
          await setDoc(
            doc(db, "drafts", deterministicDraftId),
            sanitizeForFirestore(draftToPersist)
          );
          if (isLivePermalink && item.publishedUrl) {
            recordPublishedUrlInCatalog({
              userId: job.userId,
              siteId: item.wpSiteId || job.targetSiteId || "",
              siteName: job.siteName || "WordPress",
              siteUrl: item.wpSiteUrl || item.publishedUrl,
              wpPostId: item.wpPostId || null,
              postType:
                item.destinationType === "docs"
                  ? "doc"
                  : item.destinationType === "pages"
                  ? "page"
                  : "post",
              title: item.title,
              url: item.publishedUrl,
              excerpt: item.metaDescription || item.excerpt || "",
              categories,
              tags: item.tags || [],
              grade: job.hierarchy?.grade || job.level,
              source: "notes_pipeline",
            }).catch(() => {});
          }
          if (existing) {
            workingDrafts = workingDrafts.map((d) =>
              d.id === deterministicDraftId ? draftToPersist : d
            );
          } else {
            workingDrafts = [...workingDrafts, draftToPersist];
          }
          newlyChangedDrafts.push(draftToPersist);
          if (!item.syncedDraftId) {
            toMark.push({ unitId: item.unitId, draftId: deterministicDraftId });
          }
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, `drafts/${deterministicDraftId}`);
        }
      }

      if (toMark.length > 0) {
        try {
          const res = await fetch(`/api/notes-jobs/${encodeURIComponent(job.id)}/mark-synced`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ userId, syncedItems: toMark, isSuperAdmin }),
          });
          if (res.ok) {
            const data = await res.json().catch(() => ({}));
            if (data.job) updatedJobs[jIdx] = data.job;
          }
        } catch {
          // retry on next poll
        }
      }
    }

    if (newlyChangedDrafts.length > 0) {
      if (onMergeDrafts) {
        onMergeDrafts(newlyChangedDrafts);
      } else {
        saveDraftsLocally(userId, workingDrafts);
        onDraftsUpdated?.(workingDrafts);
      }
    }

    return { jobs: updatedJobs, newlySyncedCount: newlyChangedDrafts.length };
  })().finally(() => {
    inFlightNotesSync = null;
  });

  return inFlightNotesSync;
}
