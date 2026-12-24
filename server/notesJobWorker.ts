import crypto from "crypto";
import fs from "fs";
import path from "path";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  ApiOptimizationSettings,
  FaqItem,
  KicdCurriculumReference,
  NotesCurriculumHierarchy,
  NotesExtractionSession,
  NotesGenerationJob,
  NotesGenerationSettings,
  NotesGenerationUnitResult,
  NotesMediaItem,
  NotesMediaPlacement,
  NotesOriginalityMode,
  NotesOutputPackaging,
  NotesPublishDestinationConfig,
  NotesSubSectionProgress,
  PublisherProfile,
  WPSite,
} from "../src/types";
import {
  markdownToWpHtml,
  normalizeContentScores,
} from "../src/lib/editorialConfig";
import {
  DEFAULT_PUBLISHERS,
  normalizePublisherProfile,
  resolvePublisherFooter,
  resolveWpAuthorId,
} from "../src/lib/publishers";
import {
  buildDefaultHierarchy,
  buildHierarchyTermChain,
  computeSequentialMenuOrder,
  computeTargetWordCountForUnit,
  dedupeLeadGradeSubjectTitle,
  formatDestinationUnitUrl,
  normalizeCanonicalStrand,
  normalizeDestinationConfig,
  resolveWpEndpointsForDestination,
  slugifyCurriculumText,
} from "../src/lib/curriculumHierarchy";
import {
  normalizeKenyanBritishSpellingInHtml,
  renumberWorkedExamplesBySubStrand,
  runAutomatedQaGate,
} from "../src/lib/qaSanitizer";
import { getPathwayProfile, type TextbookPathway } from "./docxArchiver";
import { isValidUserId } from "./securityPin";
import {
  DEFAULT_GEMINI_PROVIDER,
  mergeOptimizationSettings,
  selectModelAndThinking,
  selectTwoTierGeminiModel,
} from "../src/lib/aiOptimization";
import {
  getQuotaStatus,
  markServerCreditDepleted,
  markServerRateLimited,
  recordServerAiUsage,
} from "./aiUsageLedger";
import {
  GeminiKeyTier,
  generateContentWithWaterfall,
  resolveGeminiKeyConfig,
} from "./geminiWaterfall";
import {
  StoredLessonUnit,
  StoredNotesSession,
  loadStoredSession,
  resolveSafeMediaPath,
  slugifyText,
} from "./notesExtractor";
import { loadSavedBlueprint } from "./kicdBlueprintEngine";
import {
  ensureWpSeriesParentPage,
  resolveWpFlatTerms,
  resolveWpHierarchyChain,
} from "./wpPublishHelper";
import {
  isLivePublishedPermalink,
  normalizeCatalogHost,
  upsertPublishedCatalogEntries,
} from "./publishedCatalog";
import {
  buildPrimarySchemaNode,
  submitIndexNowAndPingSitemap,
} from "./seoOperations";
import {
  classifyHybridDiagramType,
  computeVisualBudgetPlan,
  generateDiagramForInlineAnchor,
  generateOriginalSvgDiagrams,
  generateSingleCustomDiagram,
  injectOriginalDiagramsIntoHtml,
  proposeDryRunDiagrams,
  verifyAndRepairFigurePlacement,
  type GeneratedOriginalDiagram,
} from "./originalDiagramEngine";
import {
  buildMasterDocFromUnit,
  editMasterDocSectionInPlace,
  InPlaceSectionAction,
  repairPreflightIssues,
  restoreMasterDocVersion,
  runLocalPreflightLinter,
} from "./masterDocEngine";
import { autoSelectDesignTheme, resolveExportTheme } from "../src/lib/designThemes";
import type {
  DryRunDiagramProposal,
  HybridDiagramType,
  SecondaryResourcesBundle,
} from "../src/types";

interface InternalNotesJobRecord extends NotesGenerationJob {
  personaInstructions?: string;
  publisherProfile?: PublisherProfile;
  optimization?: ApiOptimizationSettings;
  customGeminiApiKey?: string;
  cancelled?: boolean;
}

const DATA_ROOT = path.resolve(process.cwd(), "data");
const NOTES_JOBS_FILE = path.resolve(DATA_ROOT, "notes-jobs.json");
const activeNotesWorkers = new Set<string>();
export const MAX_CONCURRENT_BOOK_JOBS = 3;
export const UNIT_CONCURRENCY = 2;
const MAX_STORED_JOBS = 60;
const PROGRESS_PERSIST_DEBOUNCE_MS = 2500;

let jobsCache: InternalNotesJobRecord[] | null = null;
let storeMutationQueue: Promise<void> = Promise.resolve();
let persistTimer: NodeJS.Timeout | null = null;
let persistDirty = false;
let watchdogTimer: NodeJS.Timeout | null = null;

function ensureJobsFilePath(): string {
  if (!fs.existsSync(DATA_ROOT)) {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
  }
  const resolved = path.resolve(NOTES_JOBS_FILE);
  if (!resolved.startsWith(DATA_ROOT + path.sep)) {
    throw new Error("Invalid notes jobs storage path.");
  }
  return resolved;
}

function tryReadJobsJsonFile(filePath: string): InternalNotesJobRecord[] | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch (err: any) {
    console.error(`[NotesJobWorker] Failed to read ${path.basename(filePath)}:`, err?.message || err);
    return null;
  }
}

function loadJobsFromDiskSafe(): InternalNotesJobRecord[] {
  const file = ensureJobsFilePath();
  const bakFile = `${file}.bak`;

  const primary = tryReadJobsJsonFile(file);
  if (primary !== null) return primary;

  const backup = tryReadJobsJsonFile(bakFile);
  if (backup !== null) {
    console.warn("[NotesJobWorker] Recovered jobs store from backup file notes-jobs.json.bak.");
    try {
      if (fs.existsSync(file)) {
        fs.copyFileSync(file, `${file}.corrupt.${Date.now()}`);
      }
      fs.copyFileSync(bakFile, file);
    } catch {
      // non-fatal recovery copy error
    }
    return backup;
  }

  // Never silently clobber an unreadable file without quarantining it first
  if (fs.existsSync(file)) {
    try {
      const quarantine = `${file}.corrupt.${Date.now()}`;
      fs.renameSync(file, quarantine);
      console.error(`[NotesJobWorker] Quarantined unreadable notes-jobs.json to ${path.basename(quarantine)}.`);
    } catch {
      // ignore
    }
  }
  return [];
}

function trimJobsPreservingActive(jobs: InternalNotesJobRecord[]): InternalNotesJobRecord[] {
  if (jobs.length <= MAX_STORED_JOBS) return jobs;
  const active: InternalNotesJobRecord[] = [];
  const inactive: InternalNotesJobRecord[] = [];
  for (const job of jobs) {
    if (!job?.id) continue;
    if (!job.cancelled && (job.status === "pending" || job.status === "processing")) {
      active.push(job);
    } else {
      inactive.push(job);
    }
  }
  inactive.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  const keepInactiveCount = Math.max(0, MAX_STORED_JOBS - active.length);
  return [...active, ...inactive.slice(0, keepInactiveCount)].sort(
    (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
  );
}

function persistJobsCacheAtomic(): void {
  if (!jobsCache) return;
  const file = ensureJobsFilePath();
  const bakFile = `${file}.bak`;
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const trimmed = trimJobsPreservingActive(jobsCache);
  jobsCache = trimmed;
  const payload = JSON.stringify(trimmed);
  fs.writeFileSync(tmp, payload, "utf8");
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 2) {
      fs.copyFileSync(file, bakFile);
    }
  } catch {
    // non-fatal backup copy error
  }
  fs.renameSync(tmp, file);
  persistDirty = false;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

function schedulePersistJobsCache(): void {
  persistDirty = true;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (!persistDirty) return;
    try {
      persistJobsCacheAtomic();
    } catch (err: any) {
      console.error("[NotesJobWorker] Deferred jobs store write failed:", err?.message || err);
    }
  }, PROGRESS_PERSIST_DEBOUNCE_MS);
  persistTimer.unref?.();
}

function readNotesJobsStore(): InternalNotesJobRecord[] {
  if (jobsCache === null) {
    jobsCache = loadJobsFromDiskSafe();
  }
  return jobsCache;
}

function writeNotesJobsStore(jobs: InternalNotesJobRecord[], immediate = true): void {
  jobsCache = trimJobsPreservingActive(jobs);
  if (immediate) {
    persistJobsCacheAtomic();
  } else {
    schedulePersistJobsCache();
  }
}

function mutateNotesJobsStore<T>(
  fn: (jobs: InternalNotesJobRecord[]) => T,
  options?: { immediate?: boolean }
): Promise<T> {
  const immediate = options?.immediate !== false;
  const next = storeMutationQueue.then(() => {
    const jobs = readNotesJobsStore();
    const res = fn(jobs);
    writeNotesJobsStore(jobs, immediate);
    return res;
  });
  storeMutationQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function toPublicNotesJob(job: InternalNotesJobRecord): NotesGenerationJob {
  const { customGeminiApiKey: _k, personaInstructions: _p, optimization: _o, publisherProfile: _pp, ...rest } = job;
  return rest;
}

function countWords(html: string): number {
  const plain = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain ? plain.split(" ").length : 0;
}

function parseMinTargetWords(rangeStr: string): number {
  const m = String(rangeStr || "").replace(/,/g, "").match(/(\d+)/);
  return m ? Number(m[1]) : 0;
}

function detectConsolidationSections(html: string): {
  hasSummary: boolean;
  hasGlossary: boolean;
  hasMixedExam: boolean;
  hasChecklist: boolean;
  missingCount: number;
} {
  const s = String(html || "");
  const hasSummary = /<h2\b[^>]*>[^<]*(?:End-of-Strand\s+Summary|Strand\s+Summary|Chapter\s+Summary)/i.test(s);
  const hasGlossary = /<h2\b[^>]*>[^<]*(?:Glossary|Key\s+Terms)/i.test(s);
  const hasMixedExam = /<h2\b[^>]*>[^<]*(?:Mixed\s+(?:Exam|Practice)|Competency-Based\s+Assessment|End-of-Strand\s+Assessment)/i.test(s);
  const hasChecklist = /<h2\b[^>]*>[^<]*(?:Independent\s+Self-Assessment\s+Checklist|Revision\s+Checklist|Self-Assessment\s+Checklist)/i.test(s);
  return {
    hasSummary,
    hasGlossary,
    hasMixedExam,
    hasChecklist,
    missingCount: [!hasSummary, !hasGlossary, !hasMixedExam, !hasChecklist].filter(Boolean).length,
  };
}

function safeParseJson(rawText: string): any {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*[\r\n]*/i, "")
    .replace(/[\r\n]*```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const first = cleaned.indexOf("{");
    const last = cleaned.lastIndexOf("}");
    if (first !== -1 && last > first) {
      return JSON.parse(cleaned.slice(first, last + 1));
    }
    throw new Error("Invalid JSON output returned by AI model.");
  }
}

function escapeHtml(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDisplayUnitTitle(grade: string, subject: string, rawTitle: string): string {
  const cleanTitle = String(rawTitle || "").trim();
  const prefix = [grade, subject].map((s) => String(s || "").trim()).filter(Boolean).join(" ");
  if (!prefix) return cleanTitle;
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const dupRe = new RegExp(`^(?:${escaped}\\s*[:\\-–—]\\s*)+`, "i");
  const stripped = cleanTitle.replace(dupRe, "").trim();
  return stripped ? `${prefix}: ${stripped}` : cleanTitle;
}

function classifyGeminiApiError(err: any): {
  hardAbort: boolean;
  isRateLimit: boolean;
  isCreditDepleted: boolean;
  isTransient: boolean;
  shortMessage: string;
} {
  const raw = String(err?.message || err || "Unknown API error").trim();
  let parsedMessage = raw;
  const jsonStart = raw.indexOf("{");
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart));
      if (parsed?.error?.message) {
        parsedMessage = String(parsed.error.message).trim();
      }
    } catch {
      // keep raw message
    }
  }
  const lower = `${raw} ${parsedMessage}`.toLowerCase();

  const isSpendCap =
    lower.includes("spending cap") ||
    lower.includes("spend cap") ||
    lower.includes("project-spend-caps") ||
    lower.includes("monthly spending") ||
    lower.includes("billing") && lower.includes("exceeded");
  const isCreditDepleted =
    isSpendCap ||
    lower.includes("402") ||
    lower.includes("prepayment credits") ||
    lower.includes("insufficient credit");
  const isAuthOrConfig =
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("api key not valid") ||
    lower.includes("invalid api key") ||
    lower.includes("permission_denied") ||
    lower.includes("permission denied") ||
    lower.includes("forbidden") ||
    lower.includes("404") ||
    lower.includes("not_found") ||
    lower.includes("model not found") ||
    lower.includes("400") ||
    lower.includes("invalid_argument");

  const hardAbort = isCreditDepleted || isAuthOrConfig;
  const isRateLimit =
    !hardAbort &&
    (lower.includes("429") || lower.includes("resource_exhausted") || lower.includes("rate limit"));
  const isTransient =
    !hardAbort &&
    (isRateLimit ||
      lower.includes("503") ||
      lower.includes("unavailable") ||
      lower.includes("etimedout") ||
      lower.includes("fetch failed"));

  let shortMessage = parsedMessage;
  if (isSpendCap) {
    shortMessage =
      "Project monthly spending cap exceeded. Increase your spending cap or configure a custom API key in Settings, then resume.";
  } else if (isCreditDepleted) {
    shortMessage =
      "API credits exhausted. Top up billing or add a custom API key in Settings, then resume.";
  } else if (shortMessage.length > 220) {
    shortMessage = `${shortMessage.slice(0, 217)}...`;
  }

  return { hardAbort, isRateLimit, isCreditDepleted, isTransient, shortMessage };
}

function formatUnitUrl(params: {
  destination?: NotesPublishDestinationConfig;
  basePrefix: string;
  slug: string;
  seriesParentSlugFallback?: string;
}): string {
  return formatDestinationUnitUrl({
    destination: params.destination,
    urlBasePrefix: params.basePrefix,
    slug: params.slug,
    seriesParentSlugFallback: params.seriesParentSlugFallback,
  });
}

/**
 * Deterministically extracts numbered subheadings, worked examples, and key textbook
 * section markers from raw unit source notes so the model cannot omit outline items.
 */
export function extractSourceOutlineChecklist(rawText: string): string[] {
  const text = String(rawText || "").replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  const seen = new Set<string>();
  const items: string[] = [];

  const pushUnique = (raw: string) => {
    const cleaned = raw.replace(/\s+/g, " ").trim().replace(/[.:;,]+$/, "");
    if (!cleaned || cleaned.length < 4 || cleaned.length > 100) return;
    const key = cleaned.toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    items.push(cleaned);
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.length > 120) continue;

    // Numbered subheadings such as "1.1.1 Meaning of the Mole" or "1.1.12 Molar Volume"
    // Skip decimal quantities with units like "24.0 dm³ mol⁻¹" or "6.02 g cm⁻³"
    const numMatch = line.match(/^(\d+\.\d+(?:\.\d+)*)\s+([A-Z][^\n]{2,90})$/);
    if (
      numMatch &&
      !/^(?:mm|cm|dm|km|mg|kg|mL|kPa|MPa|atm|mol|Pa|Hz|eV|cal|kcal)\b/i.test(numMatch[2]) &&
      !/mol[⁻-]|dm[³3]|cm[³3]|g\/|m\/s/i.test(numMatch[2])
    ) {
      pushUnique(`${numMatch[1]} ${numMatch[2]}`);
      continue;
    }

    // Worked Examples (e.g., "Worked Example 1: Number of particles in 0.50 mol")
    const exMatch = line.match(/^(Worked\s+Example\s+\d+(?:\s*[:\-–—]\s*[^\n]{0,75})?)/i);
    if (exMatch) {
      pushUnique(exMatch[1]);
      continue;
    }

    // Key textbook support sections
    if (
      /^(?:common\s+(?:errors|mistakes)|safety\s+notes?|key\s+points?|practical\s+activit(?:y|ies)|summary|chapter\s+summary|self[\s-]check|review\s+questions|exam\s+tips?|glossary)\b/i.test(
        line
      )
    ) {
      pushUnique(line.slice(0, 80));
    }
  }

  return items.slice(0, 60);
}

/**
 * Removes duplicated numbering prefixes such as "1. 1.1 THE MOLE" -> "1.1 THE MOLE"
 * or "1.1. 1.1.2 Avogadro" -> "1.1.2 Avogadro".
 */
export function stripDuplicateNumberingPrefix(text: string): string {
  return String(text || "")
    .replace(/^\s*\d+(?:\.\d+)*\.?\s+(?=\d+\.\d+)/, "")
    .replace(/^\s*(\d+\.\d+(?:\.\d+)*)\.?\s+\1\.?\s+/, "$1 ")
    .replace(/^\s*(Grade\s+\d+\s+[A-Za-z &]+:\s*)\d+(?:\.\d+)*\.?\s+(?=\d+\.\d+)/i, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export interface NumberedSourceSection {
  code: string;
  title: string;
  body: string;
  isParentOverview?: boolean;
}

function inferDynamicStrandNumber(rawText: string, unitCode = ""): string {
  const counts = new Map<string, number>();
  for (const m of String(rawText || "").slice(0, 24000).matchAll(/(?:^|\n)\s*(?:#{1,4}\s*)?(\d+)\.(\d+)(?:\.\d+)?\s+[A-Z]/g)) {
    const major = m[1];
    if (major === "0" || Number(major) > 20) continue;
    counts.set(major, (counts.get(major) || 0) + 1);
  }
  let dominant = "";
  let maxCnt = 0;
  for (const [k, v] of counts.entries()) {
    if (v > maxCnt) {
      maxCnt = v;
      dominant = k;
    }
  }
  if (dominant && maxCnt >= 2) return dominant;
  const cleanedUnitMajor = String(unitCode || "").trim().split(".")[0];
  if (cleanedUnitMajor && cleanedUnitMajor !== "0") {
    if (/^[1-9]0$/.test(cleanedUnitMajor) && counts.has(cleanedUnitMajor[0])) {
      return cleanedUnitMajor[0];
    }
    return cleanedUnitMajor;
  }
  const explicit = String(rawText || "").slice(0, 4000).match(/\bSTRAND\s+(\d+)(?:\.\d+)?\b/i);
  if (explicit?.[1]) {
    const rawM = explicit[1];
    if (/^[1-9]0$/.test(rawM) && !counts.has(rawM)) return rawM[0];
    return rawM;
  }
  return dominant || "1";
}

function compareSectionCodes(aCode: string, bCode: string): number {
  const parseTuple = (c: string) =>
    String(c || "")
      .split(".")
      .map((part) => (/^\d+$/.test(part) ? Number(part) : 9999));
  const aParts = parseTuple(aCode);
  const bParts = parseTuple(bCode);
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i++) {
    const av = aParts[i] ?? -1;
    const bv = bParts[i] ?? -1;
    if (av !== bv) return av - bv;
  }
  return 0;
}

/**
 * Deterministically splits a large curriculum unit (e.g., 1.1 THE MOLE with 1.1.1–1.1.20 or 2.1–2.3.6)
 * into ordered numbered sections, skipping TOC overview stubs and flagging parent overviews
 * that have child leaf sections so the generator never repeats full mini-chapters.
 */
export function extractNumberedSections(
  rawText: string,
  unitCode = "",
  unitTitle = ""
): NumberedSourceSection[] {
  const normalized = String(rawText || "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const strandNumber = inferDynamicStrandNumber(normalized, unitCode);
  const rawSections: (NumberedSourceSection & { sortKey: string; orderIdx: number })[] = [];
  let introBuffer: string[] = [];
  let current: { code: string; sortKey: string; title: string; lines: string[]; orderIdx: number } | null = null;
  const seenCodes = new Set<string>();
  const seenStrandRevision = new Set<string>();

  const headingMatchAt = (trimmedLine: string): { code: string; title: string; isExplicitStrandOrSub: boolean } | null => {
    if (!trimmedLine || trimmedLine.length > 135) return null;

    // 1. Explicit STRAND X.0 or STRAND X header (including Whole-Strand Revision blocks)
    const strandMatch = trimmedLine.match(/^(?:#{1,4}\s*)?STRAND\s+(\d+(?:\.0)?)(?!\.\d)\s*[:.\-–—]?\s*(.*)$/i);
    if (strandMatch && /^STRAND\b/i.test(trimmedLine.replace(/^#+\s*/, ""))) {
      const major = strandMatch[1].split(".")[0];
      let stTitle = (strandMatch[2] || "").trim().replace(/[.:;,]+$/, "");
      if (/whole-?strand\s+revision|revision\s+and\s+examination/i.test(stTitle)) {
        const revCode = `${major}.99`;
        if (!seenStrandRevision.has(revCode)) {
          seenStrandRevision.add(revCode);
          return { code: revCode, title: stTitle || `Strand ${major}.0 Revision`, isExplicitStrandOrSub: true };
        }
        return null;
      }
      return {
        code: strandMatch[1].includes(".") ? strandMatch[1] : `${major}.0`,
        title: stTitle || `Strand ${major}.0`,
        isExplicitStrandOrSub: true,
      };
    }

    // 2. Explicit SUB-STRAND X.Y or SUB-STRAND X.Y.Z header (e.g., "SUB-STRAND 2.1: THE LEDGER")
    const subStrandMatch = trimmedLine.match(
      /^(?:#{1,4}\s*)?SUB-?STRAND\s+(\d+\.\d+(?:\.\d+)*)(?!\.\d)\s*[:.\-–—]?\s*(.+)$/i
    );
    if (subStrandMatch) {
      return {
        code: subStrandMatch[1],
        title: subStrandMatch[2].replace(/[.:;,]+$/, ""),
        isExplicitStrandOrSub: true,
      };
    }

    // 3. Standard dotted numeric headings (e.g., "1.1.1 Meaning of a company", "3.0.1 Building...", "2.1 The Ledger")
    const numMatch =
      trimmedLine.match(/^(?:#{1,4}\s*)?(\d+\.\d+\.\d+(?:\.\d+)*)\s+([A-Z][^\n]{2,100})$/) ||
      trimmedLine.match(/^(?:#{1,4}\s*)?(\d+\.\d+)\s+([A-Z][^\n]{2,100})$/);
    if (numMatch) {
      return {
        code: numMatch[1],
        title: numMatch[2],
        isExplicitStrandOrSub: false,
      };
    }
    return null;
  };

  const isTocRow = (lineIdx: number, isExplicitHeader: boolean): boolean => {
    // Check if the next 1-5 non-empty lines start immediately with another numbered/sub-strand heading (no prose body)
    let nonEmptySeen = 0;
    let charCount = 0;
    for (let j = lineIdx + 1; j < Math.min(lines.length, lineIdx + 8); j++) {
      const next = lines[j].trim();
      if (!next) continue;
      nonEmptySeen++;
      const nextLooksHeading =
        /^(\d+\.\d+(?:\.\d+)*)\s+[A-Z]/.test(next) ||
        (isExplicitHeader && /^(?:STRAND|SUB-?STRAND)\s+\d+(?:\.\d+)?/i.test(next));
      if (nextLooksHeading && nonEmptySeen <= 3 && charCount < 140) {
        return true;
      }
      if (next.length > 60 && /[.!?]$/.test(next) && !/\.\.\.\s*\d+$/.test(next)) {
        return false;
      }
      charCount += next.length;
      if (nonEmptySeen >= 4 || charCount >= 220) return false;
    }
    return false;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    const matched = headingMatchAt(trimmed);

    const isMeasurementLine =
      matched &&
      (/^(?:mm|cm|dm|km|mg|kg|mL|kPa|MPa|atm|mol|Pa|Hz|eV|cal|kcal)\b/i.test(matched.title) ||
        /mol[⁻-]|dm[³3]|cm[³3]|g\/|m\/s/i.test(matched.title));

    // Avoid splitting on the unit's own top-level code repeated as a title
    const isSameTopCode =
      matched &&
      unitCode &&
      matched.code === unitCode &&
      matched.title.toLowerCase().replace(/[^a-z0-9]/g, "") ===
        unitTitle.toLowerCase().replace(/[^a-z0-9]/g, "");

    const isTrailingAssessment =
      current !== null &&
      /^(?:self[\s-]check\s+questions|review\s+questions|competency[\s-]based\s+assessment|chapter\s+summary|end[\s-]of[\s-]strand\s+summary|revision\s+checklist|glossary)\b/i.test(
        trimmed
      ) &&
      trimmed.length <= 75;

    if (matched && !isMeasurementLine && !isSameTopCode && !isTocRow(i, matched.isExplicitStrandOrSub)) {
      const code = matched.code;
      const title = stripDuplicateNumberingPrefix(matched.title.replace(/[.:;,]+$/, ""));
      if (!seenCodes.has(code)) {
        if (current) {
          rawSections.push({
            code: current.code,
            sortKey: current.sortKey,
            orderIdx: current.orderIdx,
            title: current.title,
            body: current.lines.join("\n").trim(),
          });
        }
        seenCodes.add(code);
        current = {
          code,
          sortKey: code,
          orderIdx: rawSections.length + 1,
          title,
          lines: [trimmed],
        };
        if (rawSections.length === 0 && introBuffer.length > 0) {
          const introText = introBuffer.join("\n").trim();
          const introWords = introText.split(/\s+/).filter(Boolean).length;
          if (introWords >= 90) {
            rawSections.push({
              code: `${strandNumber}.0.0`,
              sortKey: `${strandNumber}.0.0`,
              orderIdx: 0,
              title: "Introduction & Prior Knowledge",
              body: introText,
            });
          } else {
            current.lines.unshift(introText, "");
          }
          introBuffer = [];
        }
        continue;
      }
    }

    if (isTrailingAssessment && current) {
      const dedupeKey = `trail_${current.code}_${trimmed.toLowerCase().slice(0, 24)}`;
      if (!seenCodes.has(dedupeKey)) {
        seenCodes.add(dedupeKey);
        const parentSubCode = current.code.split(".").slice(0, 2).join(".") || strandNumber;
        rawSections.push({
          code: current.code,
          sortKey: current.sortKey,
          orderIdx: current.orderIdx,
          title: current.title,
          body: current.lines.join("\n").trim(),
        });
        current = {
          code: "",
          sortKey: `${parentSubCode}.9999`,
          orderIdx: rawSections.length + 1,
          title: trimmed.replace(/[.:;,]+$/, ""),
          lines: [trimmed],
        };
        continue;
      }
    }

    if (current) {
      current.lines.push(rawLine);
    } else {
      introBuffer.push(rawLine);
    }
  }

  if (current) {
    rawSections.push({
      code: current.code,
      sortKey: current.sortKey,
      orderIdx: current.orderIdx,
      title: current.title,
      body: current.lines.join("\n").trim(),
    });
  }

  const nonEmpty = rawSections.filter((s) => s.body.trim().length > 20);
  // Preserve authentic document order (a.orderIdx - b.orderIdx) so end-of-strand appendices
  // like 3.0.1-3.0.9 NEVER jump ahead of 3.1.1!
  nonEmpty.sort((a, b) => a.orderIdx - b.orderIdx);

  // Split any oversized leaf/sub-strand section (> 24,000 chars) lacking finer subheadings so zero content truncates
  const expanded: (NumberedSourceSection & { sortKey: string; orderIdx: number })[] = [];
  const allInitialCodes = nonEmpty.map((s) => s.code).filter(Boolean);
  for (const s of nonEmpty) {
    const isIntro = s.code === `${strandNumber}.0.0`;
    const hasChildren =
      Boolean(s.code) &&
      !isIntro &&
      allInitialCodes.some((other) => other !== s.code && other.startsWith(`${s.code}.`));
    if (!hasChildren && s.body.length > 24000) {
      const paras = s.body.split(/\n\n+/);
      let chunkBuf: string[] = [];
      let chunkLen = 0;
      let part = 1;
      for (const p of paras) {
        if (chunkLen + p.length > 20000 && chunkBuf.length > 0) {
          expanded.push({
            code: s.code,
            sortKey: s.sortKey,
            orderIdx: s.orderIdx,
            title: part === 1 ? s.title : `${s.title} (Part ${part})`,
            body: chunkBuf.join("\n\n").trim(),
          });
          part++;
          chunkBuf = [p];
          chunkLen = p.length;
        } else {
          chunkBuf.push(p);
          chunkLen += p.length + 2;
        }
      }
      if (chunkBuf.length > 0) {
        expanded.push({
          code: s.code,
          sortKey: s.sortKey,
          orderIdx: s.orderIdx,
          title: part === 1 ? s.title : `${s.title} (Part ${part})`,
          body: chunkBuf.join("\n\n").trim(),
        });
      }
    } else {
      expanded.push({
        ...s,
        ...(hasChildren ? { isParentOverview: true } : {}),
      });
    }
  }

  // If total section count exceeds 95, compact adjacent tiny leaf sections within the SAME sub-strand
  // instead of truncating tail strands with .slice(0, 120)!
  const MAX_SAFE_SECTIONS = 95;
  while (expanded.length > MAX_SAFE_SECTIONS) {
    let mergeAt = -1;
    let smallestCombined = Infinity;
    for (let k = 0; k < expanded.length - 1; k++) {
      const a = expanded[k];
      const b = expanded[k + 1];
      if (a.isParentOverview || b.isParentOverview) continue;
      const subA = (a.code || "").split(".").slice(0, 2).join(".");
      const subB = (b.code || "").split(".").slice(0, 2).join(".");
      if (subA && subA === subB) {
        const len = a.body.length + b.body.length;
        if (len < smallestCombined && len <= 22000) {
          smallestCombined = len;
          mergeAt = k;
        }
      }
    }
    if (mergeAt === -1) break;
    const first = expanded[mergeAt];
    const second = expanded[mergeAt + 1];
    expanded.splice(mergeAt, 2, {
      ...first,
      title: `${first.title} & ${second.title}`.slice(0, 110),
      body: `${first.body}\n\n${second.body}`,
    });
  }

  return expanded.map(({ sortKey: _sk, orderIdx: _oi, ...rest }) => rest);
}

/**
 * Strips any FAQ entries that duplicate questions already inside body Assessment / Self-Check sections.
 */
function filterDuplicateFaqs(faqs: FaqItem[], contentHtml: string): FaqItem[] {
  const plainBody = String(contentHtml || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
  const questionBlocks = plainBody.split(/(?<=\?)\s+/);
  const existingStems = new Set<string>();
  const existingTokenSets: Set<string>[] = [];

  for (const seg of questionBlocks) {
    if (!seg.includes("?")) continue;
    const stem = seg.slice(-180).replace(/[^a-z0-9]/g, "");
    if (stem.length >= 12) existingStems.add(stem);
    const toks = new Set(
      seg
        .slice(-180)
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 4)
    );
    if (toks.size >= 3) existingTokenSets.push(toks);
  }

  return faqs.filter((faq) => {
    const q = String(faq?.question || "").trim();
    const a = String(faq?.answer || "").trim();
    if (!q || !a) return false;
    const qNorm = q.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!qNorm) return false;
    for (const s of existingStems) {
      if (s.includes(qNorm) || qNorm.includes(s)) return false;
    }
    const qToks = new Set(
      q
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 4)
    );
    if (qToks.size >= 3) {
      for (const eToks of existingTokenSets) {
        let overlap = 0;
        for (const t of qToks) {
          if (eToks.has(t)) overlap++;
        }
        if (overlap / qToks.size >= 0.68) return false;
      }
    }
    return true;
  });
}

function extractPartialJsonStringField(rawText: string, fieldName: string): string {
  const keyMatch = new RegExp(`"${fieldName}"\\s*:\\s*"`, "i").exec(rawText);
  if (!keyMatch) return "";
  let i = keyMatch.index + keyMatch[0].length;
  let out = "";
  while (i < rawText.length) {
    const ch = rawText[i];
    if (ch === "\\") {
      const next = rawText[i + 1];
      if (next === undefined) break;
      if (next === "n") {
        out += "\n";
        i += 2;
      } else if (next === "r") {
        out += "\r";
        i += 2;
      } else if (next === "t") {
        out += "\t";
        i += 2;
      } else if (next === '"' || next === "\\" || next === "/") {
        out += next;
        i += 2;
      } else if (next === "u" && /^[0-9a-fA-F]{4}/.test(rawText.slice(i + 2, i + 6))) {
        out += String.fromCharCode(parseInt(rawText.slice(i + 2, i + 6), 16));
        i += 6;
      } else {
        out += next;
        i += 2;
      }
      continue;
    }
    if (ch === '"') break;
    out += ch;
    i++;
  }
  return out;
}

function isHtmlTruncated(html: string, finishReason?: string): boolean {
  if (String(finishReason || "").toUpperCase() === "MAX_TOKENS") return true;
  const trimmed = String(html || "").trim();
  if (!trimmed) return false;
  // Unclosed block tags suggest mid-stream cut-off
  const openTables = (trimmed.match(/<table\b/gi) || []).length;
  const closeTables = (trimmed.match(/<\/table>/gi) || []).length;
  if (openTables > closeTables) return true;
  const openLists = (trimmed.match(/<(?:ul|ol)\b/gi) || []).length;
  const closeLists = (trimmed.match(/<\/(?:ul|ol)>/gi) || []).length;
  if (openLists > closeLists) return true;

  // Check trailing visible plain text inside last block for terminal punctuation
  const plain = trimmed
    .replace(/\[\[[A-Z0-9_.\-: ]+\]\]/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length < 30) return false;
  const lastChar = plain.slice(-1);
  if (/[.!?)"'\]»:;]/.test(lastChar)) return false;
  // Allow short formula/unit endings like ² or ³ or % or numbers in tables
  if (/[%²³°0-9]$/.test(plain) && /<\/(?:td|th|tr|table|li|h[234])>\s*$/i.test(trimmed)) return false;
  // Headings ending cleanly without punctuation are okay only if nothing else suggests truncation
  if (/<\/h[234]>\s*$/i.test(trimmed) && plain.length < 140) return false;
  return true;
}

function mergeHtmlContinuation(existingHtml: string, continuationHtml: string): string {
  const base = String(existingHtml || "").trim();
  let cont = sanitizeGeneratedHtml(continuationHtml);
  if (!cont) return base;
  // Drop partially cut trailing fragment at the very end of `base` if it's an unclosed tag or cut word
  let cleanBase = base.replace(/<[^>]*$/, "").trim();
  const lastParaOpen = cleanBase.lastIndexOf("<p>");
  const lastParaClose = cleanBase.lastIndexOf("</p>");
  if (lastParaOpen > lastParaClose) {
    const partialTail = cleanBase.slice(lastParaOpen).replace(/<[^>]+>/g, "").trim();
    const contPlainStart = cont.replace(/<[^>]+>/g, "").trim().slice(0, 40).toLowerCase();
    // If continuation restarts the same sentence/paragraph, trim the incomplete `<p>` tail
    if (partialTail && contPlainStart && partialTail.toLowerCase().includes(contPlainStart.slice(0, 18))) {
      cleanBase = cleanBase.slice(0, lastParaOpen).trim();
    } else if (!/[.!?)"'\]>]$/.test(partialTail) && /^[A-Z<]/.test(cont)) {
      // Continuation starts a fresh block/sentence; close open paragraph cleanly
      cleanBase = `${cleanBase}</p>`;
    } else {
      // Append inside open paragraph
      return `${cleanBase} ${cont.replace(/^<p>/i, "")}`;
    }
  }
  return `${cleanBase}\n${cont}`.trim();
}

function stripStrayNextSubStrandTransitions(html: string): string {
  return String(html || "")
    .replace(/<p\b[^>]*>\s*(?:<strong>)?\s*Next\s*:\s*Sub-?strand\b[\s\S]*?<\/p>/gi, "")
    .replace(/^\s*Next\s*:\s*Sub-?strand\b[^\n<]*/gim, "")
    .trim();
}

function stripUnreplacedFigureAnchors(html: string): string {
  const fallbackConverted = String(html || "")
    .replace(
      /<p\b[^>]*>\s*\[VISUAL_(?:TEMPLATE|IMG):\s*([^\]|]+)(?:\|([^\]]*))?\]\s*<\/p>/gi,
      (_m, topic: string, caption: string) =>
        `<div class="diagram-fallback-box"><p><strong>Figure — Diagram:</strong> ${escapeHtml(
          (caption || topic || "Concept Diagram").trim()
        )}</p></div>`
    )
    .replace(
      /\[VISUAL_(?:TEMPLATE|IMG):\s*([^\]|]+)(?:\|([^\]]*))?\]/gi,
      (_m, topic: string, caption: string) =>
        `<div class="diagram-fallback-box"><p><strong>Figure — Diagram:</strong> ${escapeHtml(
          (caption || topic || "Concept Diagram").trim()
        )}</p></div>`
    );
  return verifyAndRepairFigurePlacement(fallbackConverted).html;
}

export interface LevelBandProfile {
  band: "pre_primary" | "lower_primary" | "upper_primary" | "junior_school" | "senior_school";
  label: string;
  leafMaxOutputTokens: number;
  targetSubStrandWords: string;
  minLessonWords: number;
  maxLessonWords: number;
  targetConsolidationWords: string;
  styleDirective: string;
  visualDirective: string;
  practiceDirective: string;
}

export function getLevelBandProfile(grade: string): LevelBandProfile {
  const g = String(grade || "").toLowerCase();
  if (/pp\s*[0-2]|pre-?primary/.test(g)) {
    return {
      band: "pre_primary",
      label: "Pre-Primary (PP1–PP2)",
      leafMaxOutputTokens: 4096,
      targetSubStrandWords: "400–700",
      minLessonWords: 80,
      maxLessonWords: 120,
      targetConsolidationWords: "200–350",
      styleDirective: "Very short 3–5 word sentences, warm teacher-guided prompts, concrete everyday Kenyan objects, zero abstract definitions.",
      visualDirective: "1 simple picture/icon anchor per idea.",
      practiceDirective: "2–3 guided oral/pointing checks with simple answers.",
    };
  }
  if (/grade\s*[1-3]\b|lower\s*primary/.test(g)) {
    return {
      band: "lower_primary",
      label: "Lower Primary (Grades 1–3)",
      leafMaxOutputTokens: 6144,
      targetSubStrandWords: "900–1,500",
      minLessonWords: 150,
      maxLessonWords: 250,
      targetConsolidationWords: "400–600",
      styleDirective: "Short sentences, story-like Kenyan home/school examples, friendly vocabulary, guided oral/matching activities.",
      visualDirective: "1–2 simple labeled visuals with short captions.",
      practiceDirective: "3–4 guided oral/matching Quick Self-Check items followed immediately by a separated Self-Check Answer Key.",
    };
  }
  if (/grade\s*[4-6]\b|upper\s*primary/.test(g)) {
    return {
      band: "upper_primary",
      label: "Upper Primary (Grades 4–6)",
      leafMaxOutputTokens: 8192,
      targetSubStrandWords: "1,800–2,800",
      minLessonWords: 250,
      maxLessonWords: 400,
      targetConsolidationWords: "700–1,000",
      styleDirective: "Clear short paragraphs, concrete Kenyan scenarios, structured comparison tables, 1–2 step worked examples where quantitative.",
      visualDirective: "2-panel visuals with concise labels.",
      practiceDirective: "4–6 Quick Self-Check questions followed immediately by a separated Self-Check Answer Key.",
    };
  }
  if (/grade\s*[7-9]\b|junior/.test(g)) {
    return {
      band: "junior_school",
      label: "Junior School (Grades 7–9)",
      leafMaxOutputTokens: 10240,
      targetSubStrandWords: "2,500–3,800",
      minLessonWords: 350,
      maxLessonWords: 550,
      targetConsolidationWords: "1,000–1,500",
      styleDirective: "Numbered X.Y.Z notes, Key Inquiry Questions, worked examples, structured inquiry activities, and authentic Kenyan contexts.",
      visualDirective: "2–3 panel labeled diagrams where spatial understanding helps.",
      practiceDirective: "KPSEA-style Quick Self-Check practice followed immediately by a separated Self-Check Answer Key with step-by-step working for calculations.",
    };
  }
  return {
    band: "senior_school",
    label: "Senior School (Grades 10–12)",
    leafMaxOutputTokens: 12288,
    targetSubStrandWords: "3,000–4,500",
    minLessonWords: 450,
    maxLessonWords: 700,
    targetConsolidationWords: "1,500–2,200",
    styleDirective: "Full textbook depth, rigorous derivations/analyses, structured comparison tables, and natural Kenyan/regional context examples.",
    visualDirective: "Multi-panel labeled diagrams (max 4 panels) with exact arrow directions and unique legend entries.",
    practiceDirective: "KNEC-style Quick Self-Check practice followed immediately by a separated Self-Check Answer Key / Marking Scheme with step-by-step working for calculations.",
  };
}

function getPathwayCalloutGuidance(pathway: TextbookPathway): string {
  switch (pathway) {
    case "STEM":
      return "Use pathway callouts such as <strong>Lab Safety</strong>, <strong>Common Misconception</strong>, and <strong>Units Check</strong>.";
    case "BUSINESS":
      return "Use pathway callouts such as <strong>Accounting Rule</strong>, <strong>Kenyan Tax/Regulatory Context</strong>, and <strong>Common Error</strong>.";
    case "LANGUAGES":
      return "Use pathway callouts such as <strong>Usage Pitfall</strong> and <strong>Register/Tone Tip</strong>.";
    case "SOCIAL_SCIENCES":
      return "Use pathway callouts such as <strong>Primary Source Focus</strong> and <strong>Chronology Check</strong>.";
    case "ARTS_SPORTS":
      return "Use pathway callouts such as <strong>Warm-Up / Safety</strong> and <strong>Form Correction</strong>.";
  }
}

function getPathwayConsolidationBankLabel(pathway: TextbookPathway): string {
  switch (pathway) {
    case "STEM":
      return "Formula & Equation Bank (SI units, definitions, conditions of validity)";
    case "BUSINESS":
      return "Ratios, Formats & Accounting Schedules Reference (Dr/Cr rules, Cash Book/Trial Balance formats, key ratios)";
    case "LANGUAGES":
      return "Grammar & Composition Quick-Reference (structures, tenses, cohesive devices, register tips)";
    case "SOCIAL_SCIENCES":
      return "Timeline & Map / Source Summary (chronological milestones, spatial features, key stakeholders)";
    case "ARTS_SPORTS":
      return "Technique, Rules & Safety Checklist (form cues, court/stage layouts, warm-up/cool-down standards)";
  }
}

interface DiagramSpec {
  title: string;
  type: HybridDiagramType;
  panels: string[];
  exactLabels: string[];
  legend: string[];
  aspectRatio: "16:9" | "4:3" | "3:2";
}

function buildDiagramSpecForAnchor(params: {
  anchorId: string;
  title: string;
  heading: string;
  sectionHtml: string;
  subject: string;
}): DiagramSpec {
  const plain = `${params.title} ${params.heading} ${params.sectionHtml.replace(/<[^>]+>/g, " ").slice(0, 900)}`;
  const type = classifyHybridDiagramType(plain);
  const parts = String(params.title || params.heading || "Concept Diagram")
    .split(/[;:•|/]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);
  const panels = (parts.length > 0 ? parts : [params.title || params.heading]).slice(0, 4);
  const exactLabels = Array.from(
    new Set(
      [
        params.title.trim(),
        ...panels,
        ...(plain.match(/\b(?:upward|downward|left|right|clockwise|anticlockwise)\s+(?:arrow|force|motion|flow|air resistance|weight|gravity|friction|current|field)\b/gi) || []).slice(0, 4),
      ].filter(Boolean)
    )
  ).slice(0, 8);
  const legend = Array.from(
    new Set(
      panels.map((p) => p.slice(0, 48).trim()).filter(Boolean)
    )
  ).slice(0, 4);
  return {
    title: params.title.slice(0, 120),
    type,
    panels,
    exactLabels,
    legend,
    aspectRatio: panels.length >= 3 ? "16:9" : "4:3",
  };
}

/**
 * Deterministic cross-subject diagram guard: detects when a cached, prewarmed,
 * or fallback diagram's title/caption clearly belongs to an unrelated subject
 * (e.g., Chemistry "Laboratory Preparation of Oxygen" / "hydrogen peroxide" in Physics).
 */
function findCrossSubjectDiagramMismatch(
  labelText: string,
  subject: string
): { domain: string; matchedTerm: string } | null {
  const hay = String(labelText || "").toLowerCase();
  const sub = String(subject || "").toLowerCase();
  if (!hay.trim() || !sub.trim()) return null;

  const isGeneralScience = /general\s*science|integrated\s*science|combined\s*science/.test(sub);
  const rules: Array<{ domain: string; allowRx: RegExp; forbiddenTerms: RegExp[] }> = [
    {
      domain: "Chemistry",
      allowRx: /chem|general\s*science|integrated\s*science|combined\s*science/,
      forbiddenTerms: [
        /\blaboratory preparation of oxygen\b/i,
        /\bpreparation of oxygen\b/i,
        /\bhydrogen peroxide\b/i,
        /\bmanganese\s*(?:\(iv\)\s*oxide|dioxide)\b/i,
        /\bfractional distillation of liquid air\b/i,
        /\bhaber process\b/i,
        /\bcontact process\b/i,
        /\bsolvay process\b/i,
        /\bostwald process\b/i,
        /\bblast furnace\b/i,
        /\btitration\b/i,
        /\bburette\b/i,
        /\bconical flask\b/i,
        /\bphenolphthalein\b/i,
        /\bmethyl orange\b/i,
        /\belectrolysis of brine\b/i,
        /\ble chatelier\b/i,
        /\besterification\b/i,
        /\bsaponification\b/i,
        /\bsoapless detergent\b/i,
      ],
    },
    {
      domain: "Biology",
      allowRx: /bio|agri|home\s*science|general\s*science|integrated\s*science|combined\s*science/,
      forbiddenTerms: [
        /\bmitosis\b/i,
        /\bmeiosis\b/i,
        /\bnephron\b/i,
        /\balveol(?:us|i)\b/i,
        /\bxylem\b/i,
        /\bphloem\b/i,
        /\bphotosynthesis\b/i,
        /\bchloroplast\b/i,
        /\bmenstrual cycle\b/i,
        /\bgametogenesis\b/i,
        /\breflex arc\b/i,
        /\bdna replication\b/i,
      ],
    },
    {
      domain: "Physics",
      allowRx: /phys|electr|power\s*mech|aviation|general\s*science|integrated\s*science|combined\s*science/,
      forbiddenTerms: [
        /\bcathode ray oscilloscope\b/i,
        /\bwheatstone bridge\b/i,
        /\blenz'?s law\b/i,
        /\bfaraday'?s law\b/i,
        /\bfleming'?s (?:left|right)-hand\b/i,
        /\bprojectile motion\b/i,
        /\bfree-body diagram\b/i,
        /\bp-n junction\b/i,
        /\blogic gate\b/i,
        /\bphotoelectric effect\b/i,
        /\bhooke'?s law\b/i,
        /\bkirchhoff\b/i,
      ],
    },
    {
      domain: "Business / Accounting",
      allowRx: /bus|account|comm|econ|finan|entrep/,
      forbiddenTerms: [
        /\btrial balance\b/i,
        /\bbalance sheet\b/i,
        /\bcash book\b/i,
        /\bpetty cash\b/i,
        /\bdouble entry\b/i,
        /\btrading,? profit and loss\b/i,
        /\bcontrol account\b/i,
        /\bbank reconciliation\b/i,
        /\bsales journal\b/i,
        /\bpurchases journal\b/i,
      ],
    },
  ];

  for (const rule of rules) {
    if (rule.allowRx.test(sub)) continue;
    if (isGeneralScience && /Chemistry|Biology|Physics/.test(rule.domain)) continue;
    for (const rx of rule.forbiddenTerms) {
      const m = hay.match(rx);
      if (m) {
        return { domain: rule.domain, matchedTerm: m[0] };
      }
    }
  }
  return null;
}

/**
 * Lightweight Gemini Flash Vision QA gate for generated diagrams:
 * checks arrow direction logic, label legibility/spelling, duplicate legend entries,
 * and cross-subject topic relevance.
 * Returns pass/fail plus actionable fixes[] for at most 1 retry.
 */
async function validateGeneratedDiagramWithVision(params: {
  diagram: GeneratedOriginalDiagram;
  spec: DiagramSpec;
  subject: string;
  sessionId: string;
  apiKey?: string;
}): Promise<{ passed: boolean; fixes: string[] }> {
  const combinedLabelText = [
    params.diagram.placement.title,
    params.diagram.placement.caption,
    params.diagram.placement.altText,
    params.spec.title,
  ]
    .filter(Boolean)
    .join(" ");
  const subjectMismatch = findCrossSubjectDiagramMismatch(combinedLabelText, params.subject);
  if (subjectMismatch) {
    return {
      passed: false,
      fixes: [
        `Cross-subject mismatch: "${subjectMismatch.matchedTerm}" belongs to ${subjectMismatch.domain}, not ${params.subject}. Regenerate strictly for "${params.spec.title}" in ${params.subject}.`,
      ],
    };
  }

  const effectiveKey = (params.apiKey || process.env.GEMINI_API_KEY || process.env.API_KEY || "").trim();
  if (!effectiveKey) return { passed: true, fixes: [] };

  try {
    const mediaUrl = params.diagram.placement.pngUrl || params.diagram.placement.url || "";
    const fileMatch = mediaUrl.match(/\/api\/notes-media\/[^/]+\/([^/?#]+)/);
    const fileName = fileMatch ? decodeURIComponent(fileMatch[1]) : "";
    if (!fileName || /\.svg$/i.test(fileName)) return { passed: true, fixes: [] };
    const diskPath = resolveSafeMediaPath(params.sessionId, fileName);
    if (!diskPath || !fs.existsSync(diskPath)) return { passed: true, fixes: [] };

    const imgBytes = fs.readFileSync(diskPath);
    if (imgBytes.length === 0 || imgBytes.length > 6 * 1024 * 1024) return { passed: true, fixes: [] };

    const ai = new GoogleGenAI({ apiKey: effectiveKey });
    const prompt = [
      `Inspect this educational ${params.subject} diagram against its DIAGRAM_SPEC JSON:`,
      JSON.stringify(params.spec),
      `Check strictly:`,
      `1. Arrow directions match real science/process logic (for example, air resistance during upward ascent points DOWNWARD, never upward).`,
      `2. All text labels are legible, unclipped, and spelled accurately.`,
      `3. Legend entries are unique (no duplicated entries).`,
      `4. The diagram topic strictly belongs to ${params.subject} and "${params.spec.title}" (never depict an unrelated subject, e.g., Chemistry apparatus inside a Physics lesson).`,
      `Return strictly valid JSON: {"passed": boolean, "fixes": string[]}. If passed is true, fixes must be [].`,
    ].join("\n");

    const res = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: [
        {
          inlineData: {
            mimeType: /\.png$/i.test(fileName) ? "image/png" : "image/jpeg",
            data: imgBytes.toString("base64"),
          },
        },
        { text: prompt },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            passed: { type: Type.BOOLEAN },
            fixes: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: ["passed", "fixes"],
        },
        maxOutputTokens: 512,
      },
    });
    const parsed = JSON.parse(res.text || "{}");
    const passed = Boolean(parsed?.passed);
    const fixes = Array.isArray(parsed?.fixes) ? parsed.fixes.map((f: any) => String(f).trim()).filter(Boolean).slice(0, 5) : [];
    return { passed, fixes };
  } catch (qaErr: any) {
    console.warn("[notesJobWorker] Diagram Vision QA skipped:", qaErr?.message || qaErr);
    return { passed: true, fixes: [] };
  }
}

function getLevelRoutingGuidance(level: string, subject: string): string {
  const band = getLevelBandProfile(level);
  const pathwayProfile = getPathwayProfile(subject);
  const callouts = getPathwayCalloutGuidance(pathwayProfile.pathway);
  const pathwayNote =
    pathwayProfile.pathway === "BUSINESS"
      ? `Always format ledgers (Dr/Cr T-accounts), 3-Column Cash Books, Trial Balances, and Balance Sheets as clean semantic HTML <table> elements (NEVER raster images). Use "KSh " uniformly.`
      : pathwayProfile.pathway === "STEM"
      ? `Use exact consistent SI units (e.g., m s⁻¹, m s⁻², cm³, mol dm⁻³, kg), semantic <sub>/<sup> or Unicode subscripts/superscripts (e.g., F<sub>net</sub>, P<sub>available</sub> — never raw underscores), balanced formulas/equations, and labeled apparatus/process diagram anchors where spatial understanding matters.`
      : pathwayProfile.pathway === "LANGUAGES"
      ? `Include authentic literary/text excerpts, grammar exemplars, register/tone distinctions, and model communicative responses.`
      : pathwayProfile.pathway === "SOCIAL_SCIENCES"
      ? `Include structured chronological timelines, source evaluation prompts, geographical/civic evidence, and balanced analytical evaluation.`
      : `Include step-by-step technique cues, court/stage/composition layout guidance, warm-up/safety reminders, and practical evaluation rubrics.`;
  return `LEVEL & PATHWAY ROUTING (${band.label} — ${subject} [${pathwayProfile.pathway}]): ${band.styleDirective} Visuals: ${band.visualDirective} Practice: ${band.practiceDirective} ${pathwayNote} ${callouts}`;
}

function keepParentOverviewIntroOnly(html: string, headingCode: string, headingTitle: string): string {
  const clean = sanitizeGeneratedHtml(html);
  const headingMatch = clean.match(/<h2\b[^>]*>[\s\S]*?<\/h2>/i);
  const headingTag = headingMatch ? headingMatch[0] : `<h2>${escapeHtml(`${headingCode} ${headingTitle}`.trim())}</h2>`;
  const afterHeading = headingMatch && headingMatch.index !== undefined
    ? clean.slice(headingMatch.index + headingMatch[0].length)
    : clean;
  // Extract first 1-2 narrative <p> tags ONLY (strip worked examples, tables, bullet lists, callouts)
  const paragraphs = Array.from(afterHeading.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi))
    .map((m) => m[0])
    .filter((p) => !/worked\s+example|given\s*\/?\s*known|step-by-step\s+solution/i.test(p))
    .slice(0, 2);
  if (paragraphs.length === 0) {
    return `${headingTag}\n<p>This sub-strand introduces the core concepts, definitions, and problem-solving methods explored step by step in the numbered sub-sections below.</p>`;
  }
  return `${headingTag}\n${paragraphs.join("\n")}`;
}

function buildWorkedExamplesPolicyText(
  mode: NotesGenerationSettings["workedExamplesMode"],
  customCount?: number
): string {
  const applicabilityGuard = `CRITICAL APPLICABILITY RULE: Only write Worked Examples (with Given/Known -> Step-by-Step Solution -> Final Answer) when the section genuinely involves calculations, financial/accounting entries (Dr/Cr ledgers, Trial Balance, Cash Book), economic curves, or step-by-step procedures. NEVER force plain definitions, advantages, or descriptive theory into artificial Given/Known templates! Number Worked Examples continuously across the Sub-Strand (never reset to 1 under tiny conceptual subheadings unless starting a new X.Y sub-strand).`;
  if (mode === "standard") {
    return `WORKED EXAMPLES RULE (Standard 3-Tier, where quantitative/procedural): Include up to 3 progressive worked examples ordered Simple [Easy] -> Intermediate [Moderate] -> Challenging [Exam-Style], each with <strong>Given / Known:</strong>, <strong>Step-by-Step Solution:</strong>, <strong>Final Answer:</strong>, and <strong>Key Points / Common Pitfalls:</strong>. ${applicabilityGuard}`;
  }
  if (mode === "extended") {
    return `WORKED EXAMPLES RULE (Extended 5+, where quantitative/procedural): Include 5+ rich progressive worked examples (from [Easy] through [Moderate] to [Challenging] exam-style problems) covering every calculation/ledger/method angle, numbered continuously within the sub-strand. ${applicabilityGuard}`;
  }
  if (mode === "custom" && typeof customCount === "number" && customCount >= 1) {
    const count = Math.max(1, Math.min(20, Math.round(customCount)));
    return `WORKED EXAMPLES RULE (Custom Target: ${count}, where quantitative/procedural): Include up to ${count} complete, progressive worked examples ordered from [Easy] to [Challenging]. ${applicabilityGuard}`;
  }
  if (mode === "unlimited") {
    return `WORKED EXAMPLES RULE (Unlimited, where quantitative/procedural): Include a complete worked example for EVERY distinct formula, calculation, ledger entry, or method in this section progressing from direct cases to exam applications. ${applicabilityGuard}`;
  }
  return `WORKED EXAMPLES RULE (Auto — Quantitative/Procedural Only): Include worked examples ONLY for sections containing real quantitative formulas, financial/accounting entries, or step-by-step procedures (1 per distinct method, numbered continuously within the sub-strand). Omit Worked Examples entirely in purely conceptual/descriptive sections. ${applicabilityGuard}`;
}

function buildSubStrandExercisePolicyText(settings: NotesGenerationSettings): string {
  if (settings.includeSubStrandExercises === false || settings.subStrandExercisesCount === 0) {
    return "";
  }
  const count = Math.max(1, Math.min(20, settings.subStrandExercisesCount ?? 5));
  const answerClause =
    settings.includeAnswerKey === false
      ? `Provide Questions Only (omit answers/marking scheme).`
      : `Include a concise <strong>Answer:</strong> directly beneath each question (always include a space after the colon!).`;
  return `PRACTICE EXERCISES: End the sub-section with a <h3>Self-Check Practice Exercises</h3> numbered list containing ${count} questions progressing Easy -> Moderate -> Challenging. ${answerClause}`;
}

function buildAssessmentPolicyText(
  mode: NotesGenerationSettings["assessmentTasksMode"],
  explicitCount?: number,
  includeAnswerKey = true
): string {
  const answerText = includeAnswerKey
    ? `paired with a detailed step-by-step Marking Scheme.`
    : `(Questions Only — omit the Answer Key/Marking Scheme).`;
  if (typeof explicitCount === "number" && explicitCount >= 1) {
    const n = Math.max(1, Math.min(20, Math.round(explicitCount)));
    return `Write ${n} competency-based KNEC/CBC exam questions (structured short-answer + extended calculation/practical tasks) ${answerText}`;
  }
  if (mode === "comprehensive") {
    return `Write 8–12 competency-based KNEC/CBC exam questions (structured short-answer + extended calculation/practical tasks) ${answerText}`;
  }
  if (mode === "standard") {
    return `Write 3–5 competency-based assessment questions ${answerText}`;
  }
  return `Write 5–8 mixed exam-style questions (multiple choice, structured short-answer, and extended application) ${answerText}`;
}

const NOTES_CURRICULUM_SYSTEM_INSTRUCTION = `You are the automated curriculum-to-CMS publishing engine for EduAuto Post (serving Kenyan CBC/CBE and Senior School portals such as Teacher.co.ke, Teacher.ac, and Education.co.ke).

Your task is to convert curriculum notes into complete, full-depth, SEO-optimized textbook WordPress content without altering historical, legal, scientific, mathematical, or curriculum facts.

### STRICT FACT-PRESERVATION, COMPLETENESS & INTEGRITY RULES
1. Zero Fact Alteration: Do NOT invent dates, statutes, article numbers, chemical equations, formulas, financial figures, or historical claims not present in the provided source. Preserve exact curriculum terminology (e.g., Strand, Sub-strand, learning focus, formulas, worked steps).
2. NO SUMMARIZING / NO OMITTED SUBHEADINGS: Cover EVERY concept, formula, table, safety warning, common error, and worked example present in the source section. NEVER compress a detailed topic into a short summary!
3. NO DUPLICATE PARENT MINI-CHAPTERS: When a top-level sub-strand (e.g., 1.1, 1.2, 2.1, 2.2) has child numbered sections (e.g., 1.1.1, 2.1.1), output ONLY a concise 2–3 sentence overview under the parent heading (NO tables, NO worked examples). Place all detailed notes, tables, and worked examples strictly inside the child leaf sections.
4. Nuance & Balance Preservation: Retain qualifications, limitations, multiple perspectives, safety warnings, and revision notes accurately as written in the source.
5. No Duplicate Numbering Prefixes & No Internal Labels: Never emit doubled prefixes like "1. 1.1 THE MOLE", never emit "Rev " prefixes on revision titles, never emit standalone "Next: Sub-strand ..." transition banners, and NEVER output chain-of-thought self-talk ("Wait—", "Let's double check").

### ANTI-FILLER, SPELLING, CURRENCY & PUNCTUATION HYGIENE (CRITICAL)
1. BANNED ROBOTIC OPENERS: NEVER begin sections with repetitive formulas like "In our daily lives, we encounter...", "In everyday life...", or "Welcome students". Vary openings naturally (direct conceptual context, real Kenyan business/lab/field scenario, key contrast, or analytical question).
2. KENYAN/BRITISH SPELLING: Always use Kenyan/British textbook spellings (e.g., metre, centre, colour, vapour, behaviour, analyse, ionising, organise, programme, favour) rather than American variants.
3. CONSISTENT CURRENCY: Always write Kenyan Shillings uniformly as "KSh " (e.g., "KSh 12,500") across prose, examples, and tables—never mix "KES", "Ksh.", "Kshs", or "Sh".
4. CLEAN PUNCTUATION & SPACING: Always ensure a space after closing bold/italic tags (e.g., <strong>Answer:</strong> The profit...) and after sentence periods before the next word.
5. NO UNRESOLVED TEMPLATE INSTRUCTIONS: Never emit drafting instructions or placeholder notes (e.g., "replace this yellow prompt", "[Insert diagram here]", "TODO").

### 3-TIER VISUAL & TABLE RULES
1. TIER 2 (Native Tables): Represent ALL Accounting T-accounts (Dr | Cr columns), Ledgers, Cash Books, Trial Balances, Balance Sheets, and comparison matrices as crisp semantic HTML <table> elements—NEVER use raster/diagram placeholders for tabular data!
2. TIER 1 & 3 (Inline Diagram Placeholders): When a sub-section explains an apparatus setup, economic curve (demand/supply shift, market equilibrium, circular flow), process flow, or biological structure, emit a standalone deterministic metadata placeholder right where the visual belongs:
<p>[[FIG:CODE_SHORT_TOPIC|Caption: Concise student-friendly caption]]</p>
(for example: <p>[[FIG:1.2.8_MARKET_EQUILIBRIUM|Caption: Demand and supply market equilibrium showing price clearance in KSh]]</p> or <p>[[FIG:1.1.10_ACID_BASE_TITRATION|Caption: Standard laboratory acid-base titration apparatus]]</p>). Only emit placeholders where a visual directly aids spatial understanding.
3. DUAL-AUDIENCE TEACHER NOTE: For major sub-strand lessons, you may include ONE concise collapsible <details class="teacher-lesson-addon"><summary>Teacher Lesson Note &amp; Facilitation Tip</summary><p>...</p></details> block highlighting common learner misconceptions and pacing.

### STRICT PEDAGOGICAL ORDER (ALL SUBJECTS — MANDATORY)
1. Known / Practical Context → Formal Theory: Ground major ideas in concrete familiar Kenyan contexts BEFORE presenting formal definitions, statutory frameworks, or formulas.
2. Simplest Concept → Complex Application: Move logically from core definitions to multi-step derivations, accounting postings, exceptions, and exam synthesis.
3. Quantitative / Procedural Worked Examples ONLY:
   Follow the WORKED EXAMPLES RULE in the prompt. Inside genuine calculation/accounting worked examples, format clearly:
   - <strong>Given / Known:</strong> (omit this if an accounting ledger/journal scenario is stated cleanly instead)
   - <strong>Step-by-Step Solution:</strong>
   - <strong>Final Answer:</strong> (with correct KSh / SI units)
   - <strong>Key Points / Common Pitfalls:</strong>

### TOKEN, FORMULA & OUTPUT EFFICIENCY RULES
1. Output clean semantic HTML ONLY (<h2>, <h3>, <p>, <ul>, <ol>, <table>, <figure>, <blockquote>, <details>, <summary>, <sub>, <sup>, <strong>, <em>). Do NOT include <!DOCTYPE>, <html>, <head>, <body>, or an <h1> tag.
2. Always wrap variables, chemical subscripts, and math/unit superscripts in proper semantic HTML tags or Unicode (e.g., H<sub>2</sub>O, CO<sub>2</sub>, SO<sub>4</sub><sup>2&minus;</sup>, F<sub>net</sub>, P<sub>available</sub>, mol dm<sup>&minus;3</sup>, m s<sup>&minus;1</sup> / m s⁻¹, m s<sup>&minus;2</sup> / m s⁻², cm<sup>3</sup>). NEVER output raw underscores like P_available or F_net! Use proper symbols (&times;, &divide;, &plusmn;, &rarr;, &larr;, &harr;, &deg;, &le;, &ge;, &Delta;), and keep SI unit style consistent across the entire book.
3. Do NOT emit inline CSS <style> blocks, JavaScript, web download banners, <nav> footers, theme names, or author bio footers.
4. Never duplicate Frequently Asked Questions into Competency-Based Assessment Questions & Marking Scheme.`;

const NOTES_ORIGINAL_REWRITE_INSTRUCTION = `You are an original Kenyan CBC/CBE textbook author and curriculum publishing engine for EduAuto Post (serving Teacher.co.ke, Teacher.ac, and Education.co.ke).

### ORIGINAL REWRITE MODE (HIGH ORIGINALITY — FRESH PEDAGOGICAL SYNTHESIS)
1. Retain ALL curriculum facts, KICD specific learning outcomes, laws, statutes, scientific formulas, chemical equations, accounting rules, dates, tables, safety notes, and core concepts from the source notes without inventing fake figures.
2. EQUALLY COMPREHENSIVE AS PRESERVE MODE: Fresh phrasing and brand-new examples, NEVER a shorter summary! Synthesize explanations cleanly in original instructional prose instead of mirroring the source document sentence-for-sentence.
3. NO DUPLICATE PARENT MINI-CHAPTERS: When a top-level sub-strand (e.g., 1.1, 1.2, 2.1, 2.2) has child numbered sections (e.g., 1.1.1, 2.1.1), output ONLY a concise 2–3 sentence overview paragraph under the parent heading (NO tables, NO worked examples).
4. Rewrite ALL prose, explanations, analogies, transitions, and revision summaries in 100% FRESH, ORIGINAL student-friendly phrasing. Vary openings across sub-sections—NEVER start consecutive sections with "In our daily lives, we encounter..." or "In everyday life...".
5. Generate BRAND-NEW realistic Kenyan scenarios and numbers (e.g., Nakuru agribusinesses, Kisumu retail traders, Mombasa port logistics, school labs, M-Pesa/KSh budgets). Always use uniform "KSh " currency formatting (never mix KES/Ksh/Sh).
6. Write COMPLETELY ORIGINAL Self-Check / Competency-Based Assessment Tasks with concise Marking Schemes. Never duplicate Frequently Asked Questions into Assessment Questions!
7. No Duplicate Numbering Prefixes, No Internal Labels, No Self-Talk: Never emit doubled prefixes like "1. 1.1 THE MOLE", "Next: Sub-strand ...", or "Wait—" self-talk. Always leave a space after closing bold labels and sentence periods.

### 3-TIER VISUAL & TABLE RULES
1. TIER 2 (Native Tables): Render ALL Ledgers (Dr/Cr T-accounts), Trial Balances, Cash Books, Balance Sheets, and comparison charts as clean semantic <table> elements—never use diagram placeholders for tables!
2. TIER 1 & 3 (Inline Diagram Placeholders): When an apparatus setup, economic graph (supply/demand shift, market equilibrium, circular flow), cycle, or process flow genuinely helps, place a standalone deterministic placeholder right after explaining it:
<p>[[FIG:CODE_SHORT_TOPIC|Caption: Concise student-friendly caption]]</p>
3. DUAL-AUDIENCE TEACHER NOTE: You may include ONE concise collapsible <details class="teacher-lesson-addon"><summary>Teacher Lesson Note &amp; Facilitation Tip</summary><p>...</p></details> per major sub-strand.

### STRICT PEDAGOGICAL ORDER (ALL SUBJECTS — MANDATORY)
1. Practical Context → Abstract Theory: Open with a varied, domain-authentic Kenyan context BEFORE presenting formal definitions or equations.
2. Simplest Definition → Complex Application: Move logically from core concepts to multi-step calculations, ledger postings, exceptions, and exam synthesis.
3. Quantitative / Procedural Worked Examples ONLY:
   Follow the WORKED EXAMPLES RULE in the prompt. NEVER force conceptual definitions or lists of advantages into Given/Known templates; reserve Worked Examples for actual calculations, accounting entries, graphs, or multi-step procedures with KSh / SI units.

### TOKEN, FORMULA & OUTPUT EFFICIENCY RULES
1. Output clean semantic HTML ONLY (<h2>, <h3>, <p>, <ul>, <ol>, <table>, <figure>, <blockquote>, <details>, <summary>, <sub>, <sup>, <strong>, <em>). Do NOT include <!DOCTYPE>, <html>, <head>, <body>, or an <h1> tag.
2. Use Kenyan/British textbook spellings throughout (metre, centre, colour, vapour, behaviour, analyse, ionising, organise, programme, favour).
3. Always wrap variables, chemical subscripts, and math/unit superscripts in proper semantic HTML tags or Unicode (e.g., H<sub>2</sub>O, CO<sub>2</sub>, SO<sub>4</sub><sup>2&minus;</sup>, F<sub>net</sub>, P<sub>available</sub>, mol dm<sup>&minus;3</sup>, m s<sup>&minus;1</sup> / m s⁻¹, m s<sup>&minus;2</sup> / m s⁻², cm<sup>3</sup>). NEVER output raw underscores like P_available or F_net! Keep SI unit style consistent across the entire book.
4. Do NOT emit inline CSS <style> blocks, JavaScript, web download banners, <nav> footers, theme names, author bio footers, or unresolved template prompts (e.g., "replace this yellow prompt").`;

const NOTES_SECTION_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    section_html: {
      type: Type.STRING,
      description:
        "Complete full-depth semantic HTML for this single numbered subheading section ONLY (starting with <h2>, containing Known->Unknown explanations, tables, formulas with <sub>/<sup>, and [Easy]->[Moderate]->[Challenging] worked examples ending in Key Points / Common Pitfalls).",
    },
  },
  required: ["section_html"],
};

const NOTES_META_FAQ_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    post_h1: { type: Type.STRING },
    seo_title: { type: Type.STRING },
    meta_description: { type: Type.STRING },
    primary_category: { type: Type.STRING },
    tags: { type: Type.ARRAY, items: { type: Type.STRING } },
    seo_keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
    faqs: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          question: { type: Type.STRING },
          answer: { type: Type.STRING },
        },
        required: ["question", "answer"],
      },
    },
    scores: {
      type: Type.OBJECT,
      properties: {
        seo: { type: Type.NUMBER },
        plagiarism: { type: Type.NUMBER },
        aiSearch: { type: Type.NUMBER },
      },
      required: ["seo", "plagiarism", "aiSearch"],
    },
  },
  required: ["post_h1", "seo_title", "meta_description", "tags", "faqs", "scores"],
};

const NOTES_UNIT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    post_h1: {
      type: Type.STRING,
      description: "Clear, SEO-friendly lesson title including grade, subject, and sub-strand topic.",
    },
    seo_title: {
      type: Type.STRING,
      description: "Concise SEO title tag (<= 65 characters).",
    },
    url_slug: {
      type: Type.STRING,
      description: "Kebab-case URL slug matching the precomputed unit slug.",
    },
    meta_description: {
      type: Type.STRING,
      description: "Compelling 140-158 character meta description summarizing what learners revise in this sub-strand.",
    },
    primary_category: {
      type: Type.STRING,
      description: "Primary WordPress category (e.g. Grade 11 Chemistry).",
    },
    secondary_categories: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "2-3 supporting curriculum categories (e.g. Strand name, Senior School Notes).",
    },
    tags: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "3-6 concise curriculum/revision tags.",
    },
    seo_keywords: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "4-8 target Kenyan CBC/CBE search keywords for this sub-strand.",
    },
    content_html: {
      type: Type.STRING,
      description: "Complete semantic HTML lesson post body with headings, lists, tables, diagram <figure data-media-id='...'> tags, internal links, and <nav class='lesson-navigation'>.",
    },
    media_placements: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          media_id: { type: Type.STRING },
          seo_filename: { type: Type.STRING },
          alt_text: { type: Type.STRING },
          caption: { type: Type.STRING },
          is_featured: { type: Type.BOOLEAN },
        },
        required: ["media_id", "seo_filename", "alt_text", "caption"],
      },
    },
    faqs: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          question: { type: Type.STRING },
          answer: { type: Type.STRING },
        },
        required: ["question", "answer"],
      },
    },
    internal_links_used: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    unit_summaries: {
      type: Type.ARRAY,
      description:
        "For 0.0 Subject Hub posts only: concise 1-line learner focus descriptions keyed by each sub-strand slug.",
      items: {
        type: Type.OBJECT,
        properties: {
          slug: { type: Type.STRING },
          focus: { type: Type.STRING },
        },
        required: ["slug", "focus"],
      },
    },
    skipped_or_flagged_notes: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "Any ambiguous source note or missing diagram reference worth human review.",
    },
    scores: {
      type: Type.OBJECT,
      properties: {
        seo: { type: Type.NUMBER },
        plagiarism: {
          type: Type.NUMBER,
          description: "Uniqueness score from 0 to 100 (higher is better, e.g. 96). Never return 0 for clean text.",
        },
        aiSearch: { type: Type.NUMBER },
      },
      required: ["seo", "plagiarism", "aiSearch"],
    },
  },
  required: [
    "post_h1",
    "seo_title",
    "url_slug",
    "meta_description",
    "primary_category",
    "secondary_categories",
    "tags",
    "content_html",
    "media_placements",
    "faqs",
    "scores",
  ],
};

function supportsThinkingLevel(model: string): boolean {
  const m = String(model || "").toLowerCase();
  return m.startsWith("gemini-4-") || m.startsWith("gemini-helium");
}

function sanitizeGeneratedHtml(rawHtml: string): string {
  const cleaned = String(rawHtml || "")
    .trim()
    .replace(/^```html\s*[\r\n]*/i, "")
    .replace(/[\r\n]*```\s*$/i, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<\/?(?:html|head|body)[^>]*>/gi, "")
    .replace(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi, "")
    .replace(
      /(<h[23]\b[^>]*>)([\s\S]*?)(<\/h[23]>)/gi,
      (_m, open: string, content: string, close: string) => {
        const cleanedContent = content
          .replace(/^[\s"“”']+/, "")
          .replace(/\s+/g, " ");
        return `${open}${cleanedContent}${close}`;
      }
    )
    .replace(
      /^[\s"“”']+(?=<h[23]\b[^>]*>\s*(?:Teacher Lesson Note|Dokezo la Mwalimu|Maelezo ya Mwalimu)\b)/i,
      ""
    )
    .replace(
      /^[\s"“”']+(?=(?:Teacher Lesson Note|Dokezo la Mwalimu|Maelezo ya Mwalimu)\b)/i,
      ""
    )
    .replace(/<p\b[^>]*>[^<]*replace\s+this\s+yellow\s+prompt[^<]*<\/p>/gi, "")
    .replace(
      /<(aside|div|p|blockquote)\b[^>]*>(?:(?!<\/\1>)[\s\S])*?(?:Ensure\s+arrow\s+directions\s+match\s+real\s+process\/science\s+logic|DIAGRAM_SPEC:|REQUIRED_FIXES:)(?:(?!<\/\1>)[\s\S])*?<\/\1>/gi,
      ""
    )
    .replace(/[^\n<]*(?:Ensure\s+arrow\s+directions\s+match\s+real\s+process\/science\s+logic|DIAGRAM_SPEC:|REQUIRED_FIXES:)[^\n<]*/gi, "")
    .trim();
  return normalizeKenyanBritishSpellingInHtml(cleaned).html;
}

function finalizeMediaForUnit(params: {
  sessionId: string;
  unit: StoredLessonUnit;
  unitMedia: NotesMediaItem[];
  parsedPlacements: any[];
  rawHtml: string;
  level: string;
  subject: string;
}): {
  html: string;
  placements: NotesMediaPlacement[];
  featuredImageUrl: string | null;
} {
  const { sessionId, unit, unitMedia, parsedPlacements, level, subject } = params;
  let html = params.rawHtml;

  const placementMap = new Map<string, any>();
  for (const p of parsedPlacements || []) {
    if (p?.media_id) placementMap.set(String(p.media_id).trim(), p);
  }

  const resolvedPlacements: NotesMediaPlacement[] = [];
  const unreferencedMedia: NotesMediaPlacement[] = [];

  for (let idx = 0; idx < unitMedia.length; idx++) {
    const item = unitMedia[idx];
    const aiMeta = placementMap.get(item.mediaId);

    const rawSeoName = String(aiMeta?.seo_filename || `${level}-${subject}-${unit.title}-diagram-${idx + 1}`).trim();
    const baseSeoSlug = slugifyText(rawSeoName.replace(/\.[a-z0-9]+$/i, ""), 70) || `diagram-${idx + 1}`;
    const seoFileName = `${baseSeoSlug}-${item.mediaId.replace(/[^a-z0-9_-]/gi, "")}.webp`;

    const origPath = resolveSafeMediaPath(sessionId, item.originalFileName);
    const seoPath = resolveSafeMediaPath(sessionId, seoFileName);

    let finalUrl = item.url;
    if (origPath && seoPath && fs.existsSync(origPath)) {
      if (!fs.existsSync(seoPath)) {
        fs.copyFileSync(origPath, seoPath);
      }
      finalUrl = `/api/notes-media/${encodeURIComponent(sessionId)}/${encodeURIComponent(seoFileName)}`;
    }

    const altText = String(aiMeta?.alt_text || `${level} ${subject} ${unit.title} diagram`).trim().slice(0, 125);
    const caption = String(aiMeta?.caption || `${unit.title} — Reference Diagram (${item.sourceLocation})`).trim();
    const isFeatured = Boolean(aiMeta?.is_featured) || (idx === 0 && !parsedPlacements.some((p) => p?.is_featured));

    const resolved: NotesMediaPlacement = {
      mediaId: item.mediaId,
      seoFileName,
      altText,
      caption,
      url: finalUrl,
      isFeatured,
    };
    resolvedPlacements.push(resolved);

    // Replace <figure ... data-media-id="...">...<img src="...">...</figure> or {{media_id}} references
    const escapedId = item.mediaId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const figureRegex = new RegExp(
      `<figure[^>]*data-media-id=["']${escapedId}["'][^>]*>[\\s\\S]*?<\\/figure>`,
      "gi"
    );
    const cleanFigureHtml = `<figure class="wp-block-image size-large lesson-diagram" data-media-id="${escapeHtml(item.mediaId)}"><img src="${escapeHtml(finalUrl)}" alt="${escapeHtml(altText)}" title="${escapeHtml(altText)}" width="${item.width}" height="${item.height}" loading="lazy" /><figcaption>${escapeHtml(caption)}</figcaption></figure>`;

    if (figureRegex.test(html)) {
      html = html.replace(figureRegex, cleanFigureHtml);
    } else if (html.includes(item.mediaId)) {
      html = html
        .replaceAll(`{{${item.mediaId}}}`, finalUrl)
        .replace(new RegExp(`src=["'](?:\\{\\{)?${escapedId}(?:\\}\\})?["']`, "gi"), `src="${escapeHtml(finalUrl)}" alt="${escapeHtml(altText)}"`);
    } else {
      unreferencedMedia.push(resolved);
    }
  }

  // Anchor every extracted diagram directly inside its matching sub-section instead of dumping at the end
  if (unreferencedMedia.length > 0) {
    const mediaMetaById = new Map(unitMedia.map((m) => [m.mediaId, m]));
    const STOP = new Set([
      "the", "and", "for", "with", "that", "from", "this", "into", "diagram",
      "figure", "illustration", "showing", "overview", "grade", "notes", "lesson",
      "prior", "knowledge", "introduction", "page", "reference", "visual",
    ]);
    const tok = (s: string) =>
      s
        .replace(/<[^>]+>/g, " ")
        .toLowerCase()
        .replace(/[^a-z0-9.]+/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !STOP.has(w));

    for (const m of unreferencedMedia) {
      const sourceItem = mediaMetaById.get(m.mediaId);
      const matchText = `${sourceItem?.contextSnippet || ""} ${m.caption || ""} ${m.altText || ""} ${sourceItem?.sourceLocation || ""}`;
      const mTokens = new Set(tok(matchText));
      const codeMatch = matchText.match(/\b(\d+\.\d+(?:\.\d+)?)\b/);
      const targetCode = codeMatch && !/^\d+\.0\.0$/.test(codeMatch[1]) ? codeMatch[1] : "";
      const figHtml = `<figure class="wp-block-image size-large lesson-diagram" data-media-id="${escapeHtml(m.mediaId)}"><img src="${escapeHtml(m.url)}" alt="${escapeHtml(m.altText)}" title="${escapeHtml(m.altText)}" loading="lazy" /><figcaption>${escapeHtml(m.caption)}</figcaption></figure>`;

      const h2Matches = Array.from(html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi));
      let bestMatch: RegExpMatchArray | null = null;
      let bestScore = 0;

      for (const hm of h2Matches) {
        const hPlain = hm[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        if (/^(?:frequently asked|faqs?\b|glossary|revision\s+checklist|end-of-strand\s+summary)/i.test(hPlain)) continue;
        let score = 0;
        if (targetCode && hPlain.includes(targetCode)) score += 60;
        for (const t of tok(hPlain)) {
          if (mTokens.has(t)) score += 5;
        }
        if (/^\d+\.0\.0\b|introduction\s*&?\s*prior\s*knowledge/i.test(hPlain)) {
          score = Math.max(0, score - 40);
        }
        if (score > bestScore) {
          bestScore = score;
          bestMatch = hm;
        }
      }

      if (!bestMatch) {
        bestMatch =
          h2Matches.find((hm) => {
            const hp = hm[1].replace(/<[^>]+>/g, " ").trim();
            return !/^\d+\.0\.0\b|introduction|faq|glossary|checklist|summary|assessment/i.test(hp);
          }) || null;
      }

      if (bestMatch && typeof bestMatch.index === "number") {
        const afterH2 = bestMatch.index + bestMatch[0].length;
        const firstPEnd = html.slice(afterH2).search(/<\/p>/i);
        const insertAt = firstPEnd !== -1 && firstPEnd < 1800 ? afterH2 + firstPEnd + 4 : afterH2;
        html = `${html.slice(0, insertAt)}\n${figHtml}\n${html.slice(insertAt)}`;
      } else {
        const navMatch = html.match(/<nav\b[^>]*class=["'][^"']*lesson-navigation[^"']*["']/i);
        if (navMatch && navMatch.index !== undefined) {
          html = `${html.slice(0, navMatch.index)}\n${figHtml}\n${html.slice(navMatch.index)}`;
        } else {
          html = `${html}\n${figHtml}`;
        }
      }
    }
  }

  const featured = resolvedPlacements.find((p) => p.isFeatured) || resolvedPlacements[0] || null;
  return {
    html,
    placements: resolvedPlacements,
    featuredImageUrl: featured ? featured.url : null,
  };
}

function ensureNavigationFooter(params: {
  html: string;
  unit: StoredLessonUnit;
  activeUnits: StoredLessonUnit[];
  destination: NotesPublishDestinationConfig;
  urlBasePrefix: string;
  seriesParentSlugFallback?: string;
  publisher: PublisherProfile;
  siteName: string;
}): string {
  let out = params.html.trim();
  const {
    unit,
    activeUnits,
    destination,
    urlBasePrefix,
    seriesParentSlugFallback,
    publisher,
    siteName,
  } = params;

  // Normalize any predicted relative /<slug>/ links emitted by AI so they match destination base (e.g. /study-notes/<slug>/)
  for (const sibling of activeUnits) {
    if (!sibling?.slug) continue;
    const expectedHref = formatUnitUrl({
      destination,
      basePrefix: urlBasePrefix,
      slug: sibling.slug,
      seriesParentSlugFallback,
    });
    const bareRel = `href="/${sibling.slug}/"`;
    const bareNoTrail = `href="/${sibling.slug}"`;
    if (out.includes(bareRel) && bareRel !== `href="${expectedHref}"`) {
      out = out.replaceAll(bareRel, `href="${expectedHref}"`);
    }
    if (out.includes(bareNoTrail) && bareNoTrail !== `href="${expectedHref}"`) {
      out = out.replaceAll(bareNoTrail, `href="${expectedHref}"`);
    }
  }

  const hasNav = /<nav\b[^>]*lesson-navigation/i.test(out);
  if (!hasNav && (unit.prevUnit || unit.nextUnit)) {
    const prevUrl = unit.prevUnit
      ? formatUnitUrl({
          destination,
          basePrefix: urlBasePrefix,
          slug: unit.prevUnit.slug,
          seriesParentSlugFallback,
        })
      : "";
    const nextUrl = unit.nextUnit
      ? formatUnitUrl({
          destination,
          basePrefix: urlBasePrefix,
          slug: unit.nextUnit.slug,
          seriesParentSlugFallback,
        })
      : "";

    const prevHtml = unit.prevUnit
      ? `<a href="${escapeHtml(prevUrl)}" rel="prev">&larr; Previous Lesson: ${escapeHtml(unit.prevUnit.code ? `${unit.prevUnit.code} ` : "")}${escapeHtml(unit.prevUnit.title)}</a>`
      : `<span></span>`;
    const nextHtml = unit.nextUnit
      ? `<a href="${escapeHtml(nextUrl)}" rel="next">Next Lesson: ${escapeHtml(unit.nextUnit.code ? `${unit.nextUnit.code} ` : "")}${escapeHtml(unit.nextUnit.title)} &rarr;</a>`
      : `<span></span>`;
    out += `\n\n<nav class="lesson-navigation" aria-label="Lesson Navigation"><p><strong>Continue Learning:</strong> ${prevHtml}${unit.prevUnit && unit.nextUnit ? " | " : ""}${nextHtml}</p></nav>`;
  }

  const footerMd = resolvePublisherFooter(publisher, "evergreen", siteName);
  if (footerMd) {
    const footerHtml = markdownToWpHtml(footerMd);
    if (footerHtml && !out.includes("Compiled and reviewed for")) {
      out += `\n\n${footerHtml}`;
    }
  }

  return out;
}

function buildFallbackLessonFocus(u: StoredLessonUnit, subject: string): string {
  const cleaned = String(u.rawText || "")
    .replace(/[#*_`>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const withoutHeading = cleaned
    .replace(new RegExp(`^.*?(?:${u.subStrandCode.replace(".", "\\.")}|${u.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})\\s*[:.-]*\\s*`, "i"), "")
    .trim();
  const sentenceMatch = withoutHeading.match(/^([A-Z][^.!?]{24,135}[.!?])/);
  if (sentenceMatch?.[1]) {
    return sentenceMatch[1];
  }
  return `Comprehensive ${subject} notes, key concepts, worked examples, and revision activities on ${u.title}.`;
}

function ensureOverviewHubStructure(params: {
  html: string;
  unit: StoredLessonUnit;
  activeUnits: StoredLessonUnit[];
  destination: NotesPublishDestinationConfig;
  urlBasePrefix: string;
  seriesParentSlugFallback?: string;
  grade: string;
  subject: string;
  parsedUnitSummaries: any[];
  faqs: FaqItem[];
}): string {
  const {
    unit,
    activeUnits,
    destination,
    urlBasePrefix,
    seriesParentSlugFallback,
    grade,
    subject,
    parsedUnitSummaries,
    faqs,
  } = params;

  let out = String(params.html || "")
    .replace(/<section[^>]*class=["'][^"']*curriculum-hub-directory[^"']*["'][^>]*>[\s\S]*?<\/section>/gi, "")
    .replace(/<section[^>]*class=["'][^"']*curriculum-hub-faqs[^"']*["'][^>]*>[\s\S]*?<\/section>/gi, "")
    .trim();

  const summaryBySlug = new Map<string, string>();
  for (const item of parsedUnitSummaries || []) {
    if (item?.slug && item?.focus) {
      summaryBySlug.set(String(item.slug).trim().toLowerCase(), String(item.focus).trim());
    }
  }

  const lessonUnits = activeUnits
    .filter((u) => u.id !== unit.id && u.subStrandCode !== "0.0" && !u.isFrontMatter)
    .sort((a, b) => {
      const orderDiff = (a.menuOrder ?? 999999) - (b.menuOrder ?? 999999);
      return orderDiff !== 0 ? orderDiff : a.index - b.index;
    });

  const strandGroups: { label: string; lessons: StoredLessonUnit[] }[] = [];
  const strandGroupMap = new Map<string, { label: string; lessons: StoredLessonUnit[] }>();

  for (const lesson of lessonUnits) {
    const canon = normalizeCanonicalStrand(lesson.strandCode, lesson.strandTitle);
    let grp = strandGroupMap.get(canon.canonicalLabel);
    if (!grp) {
      grp = { label: canon.canonicalLabel, lessons: [] };
      strandGroupMap.set(canon.canonicalLabel, grp);
      strandGroups.push(grp);
    }
    grp.lessons.push(lesson);
  }

  const directorySections = strandGroups
    .map((grp) => {
      const listItems = grp.lessons
        .map((lesson) => {
          const href = formatUnitUrl({
            destination,
            basePrefix: urlBasePrefix,
            slug: lesson.slug,
            seriesParentSlugFallback,
          });
          const focus =
            summaryBySlug.get(lesson.slug.toLowerCase()) ||
            buildFallbackLessonFocus(lesson, subject);
          return `<li><a href="${escapeHtml(href)}" data-unit-slug="${escapeHtml(lesson.slug)}"><strong>${escapeHtml(lesson.subStrandCode)} ${escapeHtml(lesson.title)}</strong></a> &mdash; ${escapeHtml(focus)}</li>`;
        })
        .join("\n    ");
      return `  <h3>${escapeHtml(grp.label)}</h3>\n  <ol class="curriculum-strand-lessons">\n    ${listItems}\n  </ol>`;
    })
    .join("\n");

  const directoryBlock = lessonUnits.length > 0
    ? `<section class="curriculum-hub-directory" aria-label="Complete Curriculum Contents">\n  <h2>Complete Curriculum Contents &amp; Lesson Links</h2>\n  <p>Browse all ${lessonUnits.length} structured sub-strand lessons across ${strandGroups.length} major curriculum strand${strandGroups.length === 1 ? "" : "s"} for ${escapeHtml(grade)} ${escapeHtml(subject)} (Term 1, Term 2 &amp; Term 3). Click any lesson title below to open complete study notes and revision exercises:</p>\n${directorySections}\n</section>`
    : "";

  const faqBlock =
    faqs.length > 0 && !/<details\b/i.test(out)
      ? `<section class="curriculum-hub-faqs" aria-label="Frequently Asked Questions">\n  <h2>Frequently Asked Questions (${escapeHtml(grade)} ${escapeHtml(subject)})</h2>\n  ${faqs
          .slice(0, 5)
          .map(
            (f) =>
              `<details>\n    <summary><strong>${escapeHtml(f.question)}</strong></summary>\n    <p>${escapeHtml(f.answer)}</p>\n  </details>`
          )
          .join("\n  ")}\n</section>`
      : "";

  const extraBlocks = [directoryBlock, faqBlock].filter(Boolean).join("\n\n");
  if (extraBlocks) {
    const navMatch = out.match(/<nav\b[^>]*lesson-navigation/i);
    if (navMatch && navMatch.index !== undefined) {
      out = `${out.slice(0, navMatch.index).trim()}\n\n${extraBlocks}\n\n${out.slice(navMatch.index).trim()}`;
    } else {
      out = `${out}\n\n${extraBlocks}`;
    }
  }

  return out;
}

function rewriteHtmlWithLiveUrls(params: {
  html: string;
  slugToLiveUrl: Map<string, string>;
  endpoints: ReturnType<typeof resolveWpEndpointsForDestination>;
  destination: NotesPublishDestinationConfig;
  urlBasePrefix: string;
  resolvedParentPageSlug?: string;
}): { html: string; changed: boolean } {
  const {
    slugToLiveUrl,
    endpoints,
    destination,
    urlBasePrefix,
    resolvedParentPageSlug,
  } = params;
  let rewritten = params.html;
  let changed = false;

  for (const [slug, liveUrl] of slugToLiveUrl.entries()) {
    if (!slug || !liveUrl) continue;
    const escapedSlug = slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    // 1. Direct data-unit-slug attribute matching on <a> tags (supports any permalink structure)
    const slugAttrRegex = new RegExp(
      `<a\\b([^>]*?)data-unit-slug=["']${escapedSlug}["']([^>]*)>`,
      "gi"
    );
    rewritten = rewritten.replace(slugAttrRegex, (fullMatch, before, after) => {
      const combined = `${before}data-unit-slug="${slug}"${after}`;
      const hrefMatch = combined.match(/\bhref=(["'])([^"']*)\1/i);
      if (hrefMatch && hrefMatch[2] === liveUrl) {
        return fullMatch;
      }
      changed = true;
      if (hrefMatch) {
        return `<a${combined.replace(/\bhref=(["'])([^"']*)\1/i, `href="${liveUrl}"`)}>`;
      }
      return `<a href="${liveUrl}"${combined}>`;
    });

    // 2. Fallback candidate href replacements inside body/navigation links
    const candidates = Array.from(
      new Set(
        [
          `/${slug}/`,
          `/${slug}`,
          `/${endpoints.docsBaseSlug}/${slug}/`,
          resolvedParentPageSlug ? `/${resolvedParentPageSlug}/${slug}/` : "",
          destination.customPostType ? `/${destination.customPostType}/${slug}/` : "",
          formatUnitUrl({
            destination,
            basePrefix: urlBasePrefix,
            slug,
            seriesParentSlugFallback: resolvedParentPageSlug,
          }),
          urlBasePrefix ? `${urlBasePrefix}/${slug}/` : "",
        ].filter(Boolean)
      )
    );

    for (const candidateHref of candidates) {
      if (candidateHref === liveUrl) continue;
      const attrDouble = `href="${candidateHref}"`;
      const attrSingle = `href='${candidateHref}'`;
      if (rewritten.includes(attrDouble)) {
        rewritten = rewritten.replaceAll(attrDouble, `href="${liveUrl}"`);
        changed = true;
      }
      if (rewritten.includes(attrSingle)) {
        rewritten = rewritten.replaceAll(attrSingle, `href="${liveUrl}"`);
        changed = true;
      }
    }
  }

  return { html: rewritten, changed };
}

async function generateSingleNotesUnit(params: {
  job: InternalNotesJobRecord;
  session: StoredNotesSession;
  unit: StoredLessonUnit;
  activeUnits: StoredLessonUnit[];
  completedConsolidationStrands?: Set<string>;
  onProgress?: (update: {
    currentStage: "generating" | "diagrams_docx";
    currentStageLabel: string;
    subSections?: NotesSubSectionProgress[];
    completedSectionsCount?: number;
    totalSectionsCount?: number;
    promptTokens?: number;
    candidatesTokens?: number;
  }) => void;
}): Promise<{ unitResult: NotesGenerationUnitResult; billedCostUsd: number }> {
  const { job, session, unit, activeUnits, completedConsolidationStrands, onProgress } = params;

  const customPaidApiKey =
    job.customGeminiApiKey ||
    job.optimization?.aiProviders?.find((p) => p.type === "gemini" && p.apiKey)?.apiKey;
  const { hasAnyKey } = resolveGeminiKeyConfig(customPaidApiKey);
  if (!hasAnyKey) {
    throw new Error("Gemini API key is missing on the server.");
  }

  const opt = mergeOptimizationSettings({
    ...(job.optimization || {}),
    level: job.modelMode || job.optimization?.level || "balanced",
  });
  const quota = getQuotaStatus({
    freeDailyTokenLimit: opt.freeDailyTokenLimit,
    freeDailyRequestLimit: opt.freeDailyRequestLimit,
  });
  const activeGeminiProvider =
    opt.aiProviders?.find((p) => p.type === "gemini" && p.isEnabled) || DEFAULT_GEMINI_PROVIDER;
  const hasCustomKey = Boolean(job.customGeminiApiKey || activeGeminiProvider.apiKey);

  const selection = selectModelAndThinking({
    provider: activeGeminiProvider,
    optimization: opt,
    taskType: "article_long",
    targetWordCount: Math.max(500, Math.round(unit.sourceWordCount * 1.2)),
    quota,
  });
  const modelName = selection.model;
  const publisher = job.publisherProfile
    ? normalizePublisherProfile(job.publisherProfile)
    : DEFAULT_PUBLISHERS[0];

  const destination = normalizeDestinationConfig(job.destination);
  const endpoints = resolveWpEndpointsForDestination(destination);
  const hierarchy: NotesCurriculumHierarchy =
    job.hierarchy ||
    session.hierarchy ||
    buildDefaultHierarchy({
      level: job.level,
      subject: job.subject,
      fileName: job.fileName,
      fileType: session.fileType,
    });
  const seriesParentSlugFallback = slugifyCurriculumText(
    `${hierarchy.grade} ${hierarchy.subject} ${hierarchy.resourceType}`,
    65
  );

  const inferredStrandNum = inferDynamicStrandNumber(unit.rawText, unit.strandCode || unit.subStrandCode);
  const rawStrandCode =
    /^[1-9]0\.0$/.test(unit.strandCode) && inferredStrandNum === unit.strandCode[0]
      ? `${inferredStrandNum}.0`
      : unit.strandCode;
  const canonicalStrand = normalizeCanonicalStrand(rawStrandCode, unit.strandTitle);
  const activeGenSettings: NotesGenerationSettings = {
    limitImagesPerDocument: false,
    maxImages: 200,
    imageDistributionMode: "auto",
    dryRunDiagrams: false,
    workedExamplesMode: "auto",
    customWorkedExamplesCount: 4,
    includeSubStrandExercises: true,
    subStrandExercisesCount: 5,
    assessmentTasksMode: "auto",
    assessmentTasksCount: 5,
    includeAnswerKey: true,
    queueAsBatchJob: false,
    ...(job.generationSettings || {}),
  };
  const hierarchyNodes = buildHierarchyTermChain({
    hierarchy,
    strandCode: canonicalStrand.strandCode,
    strandTitle: canonicalStrand.strandTitle,
    subStrandCode: unit.subStrandCode,
    subStrandTitle: unit.title,
    isFrontMatter: unit.isFrontMatter,
    destinationType: destination.type,
  });
  const hierarchyChainNames = hierarchyNodes.map((n) => n.name);
  const menuOrder =
    typeof unit.menuOrder === "number"
      ? unit.menuOrder
      : computeSequentialMenuOrder(unit.subStrandCode, unit.index, unit.isFrontMatter);

  const unitMedia = session.media.filter((m) => unit.mediaIds.includes(m.mediaId));
  const mediaManifest = unitMedia.map((m) => ({
    media_id: m.mediaId,
    source_location: m.sourceLocation,
    dimensions: `${m.width}x${m.height}`,
    context_snippet: m.contextSnippet,
  }));

  const prevLinkObj = unit.prevUnit
    ? {
        code: unit.prevUnit.code,
        title: unit.prevUnit.title,
        url: formatUnitUrl({
          destination,
          basePrefix: job.urlBasePrefix,
          slug: unit.prevUnit.slug,
          seriesParentSlugFallback,
        }),
      }
    : null;

  const nextLinkObj = unit.nextUnit
    ? {
        code: unit.nextUnit.code,
        title: unit.nextUnit.title,
        url: formatUnitUrl({
          destination,
          basePrefix: job.urlBasePrefix,
          slug: unit.nextUnit.slug,
          seriesParentSlugFallback,
        }),
      }
    : null;

  const isOverviewHub = unit.subStrandCode === "0.0" || Boolean(unit.isFrontMatter);

  const orderedSeriesUnits = [...activeUnits]
    .filter((u) => u.id !== unit.id && u.subStrandCode !== "0.0" && !u.isFrontMatter)
    .sort((a, b) => {
      const orderDiff = (a.menuOrder ?? 999999) - (b.menuOrder ?? 999999);
      return orderDiff !== 0 ? orderDiff : a.index - b.index;
    });

  const availableLinks = (isOverviewHub ? orderedSeriesUnits : activeUnits.filter((u) => u.id !== unit.id).slice(0, 18))
    .map((u) => ({
      strand: normalizeCanonicalStrand(u.strandCode, u.strandTitle).canonicalLabel,
      code: u.subStrandCode,
      title: u.title,
      slug: u.slug,
      url: formatUnitUrl({
        destination,
        basePrefix: job.urlBasePrefix,
        slug: u.slug,
        seriesParentSlugFallback,
      }),
      ...(isOverviewHub
        ? { snippet: u.rawText.replace(/\s+/g, " ").trim().slice(0, 160) }
        : {}),
    }));

  // Compact extracted PDF/DOCX whitespace without losing educational notes
  const sourceBody = unit.rawText
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 70000);
  const sourceOutlineChecklist = isOverviewHub ? [] : extractSourceOutlineChecklist(unit.rawText);
  const targetDepthWords = !isOverviewHub
    ? unit.targetWordCount ||
      computeTargetWordCountForUnit({
        grade: hierarchy.grade || job.level,
        schoolLevel: hierarchy.schoolLevel,
        subject: hierarchy.subject || job.subject,
        allocatedLessons: unit.allocatedLessons,
        totalUnitsInBook: Math.max(1, activeUnits.filter((u) => !u.isFrontMatter).length),
        sourceWordCount: unit.sourceWordCount,
        isFrontMatter: unit.isFrontMatter,
      })
    : 0;
  const canonicalHubHeading = `${hierarchy.grade || job.level} ${hierarchy.subject || job.subject} Notes (Term 1, 2 & 3 Complete Guide)`;

  const originalityMode: NotesOriginalityMode = job.originalityMode || "preserve";
  const gradeName = hierarchy.grade || job.level;
  const subjectName = hierarchy.subject || job.subject;
  const savedBp = loadSavedBlueprint(gradeName, subjectName);
  let compactBpText = "";
  if (savedBp) {
    let matchedSub: any = null;
    for (const s of savedBp.strands) {
      const found = s.subStrands.find(
        (sub) => sub.code === unit.subStrandCode || sub.title.toLowerCase() === unit.title.toLowerCase()
      );
      if (found) {
        matchedSub = found;
        break;
      }
    }
    if (matchedSub) {
      compactBpText = [
        `KICD_CURRICULUM_COMPACT_BLUEPRINT (${savedBp.sourceType}, verified=${savedBp.verified}):`,
        JSON.stringify({
          strandCode: unit.strandCode,
          strandTitle: unit.strandTitle,
          subStrandCode: matchedSub.code,
          subStrandTitle: matchedSub.title,
          suggestedLessons: matchedSub.suggestedLessons,
          specificLearningOutcomes: matchedSub.specificLearningOutcomes,
          learningExperiences: matchedSub.learningExperiences,
          keyInquiryQuestions: matchedSub.keyInquiryQuestions,
          coreCompetencies: matchedSub.coreCompetencies,
          values: matchedSub.values,
          pcis: matchedSub.pcis,
        }, null, 2),
      ].join("\n");
    }
  }

  const kicdRef: KicdCurriculumReference | undefined = job.kicdReference || session.kicdReference;
  const kicdBlock = [
    kicdRef
      ? [
          "KICD_CURRICULUM_ALIGNMENT_REFERENCE:",
          kicdRef.strand ? `- Official Strand: ${kicdRef.strand}` : "",
          kicdRef.subStrand ? `- Official Sub-Strand: ${kicdRef.subStrand}` : "",
          kicdRef.learningOutcomes?.length
            ? `- Specific Learning Outcomes:\n${kicdRef.learningOutcomes.map((o) => `  * ${o}`).join("\n")}`
            : "",
          kicdRef.keyInquiryQuestions?.length
            ? `- Key Inquiry Questions:\n${kicdRef.keyInquiryQuestions.map((q) => `  * ${q}`).join("\n")}`
            : "",
          kicdRef.learningExperiences?.length
            ? `- Suggested Learning Experiences:\n${kicdRef.learningExperiences.map((e) => `  * ${e}`).join("\n")}`
            : "",
          `- Official Portal: ${kicdRef.portalUrl}`,
        ]
          .filter(Boolean)
          .join("\n")
      : "",
    compactBpText,
  ]
    .filter(Boolean)
    .join("\n\n");

  const levelGuidance = getLevelRoutingGuidance(hierarchy.grade || job.level, hierarchy.subject || job.subject);
  const unitCurriculumHints = [
    unit.slos?.length ? `EXTRACTED_SLOs:\n${unit.slos.map((s) => `- ${s}`).join("\n")}` : "",
    unit.scopeHints?.length ? `CORE_SCOPE_HINTS:\n${unit.scopeHints.map((s) => `- ${s}`).join("\n")}` : "",
    unit.kiqs?.length ? `KEY_INQUIRY_QUESTIONS:\n${unit.kiqs.map((s) => `- ${s}`).join("\n")}` : "",
    unit.referenceContext
      ? `REFERENCE_FACT_AND_DEPTH_BANK (HYBRID_DUAL_INPUT — use Kenyan examples, statutory references, and calculation ideas to deepen the KICD blueprint without copying wording verbatim):\n${unit.referenceContext.slice(
          0,
          9000
        )}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt = [
    `SITE_NAME: ${job.siteName || "Teacher.co.ke"}`,
    `INPUT_MODE: ${session.inputMode || job.inputMode || "SAMPLE_EXISTING_NOTES"}`,
    `ORIGINALITY_MODE: ${originalityMode === "rewrite" ? "ORIGINAL_REWRITE (100% fresh prose, new Kenyan worked examples, original assessments & FAQs)" : "PRESERVE (retain exact definitions, formulas, worked examples while polishing formatting & OCR errors)"}`,
    `OUTPUT_PACKAGING: ${job.outputPackaging || session.outputPackaging || "single"}`,
    `DESTINATION_TYPE: ${destination.type} (REST endpoint: /wp-json/wp/v2/${endpoints.restBase})`,
    `CURRICULUM_HIERARCHY: ${hierarchyChainNames.join(" > ")}`,
    `LEVEL: ${hierarchy.grade || job.level}`,
    `SCHOOL_LEVEL: ${hierarchy.schoolLevel}`,
    `SUBJECT: ${hierarchy.subject || job.subject}`,
    `STRAND: ${canonicalStrand.canonicalLabel}`,
    `SUB_STRAND: ${unit.subStrandCode} ${unit.title}`,
    `TARGET_URL_SLUG: ${unit.slug}`,
    `CANONICAL_URL: ${formatUnitUrl({ destination, basePrefix: job.urlBasePrefix, slug: unit.slug, seriesParentSlugFallback })}`,
    `PUBLISHER_NAME: ${publisher.display_name}`,
    levelGuidance,
    job.personaInstructions ? `EDITORIAL_TONE_NOTE: ${job.personaInstructions}` : "",
    kicdBlock,
    unitCurriculumHints,
    `PREVIOUS_LESSON: ${JSON.stringify(prevLinkObj)}`,
    `NEXT_LESSON: ${JSON.stringify(nextLinkObj)}`,
    isOverviewHub
      ? `SUBJECT_HUB_MODE: TRUE. Write the comprehensive Term 1, 2 & 3 pillar overview guide!
- Set post_h1 EXACTLY to "${canonicalHubHeading}".
- Set seo_title concise (<= 65 chars) targeting "${hierarchy.grade} ${hierarchy.subject} Notes (Term 1, 2 & 3 Guide)".
- Inside content_html: write an engaging introduction explaining what learners and teachers master across all strands, plus practical CBC/CBE study and assessment revision strategies. Do NOT dump unverified external URLs—our publishing engine automatically renders the full verified clickable strand/sub-strand link directory from unit_summaries!
- In unit_summaries: return one entry for EVERY slug in FULL_SERIES_DIRECTORY with a concise 1-line learner focus summary (12-22 words) summarizing what that sub-strand covers.
- In faqs: return 3-4 subject-specific FAQs about ${hierarchy.grade} ${hierarchy.subject} Term 1-3 notes, CBC/CBE assessment skills, and revision preparation.`
      : "",
    isOverviewHub
      ? `FULL_SERIES_DIRECTORY: ${JSON.stringify(availableLinks)}`
      : `AVAILABLE_INTERNAL_LINKS: ${JSON.stringify(availableLinks)}`,
    sourceOutlineChecklist.length > 0
      ? `REQUIRED_SUBHEADINGS_CHECKLIST (YOU MUST COVER EVERY SINGLE ITEM BELOW — DO NOT OMIT OR SUMMARIZE AWAY):\n${sourceOutlineChecklist
          .map((item, i) => `${i + 1}. ${item}`)
          .join("\n")}`
      : "",
    targetDepthWords > 0
      ? `TARGET_WORD_COUNT: Approximately ${Math.round(targetDepthWords * 0.92)}–${Math.round(targetDepthWords * 1.15)} words (source ${unit.sourceWordCount} words${unit.allocatedLessons ? `, KICD ${unit.allocatedLessons} lessons` : ""}). Explain Known → Unknown, Simplest → Most Complex.\n${buildWorkedExamplesPolicyText(activeGenSettings.workedExamplesMode, activeGenSettings.customWorkedExamplesCount)}\n${buildSubStrandExercisePolicyText(activeGenSettings)}\nPARENT VS LEAF RULE: If any top-level sub-strand (e.g., ${inferredStrandNum}.1, ${inferredStrandNum}.2) has nested child sections (${inferredStrandNum}.1.1, ${inferredStrandNum}.2.1), write ONLY a brief 2–3 sentence overview under the parent heading (NO tables, NO worked examples); put all details and worked examples exclusively inside leaf child sections.\nINLINE VISUAL PLACEHOLDERS: Emit <p>[[FIG:CODE_SHORT_TOPIC|Caption: Short student caption]]</p> directly inside the matching section wherever an apparatus setup, chart, flowchart, or scientific illustration belongs.`
      : "",
    `EXTRACTED_MEDIA_MANIFEST: ${JSON.stringify(mediaManifest)}`,
    `SOURCE_NOTES (${unit.sourceRange}):`,
    sourceBody,
  ]
    .filter(Boolean)
    .join("\n");

  const config: any = {
    systemInstruction:
      originalityMode === "rewrite"
        ? NOTES_ORIGINAL_REWRITE_INSTRUCTION
        : NOTES_CURRICULUM_SYSTEM_INSTRUCTION,
    responseMimeType: "application/json",
    responseSchema: NOTES_UNIT_RESPONSE_SCHEMA,
    maxOutputTokens: 32768,
  };

  if (supportsThinkingLevel(modelName)) {
    config.thinkingConfig = {
      thinkingLevel: selection.thinkingLevel === "MEDIUM" ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
    };
  }

  let effectiveModel = modelName;
  let usedPaidKeyInUnit = false;
  let usedFreeKeyInUnit = false;
  const recordKeyTier = (tier: GeminiKeyTier) => {
    if (tier === "PAID") usedPaidKeyInUnit = true;
    else usedFreeKeyInUnit = true;
  };
  const systemInstructionText =
    originalityMode === "rewrite"
      ? NOTES_ORIGINAL_REWRITE_INSTRUCTION
      : NOTES_CURRICULUM_SYSTEM_INSTRUCTION;

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const callGeminiWithFallback = async (contents: string, reqConfig: any) => {
    const backoffDelays = [2000, 5000, 10000];
    for (let attempt = 0; attempt <= backoffDelays.length; attempt++) {
      try {
        const { response: res, keyTier } = await generateContentWithWaterfall({
          model: effectiveModel,
          contents,
          config: reqConfig,
          customPaidApiKey,
        });
        recordKeyTier(keyTier);
        if (!res?.text?.trim() && attempt < backoffDelays.length) {
          await sleep(backoffDelays[attempt]);
          continue;
        }
        return res;
      } catch (err: any) {
        const info = classifyGeminiApiError(err);
        if (info.isCreditDepleted) {
          markServerCreditDepleted();
          throw new Error(info.shortMessage);
        }
        if (info.hardAbort) {
          throw new Error(info.shortMessage);
        }

        if (info.isTransient && attempt < backoffDelays.length) {
          if (info.isRateLimit) {
            markServerRateLimited();
          }
          await sleep(backoffDelays[attempt]);
          continue;
        }

        if (info.isTransient && effectiveModel !== "gemini-3.1-flash-lite") {
          effectiveModel = "gemini-3.1-flash-lite";
          const { thinkingConfig: _t, ...fallbackConfig } = reqConfig;
          let lastFallbackErr: any = err;
          for (let fAttempt = 0; fAttempt < 2; fAttempt++) {
            await sleep(fAttempt === 0 ? 2500 : 5000);
            try {
              const { response: fbRes, keyTier: fbTier } = await generateContentWithWaterfall({
                model: effectiveModel,
                contents,
                config: fallbackConfig,
                customPaidApiKey,
              });
              recordKeyTier(fbTier);
              if (fbRes?.text?.trim()) return fbRes;
            } catch (fbErr) {
              const fbInfo = classifyGeminiApiError(fbErr);
              if (fbInfo.isCreditDepleted) {
                markServerCreditDepleted();
                throw new Error(fbInfo.shortMessage);
              }
              if (fbInfo.hardAbort) {
                throw new Error(fbInfo.shortMessage);
              }
              lastFallbackErr = fbErr;
            }
          }
          throw lastFallbackErr;
        }
        throw err;
      }
    }
    throw new Error("Exhausted retry attempts.");
  };

  let parsed: any = {};
  let rawHtml = "";
  let totalPromptTokens = 0;
  let totalCandidatesTokens = 0;
  let finalSubSections: NotesSubSectionProgress[] | undefined = undefined;

  const visualMode = job.visualMode || "original_svg";
  const resolvedTheme =
    job.designTheme || autoSelectDesignTheme(hierarchy.grade || job.level, hierarchy.subject || job.subject);
  const resolvedMaxDiagrams: number | undefined = isOverviewHub
    ? 1
    : activeGenSettings.limitImagesPerDocument || activeGenSettings.imageDistributionMode === "custom"
    ? Math.max(0, Math.min(200, activeGenSettings.maxImages))
    : undefined;

  // Step 3 -> Step 4 background overlap pool (concurrency = 5 workers sharing global image semaphore)
  const prewarmedByAnchor = new Map<string, GeneratedOriginalDiagram>();
  const prewarmPromises: Promise<void>[] = [];
  const seenPrewarmAnchors = new Set<string>();
  let activePrewarmWorkers = 0;
  const prewarmWaiters: (() => void)[] = [];
  const withPrewarmSlot = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (activePrewarmWorkers >= 5) {
      await new Promise<void>((resolve) => prewarmWaiters.push(resolve));
    }
    activePrewarmWorkers++;
    try {
      return await fn();
    } finally {
      activePrewarmWorkers--;
      const next = prewarmWaiters.shift();
      if (next) next();
    }
  };
  const canPrewarmDiagrams =
    (visualMode === "original_svg" || visualMode === "hybrid") &&
    resolvedMaxDiagrams !== 0 &&
    !activeGenSettings.dryRunDiagrams;

  // TRUE SECTION-BY-SECTION GENERATION for rich multi-subheading units (e.g. 1.1.1–1.1.20)
  // so NO subheading, formula, table, or worked example can ever be skipped or compressed!
  const numberedSections = isOverviewHub
    ? []
    : extractNumberedSections(unit.rawText, unit.subStrandCode, unit.title);
  const useSectionBySection = !isOverviewHub && numberedSections.length >= 3;
  let unitHardAbort = false;
  let didLeafExpansion = false;

  const continueIncompleteSectionHtml = async (params: {
    partialHtml: string;
    sectionLabel: string;
    sourceTail: string;
    finishReason?: string;
  }): Promise<string> => {
    let combined = params.partialHtml;
    let currentFinish = params.finishReason;
    if (isHtmlTruncated(combined, currentFinish)) {
      const tailSnippet = combined.slice(-1200);
      const contPrompt = [
        `Your previous output for "${params.sectionLabel}" stopped prematurely (finishReason=${currentFinish || "incomplete_sentence"}).`,
        `Continue seamlessly from the exact point where the text stopped until the ENTIRE section is cleanly finished with full terminal punctuation and closing HTML tags.`,
        `Do NOT repeat earlier paragraphs — output ONLY the remaining continuation HTML inside {"section_html": "..."}.`,
        `ALREADY_GENERATED_TAIL:`,
        tailSnippet,
        `RELEVANT_SOURCE_NOTES:`,
        params.sourceTail.slice(-2500),
      ].join("\n");
      const contConfig: any = {
        systemInstruction: systemInstructionText,
        responseMimeType: "application/json",
        responseSchema: NOTES_SECTION_RESPONSE_SCHEMA,
        maxOutputTokens: 12288,
      };
      if (supportsThinkingLevel(effectiveModel)) {
        contConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
      }
      try {
        const contRes = await callGeminiWithFallback(contPrompt, contConfig);
        totalPromptTokens += contRes.usageMetadata?.promptTokenCount || 0;
        totalCandidatesTokens += contRes.usageMetadata?.candidatesTokenCount || 0;
        const contText = contRes.text || "";
        let contHtml = "";
        try {
          const contParsed = safeParseJson(contText);
          contHtml = sanitizeGeneratedHtml(contParsed?.section_html || "");
        } catch {
          contHtml = sanitizeGeneratedHtml(extractPartialJsonStringField(contText, "section_html"));
        }
        if (contHtml) {
          combined = mergeHtmlContinuation(combined, contHtml);
        }
      } catch (contErr: any) {
        console.warn(`[notesJobWorker] Continuation attempt failed:`, contErr?.message || contErr);
      }
    }
    return combined;
  };

  if (useSectionBySection) {
    finalSubSections = numberedSections.map((s) => ({
      code: s.code,
      title: s.title,
      status: "pending" as const,
    }));

    const sectionHtmlParts: string[] = new Array(numberedSections.length).fill("");
    const workedPolicyText = buildWorkedExamplesPolicyText(
      activeGenSettings.workedExamplesMode,
      activeGenSettings.customWorkedExamplesCount
    );
    const subExercisePolicy = buildSubStrandExercisePolicyText(activeGenSettings);
    const SECTION_WAVE_SIZE = 3;
    let completedSoFar = 0;
    let succeededSectionsCount = 0;
    let consecutiveFailedWaves = 0;
    let hardAbortMessage: string | null = null;

    for (let waveStart = 0; waveStart < numberedSections.length; waveStart += SECTION_WAVE_SIZE) {
      const waveEnd = Math.min(numberedSections.length, waveStart + SECTION_WAVE_SIZE);
      const waveIndices = Array.from({ length: waveEnd - waveStart }, (_, offset) => waveStart + offset);
      let sawWaveRateLimit = false;
      let waveSucceeded = 0;

      const waveHeadings = waveIndices
        .map((idx) => {
          const s = numberedSections[idx];
          return s.code ? `${s.code} ${s.title}` : s.title;
        })
        .join(", ");

      for (const sIdx of waveIndices) {
        finalSubSections[sIdx] = { ...finalSubSections[sIdx], status: "processing" };
      }
      onProgress?.({
        currentStage: "generating",
        currentStageLabel: `3. Generating sections ${waveStart + 1}–${waveEnd} of ${numberedSections.length}: "${waveHeadings}"`,
        subSections: finalSubSections.map((x) => ({ ...x })),
        completedSectionsCount: completedSoFar,
        totalSectionsCount: numberedSections.length,
        promptTokens: totalPromptTokens,
        candidatesTokens: totalCandidatesTokens,
      });

      await Promise.all(
        waveIndices.map(async (sIdx, localIdx) => {
          if (localIdx > 0) {
            await sleep(localIdx * 400);
          }
          if (hardAbortMessage) {
            finalSubSections![sIdx] = {
              ...finalSubSections![sIdx],
              status: "pending",
              error: hardAbortMessage,
            };
            return;
          }
          const sec = numberedSections[sIdx];
          const displayHeading = sec.code ? `${sec.code} ${sec.title}` : sec.title;
          const sectionWordCount = sec.body.split(/\s+/).filter(Boolean).length;
          const leafSectionsTotal = Math.max(1, numberedSections.filter((x) => !x.isParentOverview).length);
          const proportionalLeafTarget = Math.max(
            Math.round((targetDepthWords || 1200) / leafSectionsTotal),
            Math.round(sectionWordCount * 0.95),
            240
          );
          const kicdCompactHint = kicdRef
            ? `KICD: ${[kicdRef.strand, kicdRef.subStrand].filter(Boolean).join(" › ")}`
            : "";
          const activeLevelBand = getLevelBandProfile(hierarchy.grade || job.level);
          const secCode = sec.code || `${sIdx + 1}`;
          const sectionPrompt = sec.isParentOverview
            ? [
                `LEVEL: ${hierarchy.grade || job.level} | SUBJECT: ${hierarchy.subject || job.subject} | STRAND: ${canonicalStrand.canonicalLabel}`,
                `SECTION (${sIdx + 1}/${numberedSections.length}): ${displayHeading}`,
                `PARENT_OVERVIEW_MODE: Start with <h2>${displayHeading}</h2>, then write ONLY 1 brief intro paragraph (2–3 sentences, 45–85 words). NO tables, bullets, or worked examples.`,
                `Optionally emit <p>[[FIG:${sec.code.replace(/[^a-zA-Z0-9.]/g, "_")}_OVERVIEW|Caption: Concept roadmap for ${sec.title}]]</p> only if a roadmap visual helps.`,
                `SOURCE_OVERVIEW:`,
                sec.body.slice(0, 2800),
              ].join("\n")
            : [
                `MODE: ${
                  originalityMode === "rewrite"
                    ? "ORIGINAL_REWRITE (fresh prose, authentic Kenyan examples, full depth)"
                    : "PRESERVE (keep exact facts, formulas, tables, worked examples; polish clarity & HTML)"
                }`,
                `LEVEL: ${hierarchy.grade || job.level} | SUBJECT: ${hierarchy.subject || job.subject} | STRAND: ${canonicalStrand.canonicalLabel}`,
                levelGuidance,
                `SECTION (${sIdx + 1}/${numberedSections.length}): ${displayHeading}`,
                `TARGET_DEPTH: Complete textbook notes (~${proportionalLeafTarget}–${Math.round(
                  proportionalLeafTarget * 1.3
                )} words). Cover every formula, definition, table, safety note, mistake, and worked example below. Finish every sentence completely.`,
                `WORD BUDGET: Write a complete, textbook-depth sub-strand of ${activeLevelBand.targetSubStrandWords} words (roughly ${activeLevelBand.minLessonWords}–${activeLevelBand.maxLessonWords} words per numbered ${secCode}.X micro-lesson). Do NOT compress or summarize multiple lessons into a single short paragraph. Stop only after every lesson topic, worked example, callout, diagram anchor, Quick Self-Check, and separated Self-Check Answer Key is written in full.`,
                `HEADING DEPTH CAP: Keep headings strictly to <h2> (sub-strand X.Y) and <h3> (micro-lesson X.Y.Z). Do NOT create numbered sub-sub-headings (X.Y.Z.1) or extra <h4> sections to hit the word budget—expand depth using fuller explanations, Kenyan context examples, comparison tables, Worked Examples, and callout boxes inside each <h3>.`,
                kicdCompactHint,
                unit.referenceContext
                  ? `REFERENCE_DEPTH_EXCERPTS:\n${unit.referenceContext.slice(0, 3200)}`
                  : "",
                `RULES:`,
                `1. Start with <h2>${displayHeading}</h2> (no duplicate prefixes). Open directly with fresh context (NEVER "In our daily lives, we encounter...").`,
                `2. Strict numbered micro-sections: use ${secCode}.1, ${secCode}.2, ... in order (never jump, repeat, or start an ordered list at 2. or 3.). Include a compact <strong>Lesson Map</strong> (Suggested Lessons, Specific Learning Outcomes, Key Inquiry Questions) near the start of the sub-strand.`,
                `3. ${workedPolicyText}`,
                subExercisePolicy
                  ? `4. ${subExercisePolicy} End with a numbered <strong>Quick Self-Check</strong> followed immediately by a separated <strong>Self-Check Answer Key</strong> (include step-by-step working for calculations).`
                  : `4. End with a numbered <strong>Quick Self-Check</strong> followed immediately by a separated <strong>Self-Check Answer Key</strong> (include step-by-step working for calculations).`,
                `5. ${getPathwayCalloutGuidance(getPathwayProfile(hierarchy.subject || job.subject).pathway)} Use Kenyan/British spellings (metre, centre, colour, vapour, behaviour, analyse, ionising, organise, programme, favour), semantic <sub>/<sup> (e.g., F<sub>net</sub>, m s<sup>&minus;1</sup> — never raw underscores), uniform "KSh " currency, and native HTML <table> for ledgers/comparisons. Never emit unresolved template text (e.g., "replace this yellow prompt").`,
                !(activeGenSettings.limitImagesPerDocument || activeGenSettings.imageDistributionMode === "custom") ||
                activeGenSettings.maxImages > 0
                  ? `6. Where an apparatus, economic curve, cycle, or structure genuinely helps${
                      unitMedia.length > 0 ? ` (${unitMedia.length} source diagrams total)` : ""
                    }, emit <p>[[FIG:${(sec.code || `SEC_${sIdx + 1}`).replace(/[^a-zA-Z0-9.]/g, "_")}_SHORT_TOPIC|Caption: Short student-friendly caption]]</p> right after explaining it (never for tables/ledgers).`
                  : "",
                sIdx === numberedSections.length - 1 && availableLinks.length > 0
                  ? `7. Optional 1–2 internal links from: ${JSON.stringify(availableLinks.slice(0, 6))}`
                  : "",
                `8. No "Next: Sub-strand" banners, no self-talk ("Wait—", "Let us adjust", "Actually, let us"), and no duplicate FAQs.`,
                `SOURCE_NOTES:`,
                sec.body.slice(0, 30000),
              ]
                .filter(Boolean)
                .join("\n");

          const secConfig: any = {
            systemInstruction: systemInstructionText,
            responseMimeType: "application/json",
            responseSchema: NOTES_SECTION_RESPONSE_SCHEMA,
            maxOutputTokens: sec.isParentOverview ? 2048 : activeLevelBand.leafMaxOutputTokens,
          };
          if (supportsThinkingLevel(effectiveModel)) {
            secConfig.thinkingConfig = {
              thinkingLevel: ThinkingLevel.LOW,
            };
          }

          try {
            const secRes = await callGeminiWithFallback(sectionPrompt, secConfig);
            totalPromptTokens += secRes.usageMetadata?.promptTokenCount || Math.round(sec.body.length / 4);
            totalCandidatesTokens += secRes.usageMetadata?.candidatesTokenCount || 0;
            const finishReason = secRes.candidates?.[0]?.finishReason;
            const rawSecText = secRes.text || "";
            let secHtml = "";
            try {
              const secParsed = safeParseJson(rawSecText);
              secHtml = sanitizeGeneratedHtml(secParsed?.section_html || "");
            } catch (jsonErr) {
              secHtml = sanitizeGeneratedHtml(extractPartialJsonStringField(rawSecText, "section_html"));
              if (!secHtml) throw jsonErr;
            }

            if (sec.isParentOverview) {
              secHtml = keepParentOverviewIntroOnly(secHtml, sec.code, sec.title);
            } else {
              secHtml = await continueIncompleteSectionHtml({
                partialHtml: secHtml,
                sectionLabel: displayHeading,
                sourceTail: sec.body,
                finishReason,
              });

              // RULE 1 — Rolling Inline Auto-Audit per leaf section: >= 90% of proportional target (max 1 expansion retry)
              const inlineQaPass = runAutomatedQaGate(stripStrayNextSubStrandTransitions(secHtml));
              secHtml = inlineQaPass.cleanedHtml;
              const currentSecWords = countWords(secHtml);
              const required90Pct = Math.round(proportionalLeafTarget * 0.9);
              if (proportionalLeafTarget >= 280 && currentSecWords < required90Pct) {
                const expandPrompt = [
                  `INLINE AUTO-AUDIT EXPANSION for "${displayHeading}" (${hierarchy.grade || job.level} ${hierarchy.subject || job.subject}).`,
                  `Current draft has ${currentSecWords} words, below the 90% depth floor (${required90Pct} words).`,
                  `Expand ONLY thin/missing explanations, local Kenyan practical examples, step-by-step calculations, or comparison tables from the source notes below so the completed section reaches ${proportionalLeafTarget}–${Math.round(
                    proportionalLeafTarget * 1.2
                  )} words. Preserve existing accuracy and keep clean HTML.`,
                  `EXISTING_DRAFT:`,
                  secHtml,
                  `SOURCE_NOTES:`,
                  sec.body.slice(0, 18000),
                ].join("\n");
                try {
                  const expRes = await callGeminiWithFallback(expandPrompt, secConfig);
                  totalPromptTokens += expRes.usageMetadata?.promptTokenCount || 0;
                  totalCandidatesTokens += expRes.usageMetadata?.candidatesTokenCount || 0;
                  let expHtml = "";
                  try {
                    const expParsed = safeParseJson(expRes.text || "");
                    expHtml = sanitizeGeneratedHtml(expParsed?.section_html || "");
                  } catch {
                    expHtml = sanitizeGeneratedHtml(
                      extractPartialJsonStringField(expRes.text || "", "section_html")
                    );
                  }
                  if (expHtml) {
                    expHtml = await continueIncompleteSectionHtml({
                      partialHtml: expHtml,
                      sectionLabel: `${displayHeading} (Expanded)`,
                      sourceTail: sec.body,
                      finishReason: expRes.candidates?.[0]?.finishReason,
                    });
                    const postExpQa = runAutomatedQaGate(stripStrayNextSubStrandTransitions(expHtml));
                    if (countWords(postExpQa.cleanedHtml) > currentSecWords) {
                      secHtml = postExpQa.cleanedHtml;
                    }
                  }
                } catch {
                  // keep audited draft
                }
              }
            }

            if (secHtml) {
              sectionHtmlParts[sIdx] = secHtml;
              waveSucceeded++;
              succeededSectionsCount++;
              finalSubSections![sIdx] = {
                ...finalSubSections![sIdx],
                status: "done",
                wordCount: countWords(secHtml),
                error: undefined,
              };

              // Overlap Step 3 & Step 4: enqueue inline diagram anchors immediately without blocking next text wave
              if (canPrewarmDiagrams && !sec.isParentOverview) {
                const secAnchorMatches = Array.from(
                  secHtml.matchAll(
                    /\[\[\s*(?:FIG\s*:\s*([^\]|]+?)(?:\s*\|\s*Caption\s*:\s*[^\]]+?)?|((?:FIGURE|FIG|DIAGRAM|CHART|IMG)[A-Z0-9_.\-: ]*))\s*\]\]|\[(VISUAL_(?:TEMPLATE|IMG):\s*[^\]|]+(?:\|[^\]]*)?)\]/gi
                  )
                );
                for (const am of secAnchorMatches) {
                  const rawAnchor = (am[1] || am[2] || am[3] || "").trim();
                  const normAnchor = (am[3]
                    ? rawAnchor.replace(/\s+/g, " ")
                    : rawAnchor.replace(/\s+/g, "_")).toUpperCase();
                  if (!normAnchor || seenPrewarmAnchors.has(normAnchor)) continue;
                  if (typeof resolvedMaxDiagrams === "number" && seenPrewarmAnchors.size >= resolvedMaxDiagrams) {
                    break;
                  }
                  seenPrewarmAnchors.add(normAnchor);
                  const task = withPrewarmSlot(async () => {
                    try {
                      const generated = await generateDiagramForInlineAnchor({
                        sessionId: session.id,
                        anchorId: normAnchor,
                        heading: displayHeading,
                        sectionHtml: secHtml,
                        grade: hierarchy.grade || job.level,
                        subject: hierarchy.subject || job.subject,
                        strandTitle: canonicalStrand.canonicalLabel,
                        designTheme: resolvedTheme,
                        siteName: job.siteName,
                        siteLogoUrl: job.siteLogoUrl,
                        apiKey: customPaidApiKey,
                        modelName: effectiveModel,
                        allowAiRasterImages: true,
                      });
                      if (generated) {
                        prewarmedByAnchor.set(normAnchor, generated);
                      }
                    } catch {
                      // Step 4 will generate or fall back cleanly if needed
                    }
                  });
                  prewarmPromises.push(task);
                }
              }
            } else {
              throw new Error("Empty section HTML returned.");
            }
          } catch (secErr: any) {
            const errInfo = classifyGeminiApiError(secErr);
            if (errInfo.isRateLimit) {
              sawWaveRateLimit = true;
            }
            if (errInfo.hardAbort && !hardAbortMessage) {
              hardAbortMessage = errInfo.shortMessage;
            }
            console.warn(
              `[notesJobWorker] Section ${sec.code || sIdx + 1} generation warning:`,
              errInfo.shortMessage
            );
            const fallbackHtml = sec.isParentOverview
              ? `<h2>${escapeHtml(displayHeading)}</h2>\n<p>${escapeHtml(sec.body.replace(/\s+/g, " ").trim().slice(0, 320))}</p>`
              : `<h2>${escapeHtml(displayHeading)}</h2>\n<p>${sec.body
                  .replace(/</g, "&lt;")
                  .replace(/>/g, "&gt;")
                  .replace(/\n{2,}/g, "</p>\n<p>")
                  .replace(/\n/g, " ")}</p>`;
            sectionHtmlParts[sIdx] = fallbackHtml;
            finalSubSections![sIdx] = {
              ...finalSubSections![sIdx],
              status: "error",
              wordCount: countWords(fallbackHtml),
              error: errInfo.shortMessage,
            };
          }
        })
      );

      completedSoFar = waveEnd;
      if (waveSucceeded > 0) {
        consecutiveFailedWaves = 0;
      } else {
        consecutiveFailedWaves++;
      }

      const stopForConsecutiveFailures = !hardAbortMessage && consecutiveFailedWaves >= 2;
      if (stopForConsecutiveFailures) {
        hardAbortMessage =
          finalSubSections.find((s) => s.status === "error" && s.error)?.error ||
          "Stopped early after repeated section generation failures.";
      }

      if (hardAbortMessage) {
        // Fill remaining unattempted sections cleanly with source fallback so Resume Failed Sections can pick them up
        for (let rIdx = waveEnd; rIdx < numberedSections.length; rIdx++) {
          const sec = numberedSections[rIdx];
          const displayHeading = sec.code ? `${sec.code} ${sec.title}` : sec.title;
          if (!sectionHtmlParts[rIdx]) {
            sectionHtmlParts[rIdx] = sec.isParentOverview
              ? `<h2>${escapeHtml(displayHeading)}</h2>\n<p>${escapeHtml(sec.body.replace(/\s+/g, " ").trim().slice(0, 320))}</p>`
              : `<h2>${escapeHtml(displayHeading)}</h2>\n<p>${sec.body
                  .replace(/</g, "&lt;")
                  .replace(/>/g, "&gt;")
                  .replace(/\n{2,}/g, "</p>\n<p>")
                  .replace(/\n/g, " ")}</p>`;
          }
          if (finalSubSections[rIdx].status === "processing") {
            finalSubSections[rIdx] = { ...finalSubSections[rIdx], status: "pending" };
          }
        }
        onProgress?.({
          currentStage: "generating",
          currentStageLabel: `Paused: ${hardAbortMessage}`,
          subSections: finalSubSections.map((x) => ({ ...x })),
          completedSectionsCount: succeededSectionsCount,
          totalSectionsCount: numberedSections.length,
          promptTokens: totalPromptTokens,
          candidatesTokens: totalCandidatesTokens,
        });
        break;
      }

      onProgress?.({
        currentStage: "generating",
        currentStageLabel: `3. Completed ${completedSoFar} of ${numberedSections.length} sections (${waveHeadings})`,
        subSections: finalSubSections.map((x) => ({ ...x })),
        completedSectionsCount: completedSoFar,
        totalSectionsCount: numberedSections.length,
        promptTokens: totalPromptTokens,
        candidatesTokens: totalCandidatesTokens,
      });

      if (waveEnd < numberedSections.length) {
        await sleep(sawWaveRateLimit ? 4200 : 2200);
      }
    }

    if (hardAbortMessage) {
      unitHardAbort = true;
    }
    if (succeededSectionsCount === 0 && hardAbortMessage) {
      throw new Error(hardAbortMessage);
    }

    rawHtml = sectionHtmlParts.filter(Boolean).join("\n\n").trim();

    if (!hardAbortMessage) {
      // Generate crisp metadata + DISTINCT FAQs (strictly non-overlapping with body Self-Check/Assessment)
      const metaPrompt = [
        `Create SEO metadata and 4–5 DISTINCT Frequently Asked Questions (FAQs) for this ${hierarchy.grade || job.level} ${hierarchy.subject || job.subject} lesson.`,
        `LESSON_TITLE: ${stripDuplicateNumberingPrefix(unit.title)}`,
        `SECTIONS_COVERED: ${numberedSections.map((s) => (s.code ? `${s.code} ${s.title}` : s.title)).join(" | ")}`,
        `IMPORTANT: Write FAQs answering common student/teacher study questions. Do NOT copy or repeat questions from the lesson's Self-Check or Competency-Based Assessment section!`,
        `LESSON_EXCERPT:`,
        rawHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 2200),
      ].join("\n");

      const metaConfig: any = {
        responseMimeType: "application/json",
        responseSchema: NOTES_META_FAQ_SCHEMA,
        maxOutputTokens: 4096,
      };
      // Two-Tier Optimization: route FAQs & SEO metadata extraction to Fast Tier
      const fastMetaModel = selectTwoTierGeminiModel({
        role: "fast_utility",
        modelMode: job.modelMode,
      }).model;
      try {
        const { response: metaRes, keyTier: metaTier } = await generateContentWithWaterfall({
          model: fastMetaModel,
          contents: metaPrompt,
          config: metaConfig,
          customPaidApiKey,
        });
        recordKeyTier(metaTier);
        totalPromptTokens += metaRes.usageMetadata?.promptTokenCount || 0;
        totalCandidatesTokens += metaRes.usageMetadata?.candidatesTokenCount || 0;
        parsed = safeParseJson(metaRes.text || "") || {};
      } catch {
        try {
          const metaResFallback = await callGeminiWithFallback(metaPrompt, metaConfig);
          totalPromptTokens += metaResFallback.usageMetadata?.promptTokenCount || 0;
          totalCandidatesTokens += metaResFallback.usageMetadata?.candidatesTokenCount || 0;
          parsed = safeParseJson(metaResFallback.text || "") || {};
        } catch {
          parsed = {};
        }
      }
    } else {
      parsed = {};
    }
  } else {
    onProgress?.({
      currentStage: "generating",
      currentStageLabel: `3. Generating lesson: "${stripDuplicateNumberingPrefix(unit.title)}"`,
      completedSectionsCount: 0,
      totalSectionsCount: Math.max(1, sourceOutlineChecklist.length),
    });

    const response = await callGeminiWithFallback(userPrompt, config);
    const text = response.text || "";
    const firstFinish = response.candidates?.[0]?.finishReason;
    if (!text.trim()) {
      throw new Error("Empty response received from Gemini for this sub-strand.");
    }

    try {
      parsed = safeParseJson(text);
      rawHtml = sanitizeGeneratedHtml(parsed?.content_html || "");
    } catch (jsonErr) {
      rawHtml = sanitizeGeneratedHtml(extractPartialJsonStringField(text, "content_html"));
      parsed = {};
      if (!rawHtml) throw jsonErr;
    }

    if (!rawHtml) {
      throw new Error("Generated content_html was empty.");
    }

    rawHtml = await continueIncompleteSectionHtml({
      partialHtml: rawHtml,
      sectionLabel: stripDuplicateNumberingPrefix(unit.title),
      sourceTail: sourceBody,
      finishReason: firstFinish,
    });

    totalPromptTokens = response.usageMetadata?.promptTokenCount || unit.estimatedInputTokens;
    totalCandidatesTokens =
      response.usageMetadata?.candidatesTokenCount || Math.round(countWords(rawHtml) * 1.4);

    // Completeness guard for non-chunked lessons >= 800 words
    const minExpectedWords = Math.min(2200, Math.round(unit.sourceWordCount * 0.45));
    const initialWords = countWords(rawHtml);
    if (!isOverviewHub && unit.sourceWordCount >= 800 && initialWords < minExpectedWords) {
      const expansionPrompt = [
        userPrompt,
        "",
        `CRITICAL EXPANSION REQUIRED (PREVIOUS OUTPUT WAS TOO SHORT: ${initialWords} WORDS):`,
        `Deliver FULL textbook depth covering at least ${Math.max(
          minExpectedWords,
          Math.round(unit.sourceWordCount * 0.75)
        )} words with Known → Unknown, Simplest → Complex. ${buildWorkedExamplesPolicyText(activeGenSettings.workedExamplesMode)}`,
        `HEADING DEPTH CAP: Keep headings strictly to <h2> (sub-strand X.Y) and <h3> (micro-lesson X.Y.Z). Do NOT create <h4> or X.Y.Z.1 sub-sub-headings.`,
      ].join("\n");
      didLeafExpansion = true;
      try {
        const retryResponse = await callGeminiWithFallback(expansionPrompt, config);
        totalPromptTokens += retryResponse.usageMetadata?.promptTokenCount || 0;
        totalCandidatesTokens += retryResponse.usageMetadata?.candidatesTokenCount || 0;
        const retryFinish = retryResponse.candidates?.[0]?.finishReason;
        const retryText = retryResponse.text || "";
        let retryParsed: any = {};
        let retryHtml = "";
        try {
          retryParsed = safeParseJson(retryText);
          retryHtml = sanitizeGeneratedHtml(retryParsed?.content_html || "");
        } catch {
          retryHtml = sanitizeGeneratedHtml(extractPartialJsonStringField(retryText, "content_html"));
        }
        if (retryHtml) {
          retryHtml = await continueIncompleteSectionHtml({
            partialHtml: retryHtml,
            sectionLabel: stripDuplicateNumberingPrefix(unit.title),
            sourceTail: sourceBody,
            finishReason: retryFinish,
          });
        }
        if (retryHtml && countWords(retryHtml) > initialWords) {
          parsed = retryParsed;
          rawHtml = retryHtml;
        }
      } catch (retryErr: any) {
        console.warn("[notesJobWorker] Expansion retry skipped:", retryErr?.message || retryErr);
      }
    }
  }

  // Enforce level-band minimum word budget (e.g., Senior School < 1,800 words = 60% of 3,000 minimum)
  // via at most 1 focused expansion call while keeping existing content intact & obeying HEADING DEPTH CAP.
  const unitLevelBand = getLevelBandProfile(hierarchy.grade || job.level);
  const unitBandMinWords = parseMinTargetWords(unitLevelBand.targetSubStrandWords);
  const unitSixtyPctFloor = Math.round(unitBandMinWords * 0.6);
  if (!isOverviewHub && !unit.isFrontMatter && !unitHardAbort && !didLeafExpansion && unitSixtyPctFloor > 0) {
    const currentLeafWords = countWords(rawHtml);
    if (currentLeafWords < unitSixtyPctFloor) {
      didLeafExpansion = true;
      const expandLeafPrompt = [
        `FOCUSED WORD-BUDGET EXPANSION for ${hierarchy.grade || job.level} ${hierarchy.subject || job.subject} — ${canonicalStrand.canonicalLabel} (${stripDuplicateNumberingPrefix(unit.title)}).`,
        `Current draft has ${currentLeafWords} plain-text words, which is below the 60% minimum floor (${unitSixtyPctFloor} words) for ${unitLevelBand.label} (target ${unitLevelBand.targetSubStrandWords} words).`,
        `INSTRUCTIONS:`,
        `1. Keep ALL existing accurate content intact; expand thin <h3> micro-lessons with fuller explanations, authentic Kenyan context examples, structured comparison tables, Worked Examples / practical drills, and pathway-appropriate callout boxes.`,
        `2. ${getPathwayCalloutGuidance(getPathwayProfile(hierarchy.subject || job.subject).pathway)}`,
        `3. HEADING DEPTH CAP: Keep headings strictly to <h2> (sub-strand X.Y) and <h3> (micro-lesson X.Y.Z). Do NOT create <h4> sections or numbered sub-sub-headings (X.Y.Z.1).`,
        `4. Output clean HTML inside {"section_html": "..."}. Use Kenyan/British spellings and semantic <sub>/<sup> units.`,
        `EXISTING_DRAFT:`,
        rawHtml,
        `SOURCE_NOTES:`,
        sourceBody.slice(0, 18000),
      ].join("\n");
      try {
        const expLeafConfig: any = {
          systemInstruction: systemInstructionText,
          responseMimeType: "application/json",
          responseSchema: NOTES_SECTION_RESPONSE_SCHEMA,
          maxOutputTokens: Math.max(12288, unitLevelBand.leafMaxOutputTokens),
        };
        if (supportsThinkingLevel(effectiveModel)) {
          expLeafConfig.thinkingConfig = {
            thinkingLevel: ThinkingLevel.LOW,
          };
        }
        const expLeafRes = await callGeminiWithFallback(expandLeafPrompt, expLeafConfig);
        totalPromptTokens += expLeafRes.usageMetadata?.promptTokenCount || 0;
        totalCandidatesTokens += expLeafRes.usageMetadata?.candidatesTokenCount || 0;
        let expLeafHtml = "";
        try {
          const expLeafParsed = safeParseJson(expLeafRes.text || "");
          expLeafHtml = sanitizeGeneratedHtml(expLeafParsed?.section_html || "");
        } catch {
          expLeafHtml = sanitizeGeneratedHtml(
            extractPartialJsonStringField(expLeafRes.text || "", "section_html")
          );
        }
        if (expLeafHtml) {
          expLeafHtml = await continueIncompleteSectionHtml({
            partialHtml: expLeafHtml,
            sectionLabel: `${stripDuplicateNumberingPrefix(unit.title)} (Word-Budget Expansion)`,
            sourceTail: sourceBody,
            finishReason: expLeafRes.candidates?.[0]?.finishReason,
          });
          if (countWords(expLeafHtml) > currentLeafWords) {
            rawHtml = expLeafHtml;
          }
        }
      } catch (leafExpErr: any) {
        console.warn("[notesJobWorker] Word-budget expansion skipped:", leafExpErr?.message || leafExpErr);
      }
    }
  }

  // Guarantee End-of-Strand Consolidation on the final unit of EVERY unique strandCode
  // (STEM, Business, Languages, Social Sciences/IRE/CRE, Arts/Sports) — skip duplicates if already complete.
  if (!isOverviewHub && !unit.isFrontMatter && !unitHardAbort) {
    const sameStrandUnits = activeUnits
      .filter((u) => !u.isFrontMatter && u.subStrandCode !== "0.0")
      .filter((u) => normalizeCanonicalStrand(u.strandCode, u.strandTitle).strandCode === canonicalStrand.strandCode)
      .sort((a, b) => (a.menuOrder ?? a.index) - (b.menuOrder ?? b.index));
    const isFinalUnitInStrand =
      sameStrandUnits.length === 0 || sameStrandUnits[sameStrandUnits.length - 1].id === unit.id;

    const alreadyCompletedStrand = completedConsolidationStrands?.has(canonicalStrand.strandCode) ?? false;
    if (isFinalUnitInStrand && !alreadyCompletedStrand) {
      const siblingStrandHtml = (job.results || [])
        .filter((r) => r.unitId !== unit.id && r.status === "done" && r.contentHtml)
        .filter((r) => normalizeCanonicalStrand(r.strandCode, r.strandTitle).strandCode === canonicalStrand.strandCode)
        .map((r) => String(r.contentHtml || ""))
        .join("\n");
      const strandConsolidation = detectConsolidationSections(`${siblingStrandHtml}\n${rawHtml}`);
      if (strandConsolidation.missingCount >= 1) {
        const activePathway = getPathwayProfile(hierarchy.subject || job.subject).pathway;
        const bankLabel = getPathwayConsolidationBankLabel(activePathway);
        const capstonePrompt = [
          `Generate the closing End-of-Strand Consolidation revision sections for ${hierarchy.grade || job.level} ${hierarchy.subject || job.subject} (${canonicalStrand.canonicalLabel} — ${stripDuplicateNumberingPrefix(unit.title)}).`,
          `Target consolidation depth: ${unitLevelBand.targetConsolidationWords} words total for ${unitLevelBand.label}.`,
          `Include ONLY the missing sections requested below with crisp headings, Kenyan/British spelling, semantic <sub>/<sup> units, and complete marking points:`,
          !strandConsolidation.hasSummary
            ? `- <h2>End-of-Strand Summary</h2> (concise Summary Table of core concepts + ${bankLabel})`
            : "",
          !strandConsolidation.hasGlossary
            ? `- <h2>Glossary of Key Terms</h2> (10–20 essential terms with crisp textbook definitions in a table or list)`
            : "",
          !strandConsolidation.hasMixedExam
            ? `- <h2>Mixed Practice Questions${activeGenSettings.includeAnswerKey === false ? "" : " &amp; Complete Answer Key"}</h2> — ${buildAssessmentPolicyText(
                activeGenSettings.assessmentTasksMode,
                activeGenSettings.assessmentTasksCount,
                activeGenSettings.includeAnswerKey !== false
              )}`
            : "",
          !strandConsolidation.hasChecklist
            ? `- <h2>Independent Self-Assessment Checklist</h2> ("I can..." self-evaluation checklist covering all sub-sections)`
            : "",
          `Do NOT repeat questions from earlier Self-Check sections. Output clean HTML inside {"section_html": "..."}.`,
          `TOPICS COVERED:`,
          rawHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 3500),
        ]
          .filter(Boolean)
          .join("\n");
        try {
          const capConfig: any = {
            systemInstruction: systemInstructionText,
            responseMimeType: "application/json",
            responseSchema: NOTES_SECTION_RESPONSE_SCHEMA,
            maxOutputTokens: 16384,
          };
          const capRes = await callGeminiWithFallback(capstonePrompt, capConfig);
          totalPromptTokens += capRes.usageMetadata?.promptTokenCount || 0;
          totalCandidatesTokens += capRes.usageMetadata?.candidatesTokenCount || 0;
          let capHtml = "";
          try {
            const capParsed = safeParseJson(capRes.text || "");
            capHtml = sanitizeGeneratedHtml(capParsed?.section_html || "");
          } catch {
            capHtml = sanitizeGeneratedHtml(extractPartialJsonStringField(capRes.text || "", "section_html"));
          }
          if (capHtml) {
            capHtml = await continueIncompleteSectionHtml({
              partialHtml: capHtml,
              sectionLabel: `${canonicalStrand.canonicalLabel} Closing Revision`,
              sourceTail: sourceBody,
              finishReason: capRes.candidates?.[0]?.finishReason,
            });
            rawHtml = `${rawHtml}\n\n${capHtml}`.trim();
          }
        } catch (capErr: any) {
          console.warn("[notesJobWorker] Capstone closing sections warning:", capErr?.message || capErr);
        }
      }
      const postCapstoneCheck = detectConsolidationSections(`${siblingStrandHtml}\n${rawHtml}`);
      if (postCapstoneCheck.missingCount === 0) {
        completedConsolidationStrands?.add(canonicalStrand.strandCode);
      }
    }
  }

  rawHtml = stripStrayNextSubStrandTransitions(rawHtml);
  rawHtml = renumberWorkedExamplesBySubStrand(rawHtml);
  const preVisualQa = runAutomatedQaGate(rawHtml);
  rawHtml = preVisualQa.cleanedHtml;

  // Strictly deduplicate FAQ entries against any Assessment / Self-Check questions in body HTML
  const rawFaqs: FaqItem[] = Array.isArray(parsed?.faqs)
    ? parsed.faqs
        .filter((f: any) => f?.question && f?.answer)
        .map((f: any) => ({ question: String(f.question).trim(), answer: String(f.answer).trim() }))
    : [];
  const faqs = filterDuplicateFaqs(rawFaqs, rawHtml);

  onProgress?.({
    currentStage: "diagrams_docx",
    currentStageLabel: `4. Building diagrams & .DOCX assets for "${stripDuplicateNumberingPrefix(unit.title)}"...`,
    subSections: finalSubSections ? finalSubSections.map((x) => ({ ...x })) : undefined,
    completedSectionsCount: finalSubSections?.length,
    totalSectionsCount: finalSubSections?.length,
    promptTokens: totalPromptTokens,
    candidatesTokens: totalCandidatesTokens,
  });

  let workingHtml = rawHtml;
  let resolvedPlacements: NotesMediaPlacement[] = [];
  let featuredImageUrl: string | null = null;

  if (visualMode === "extracted" || visualMode === "hybrid") {
    const mediaProcessed = finalizeMediaForUnit({
      sessionId: session.id,
      unit,
      unitMedia,
      parsedPlacements: Array.isArray(parsed?.media_placements) ? parsed.media_placements : [],
      rawHtml: workingHtml,
      level: hierarchy.grade || job.level,
      subject: hierarchy.subject || job.subject,
    });
    workingHtml = mediaProcessed.html;
    resolvedPlacements = mediaProcessed.placements;
    featuredImageUrl = mediaProcessed.featuredImageUrl;
  }

  let dryRunDiagrams: DryRunDiagramProposal[] | undefined = undefined;

  const visualBudgetPlan = computeVisualBudgetPlan({
    unitTitle: String(parsed?.post_h1 || unit.title || "Curriculum Lesson"),
    contentHtml: workingHtml,
    ...(typeof resolvedMaxDiagrams === "number" ? { maxDiagrams: resolvedMaxDiagrams } : {}),
    imageDistributionMode: activeGenSettings.imageDistributionMode,
    sourceMedia: unitMedia,
  });

  // Support Dry-Run Diagram Planner ($0.00 preview & library match check before spending credits)
  if ((visualMode === "original_svg" || visualMode === "hybrid") && resolvedMaxDiagrams !== 0) {
    if (activeGenSettings.dryRunDiagrams && !isOverviewHub) {
      dryRunDiagrams = proposeDryRunDiagrams({
        unitTitle: String(parsed?.post_h1 || unit.title || "Curriculum Lesson"),
        grade: hierarchy.grade || job.level,
        subject: hierarchy.subject || job.subject,
        contentHtml: workingHtml,
        ...(typeof resolvedMaxDiagrams === "number" ? { maxDiagrams: resolvedMaxDiagrams } : {}),
        imageDistributionMode: activeGenSettings.imageDistributionMode,
        sourceMedia: unitMedia,
      });
    } else {
      try {
        if (prewarmPromises.length > 0) {
          await Promise.allSettled(prewarmPromises);
        }
        const originalDiagrams = await generateOriginalSvgDiagrams({
          sessionId: session.id,
          unitTitle: String(parsed?.post_h1 || unit.title || "Curriculum Lesson"),
          grade: hierarchy.grade || job.level,
          subject: hierarchy.subject || job.subject,
          strandTitle: canonicalStrand.canonicalLabel,
          contentHtml: workingHtml,
          designTheme: resolvedTheme,
          siteName: job.siteName,
          siteLogoUrl: job.siteLogoUrl,
          apiKey: customPaidApiKey,
          ...(typeof resolvedMaxDiagrams === "number" ? { maxDiagrams: resolvedMaxDiagrams } : {}),
          imageDistributionMode: activeGenSettings.imageDistributionMode,
          modelName: effectiveModel,
          sourceMedia: unitMedia,
          prewarmedByAnchor,
        });
        if (originalDiagrams.length > 0) {
          // Structured DIAGRAM_SPEC + lightweight Gemini Flash Vision QA Gate (at most 1 retry per diagram)
          const verifiedDiagrams: GeneratedOriginalDiagram[] = [];
          const activeSubject = hierarchy.subject || job.subject;
          for (const d of originalDiagrams) {
            const diagramLabelText = [d.placement.title, d.placement.caption, d.placement.altText]
              .filter(Boolean)
              .join(" ");
            const initialMismatch = findCrossSubjectDiagramMismatch(diagramLabelText, activeSubject);
            const fallbackTitle = String(parsed?.post_h1 || unit.title || "Curriculum Lesson");
            const safeSpecTitle = initialMismatch ? fallbackTitle : d.placement.title || d.placement.caption || unit.title;
            const spec = buildDiagramSpecForAnchor({
              anchorId: d.placement.mediaId || "FIG",
              title: safeSpecTitle,
              heading: fallbackTitle,
              sectionHtml: workingHtml,
              subject: activeSubject,
            });
            const qaCheck = await validateGeneratedDiagramWithVision({
              diagram: d,
              spec,
              subject: activeSubject,
              sessionId: session.id,
              apiKey: customPaidApiKey,
            });
            if (!qaCheck.passed && qaCheck.fixes.length > 0) {
              try {
                const retryPrompt = [
                  `Regenerate this diagram applying ALL QA fixes strictly:`,
                  `DIAGRAM_SPEC: ${JSON.stringify(spec)}`,
                  `REQUIRED_FIXES: ${qaCheck.fixes.map((f, idx) => `${idx + 1}. ${f}`).join(" ")}`,
                  `Ensure arrow directions match real process/science logic (e.g., air resistance during upward ascent points downward), legible spelling, unique legend entries, and strict relevance to ${activeSubject}.`,
                ].join("\n");
                const retried = await generateSingleCustomDiagram({
                  sessionId: session.id,
                  grade: hierarchy.grade || job.level,
                  subject: activeSubject,
                  sectionHeading: fallbackTitle,
                  title: spec.title,
                  diagramType: spec.type,
                  imagePrompt: retryPrompt,
                  steps: [],
                  keyPoint: "",
                  designTheme: resolvedTheme,
                  siteName: job.siteName,
                  siteLogoUrl: job.siteLogoUrl,
                  apiKey: customPaidApiKey,
                  anchorId: d.placement.mediaId,
                });
                const retryLabelText = [retried.placement.title, retried.placement.caption, retried.placement.altText]
                  .filter(Boolean)
                  .join(" ");
                const retryMismatch = findCrossSubjectDiagramMismatch(retryLabelText, activeSubject);
                if (retryMismatch) {
                  console.warn(
                    `[notesJobWorker] Skipping cross-subject mismatched diagram after retry (${retryMismatch.domain}: "${retryMismatch.matchedTerm}") for ${activeSubject}.`
                  );
                  continue;
                }
                verifiedDiagrams.push(retried);
                continue;
              } catch (retryDiagErr: any) {
                if (initialMismatch) {
                  console.warn(
                    `[notesJobWorker] Skipping cross-subject mismatched diagram (${initialMismatch.domain}: "${initialMismatch.matchedTerm}") for ${activeSubject}; retry failed:`,
                    retryDiagErr?.message || retryDiagErr
                  );
                  continue;
                }
                console.warn("[notesJobWorker] Diagram Vision QA retry failed, keeping original:", retryDiagErr?.message || retryDiagErr);
              }
            } else if (initialMismatch) {
              console.warn(
                `[notesJobWorker] Skipping cross-subject mismatched diagram (${initialMismatch.domain}: "${initialMismatch.matchedTerm}") for ${activeSubject}.`
              );
              continue;
            }
            verifiedDiagrams.push(d);
          }

          if (verifiedDiagrams.length > 0) {
            workingHtml = injectOriginalDiagramsIntoHtml({
              contentHtml: workingHtml,
              diagrams: verifiedDiagrams,
              replaceExisting: visualMode === "original_svg",
            });
            const newPlacements = verifiedDiagrams.map((d) => d.placement);
            resolvedPlacements =
              visualMode === "original_svg"
                ? newPlacements
                : [...newPlacements, ...resolvedPlacements];
            if (!featuredImageUrl && newPlacements[0]) {
              featuredImageUrl = newPlacements[0].pngUrl || newPlacements[0].url;
            }
          }
        }
      } catch (diagErr: any) {
        console.warn("[notesJobWorker] Original diagram generation skipped:", diagErr?.message || diagErr);
      }
    }
  }

  // Always strip any remaining unreplaced [[FIG:...]] / [[DIAGRAM_...]] / [[FIGURE_...]] placeholders and verify zero duplicates
  if (!dryRunDiagrams) {
    workingHtml = stripUnreplacedFigureAnchors(workingHtml);
  }

  const hubStructuredHtml = isOverviewHub
    ? ensureOverviewHubStructure({
        html: workingHtml,
        unit,
        activeUnits,
        destination,
        urlBasePrefix: job.urlBasePrefix,
        seriesParentSlugFallback,
        grade: hierarchy.grade || job.level,
        subject: hierarchy.subject || job.subject,
        parsedUnitSummaries: Array.isArray(parsed?.unit_summaries) ? parsed.unit_summaries : [],
        faqs,
      })
    : workingHtml;

  let finalHtml = ensureNavigationFooter({
    html: hubStructuredHtml,
    unit,
    activeUnits,
    destination,
    urlBasePrefix: job.urlBasePrefix,
    seriesParentSlugFallback,
    publisher,
    siteName: job.siteName,
  });

  const postQa = runAutomatedQaGate(finalHtml);
  finalHtml = postQa.cleanedHtml;
  const combinedQaWarnings = Array.from(new Set([...preVisualQa.warnings, ...postQa.warnings]));

  const rawParsedTitle = stripDuplicateNumberingPrefix(String(parsed?.post_h1 || "").trim());
  const cleanUnitTitle = stripDuplicateNumberingPrefix(unit.title);
  const rawDisplayTitle = isOverviewHub
    ? canonicalHubHeading
    : rawParsedTitle || formatDisplayUnitTitle(hierarchy.grade, hierarchy.subject, cleanUnitTitle);
  const title = dedupeLeadGradeSubjectTitle(hierarchy.grade, hierarchy.subject, rawDisplayTitle);
  const seoTitle = stripDuplicateNumberingPrefix(String(parsed?.seo_title || title).trim()).slice(0, 65);
  const urlSlug = unit.slug; // Keep deterministic interlinked slug canonical
  const metaDescription = String(parsed?.meta_description || "").trim();

  // Preserve strict canonical taxonomy chain on the generated unit
  const primaryCategory = hierarchy.subject || String(parsed?.primary_category || `${job.level} ${job.subject}`).trim();
  const secondaryCategories = hierarchyChainNames.filter((n) => n !== primaryCategory);
  const tags = Array.isArray(parsed?.tags)
    ? parsed.tags.map((t: any) => String(t).trim()).filter(Boolean).slice(0, 8)
    : [hierarchy.grade, hierarchy.subject, unit.title];
  const seoKeywords = Array.isArray(parsed?.seo_keywords)
    ? parsed.seo_keywords.map((k: any) => String(k).trim()).filter(Boolean).slice(0, 10)
    : tags;

  const baseUnitResult: NotesGenerationUnitResult = {
    unitId: unit.id,
    index: unit.index,
    strandCode: canonicalStrand.strandCode,
    strandTitle: canonicalStrand.strandTitle,
    canonicalStrandTitle: canonicalStrand.canonicalLabel,
    subStrandCode: unit.subStrandCode,
    title,
    slug: urlSlug,
    menuOrder,
    hierarchyChain: hierarchyChainNames,
    destinationType: destination.type,
    wpPostEndpoint: endpoints.restBase,
    status: "done",
    wordCount: countWords(finalHtml),
    sourceWordCount: unit.sourceWordCount,
    ...(targetDepthWords > 0 ? { targetWordCount: targetDepthWords } : {}),
    visualBudgetSummary: visualBudgetPlan.summary,
    promptTokens: totalPromptTokens,
    candidatesTokens: totalCandidatesTokens,
    mediaCount: resolvedPlacements.length,
    seoScore: normalizeContentScores(parsed?.scores).seo,
    primaryCategory,
    secondaryCategories,
    tags,
    seoKeywords,
    seoTitle,
    metaDescription,
    excerpt: metaDescription,
    contentHtml: finalHtml,
    featuredImageUrl,
    faqs,
    mediaPlacements: resolvedPlacements,
    ...(dryRunDiagrams ? { dryRunDiagrams } : {}),
    internalLinksUsed: Array.isArray(parsed?.internal_links_used)
      ? parsed.internal_links_used.map((l: any) => String(l))
      : [],
    flaggedNotes: Array.isArray(parsed?.skipped_or_flagged_notes)
      ? parsed.skipped_or_flagged_notes.map((n: any) => String(n))
      : [],
    scores: normalizeContentScores(parsed?.scores),
    ...(finalSubSections ? { subSections: finalSubSections } : {}),
    completedSectionsCount: finalSubSections?.length,
    totalSectionsCount: finalSubSections?.length,
    currentStageLabel: "Ready",
    ...(combinedQaWarnings.length > 0 ? { qaWarnings: combinedQaWarnings } : {}),
    completedAt: Date.now(),
  };

  // Build Master JSON (Single Source of Truth) & run Local Preflight Linter ($0.00)
  let masterDoc = buildMasterDocFromUnit({
    unit: baseUnitResult,
    level: hierarchy.grade || job.level,
    subject: hierarchy.subject || job.subject,
    siteName: job.siteName || "Teacher.co.ke",
  });
  let lintReport = runLocalPreflightLinter({ unit: baseUnitResult, masterDoc });
  if ((lintReport.errorCount > 0 || lintReport.warningCount > 0) && !dryRunDiagrams) {
    try {
      const hasTruncationError = lintReport.issues.some((i) => i.category === "truncation");
      const repaired = await repairPreflightIssues({
        masterDoc,
        unit: baseUnitResult,
        // Spend 0 LLM tokens when only deterministic formatting/metadata fixes are needed
        apiKey: hasTruncationError ? customPaidApiKey : undefined,
        userId: job.userId,
        modelMode: job.modelMode,
      });
      masterDoc = repaired.masterDoc;
      lintReport = repaired.lintReport;
      finalHtml = repaired.html;
    } catch (lintErr) {
      console.warn("[notesJobWorker] Auto preflight repair notice:", lintErr);
    }
  }

  baseUnitResult.masterDoc = masterDoc;
  baseUnitResult.lintReport = lintReport;
  baseUnitResult.contentHtml = finalHtml;
  baseUnitResult.wordCount = countWords(finalHtml);

  const resolvedUnitKeyTier: GeminiKeyTier | undefined = usedPaidKeyInUnit
    ? "PAID"
    : usedFreeKeyInUnit
      ? "FREE"
      : undefined;
  const ledgerEntry = recordServerAiUsage({
    userId: job.userId,
    model: effectiveModel,
    taskType: "article_long",
    source: "notes_worker",
    promptTokens: totalPromptTokens,
    candidatesTokens: totalCandidatesTokens,
    hasCustomKey,
    ...(resolvedUnitKeyTier ? { apiKeyTier: resolvedUnitKeyTier } : {}),
  });

  return {
    billedCostUsd: ledgerEntry.estimatedCost,
    unitResult: baseUnitResult,
  };
}

function kickPendingNotesJobsQueue(): void {
  if (activeNotesWorkers.size >= MAX_CONCURRENT_BOOK_JOBS) return;
  const jobs = readNotesJobsStore();
  const pending = jobs
    .filter(
      (j) =>
        !j.cancelled &&
        j.status === "pending" &&
        !activeNotesWorkers.has(j.id)
    )
    .sort((a, b) => a.createdAt - b.createdAt);

  for (const nextJob of pending) {
    if (activeNotesWorkers.size >= MAX_CONCURRENT_BOOK_JOBS) break;
    setImmediate(() => {
      processNotesJob(nextJob.id).catch((e) => console.error("[NotesJobWorker] Queue dispatch error:", e));
    });
  }
}

async function processNotesJob(jobId: string): Promise<void> {
  if (activeNotesWorkers.has(jobId)) return;
  activeNotesWorkers.add(jobId);

  try {
    const initialSnap = await mutateNotesJobsStore((jobs) => {
      const idx = jobs.findIndex((j) => j.id === jobId);
      if (idx === -1) return null;
      const job = jobs[idx];
      if (job.status === "completed" || job.status === "cancelled" || job.cancelled) return null;
      jobs[idx] = {
        ...job,
        status: "processing",
        updatedAt: Date.now(),
      };
      return jobs[idx];
    });
    if (!initialSnap) return;

    const session = loadStoredSession(initialSnap.sessionId);
    if (!session) {
      await mutateNotesJobsStore((jobs) => {
        const idx = jobs.findIndex((j) => j.id === jobId);
        if (idx !== -1) {
          jobs[idx] = {
            ...jobs[idx],
            status: "failed",
            error: "Extracted curriculum session no longer exists on server.",
            updatedAt: Date.now(),
          };
        }
      });
      return;
    }

    const activeUnits = session.units.filter((u) => u.selected);
    const completedConsolidationStrands = new Set<string>();
    // Seed strands that already completed all 4 consolidation sections on prior runs
    const existingHtmlByStrand = new Map<string, string>();
    for (const r of initialSnap.results) {
      if (r.status === "done" && r.contentHtml) {
        const sCode = normalizeCanonicalStrand(r.strandCode, r.strandTitle).strandCode;
        existingHtmlByStrand.set(sCode, `${existingHtmlByStrand.get(sCode) || ""}\n${r.contentHtml}`);
      }
    }
    for (const [sCode, combinedHtml] of existingHtmlByStrand.entries()) {
      if (detectConsolidationSections(combinedHtml).missingCount === 0) {
        completedConsolidationStrands.add(sCode);
      }
    }

    const pendingIndices = initialSnap.results
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => r.status !== "done" && r.status !== "skipped")
      .map(({ i }) => i);

    let queueCursor = 0;
    const workerPoolSize = Math.max(1, Math.min(UNIT_CONCURRENCY, pendingIndices.length));

    await Promise.all(
      Array.from({ length: workerPoolSize }, async (_w, workerIdx) => {
        if (workerIdx > 0) {
          await new Promise((r) => setTimeout(r, workerIdx * 350));
        }
        while (queueCursor < pendingIndices.length) {
          const i = pendingIndices[queueCursor++];
          const preCheck = readNotesJobsStore().find((j) => j.id === jobId);
          if (!preCheck || preCheck.cancelled || preCheck.status === "cancelled") {
            return;
          }

          const item = preCheck.results[i];
          if (!item || item.status === "done" || item.status === "skipped") continue;

          const unit = session.units.find((u) => u.id === item.unitId);
          if (!unit) {
            await mutateNotesJobsStore((jobs) => {
              const idx = jobs.findIndex((j) => j.id === jobId);
              if (idx === -1) return;
              jobs[idx].results[i] = { ...jobs[idx].results[i], status: "error", error: "Unit missing from session." };
              jobs[idx].updatedAt = Date.now();
            });
            continue;
          }

          await mutateNotesJobsStore((jobs) => {
            const idx = jobs.findIndex((j) => j.id === jobId);
            if (idx === -1) return;
            jobs[idx].currentUnitIndex = i;
            jobs[idx].currentStage = "generating";
            jobs[idx].currentStageLabel = `Parallel stream: generating ${Math.min(
              pendingIndices.length,
              UNIT_CONCURRENCY
            )} strand(s) concurrently — "${stripDuplicateNumberingPrefix(unit.title)}"...`;
            jobs[idx].results[i] = { ...jobs[idx].results[i], status: "processing", error: undefined };
            jobs[idx].updatedAt = Date.now();
          });

          try {
            const jobSnap = readNotesJobsStore().find((j) => j.id === jobId) || preCheck;
            const { unitResult, billedCostUsd } = await generateSingleNotesUnit({
              job: jobSnap,
              session,
              unit,
              activeUnits,
              completedConsolidationStrands,
              onProgress: (upd) => {
                mutateNotesJobsStore(
                  (liveJobs) => {
                    const liveIdx = liveJobs.findIndex((j) => j.id === jobId);
                    if (liveIdx === -1) return;
                    const lj = liveJobs[liveIdx];
                    const settledUnits = lj.results.filter(
                      (r, rIdx) => rIdx !== i && (r.status === "done" || r.status === "error" || r.status === "skipped")
                    ).length;
                    const unitFraction =
                      upd.totalSectionsCount && upd.totalSectionsCount > 0
                        ? Math.min(0.95, (upd.completedSectionsCount || 0) / upd.totalSectionsCount)
                        : upd.currentStage === "diagrams_docx"
                        ? 0.9
                        : 0.2;
                    lj.currentStage = upd.currentStage;
                    lj.currentStageLabel = upd.currentStageLabel;
                    lj.completedSectionsCount = upd.completedSectionsCount;
                    lj.totalSectionsCount = upd.totalSectionsCount;
                    if (typeof upd.promptTokens === "number") {
                      const prevUnitP = lj.results[i].promptTokens || 0;
                      const deltaP = Math.max(0, upd.promptTokens - prevUnitP);
                      lj.totalPromptTokens = (lj.totalPromptTokens || 0) + deltaP;
                    }
                    if (typeof upd.candidatesTokens === "number") {
                      const prevUnitC = lj.results[i].candidatesTokens || 0;
                      const deltaC = Math.max(0, upd.candidatesTokens - prevUnitC);
                      lj.totalCandidatesTokens = (lj.totalCandidatesTokens || 0) + deltaC;
                    }
                    lj.progress = Math.min(
                      99,
                      Math.round(((settledUnits + unitFraction) / Math.max(1, lj.results.length)) * 100)
                    );
                    lj.results[i] = {
                      ...lj.results[i],
                      status: "processing",
                      ...(upd.subSections ? { subSections: upd.subSections } : {}),
                      ...(typeof upd.completedSectionsCount === "number"
                        ? { completedSectionsCount: upd.completedSectionsCount }
                        : {}),
                      ...(typeof upd.totalSectionsCount === "number"
                        ? { totalSectionsCount: upd.totalSectionsCount }
                        : {}),
                      ...(typeof upd.promptTokens === "number" ? { promptTokens: upd.promptTokens } : {}),
                      ...(typeof upd.candidatesTokens === "number" ? { candidatesTokens: upd.candidatesTokens } : {}),
                      currentStageLabel: upd.currentStageLabel,
                    };
                    lj.updatedAt = Date.now();
                  },
                  { immediate: false }
                ).catch(() => undefined);
              },
            });

            await mutateNotesJobsStore((jobs) => {
              const idx = jobs.findIndex((j) => j.id === jobId);
              if (idx === -1) return;
              const j = jobs[idx];
              const alreadyRecordedPrompt = j.results[i].promptTokens || 0;
              const alreadyRecordedCandidates = j.results[i].candidatesTokens || 0;
              const deltaPrompt = Math.max(0, (unitResult.promptTokens || 0) - alreadyRecordedPrompt);
              const deltaCandidates = Math.max(0, (unitResult.candidatesTokens || 0) - alreadyRecordedCandidates);
              j.results[i] = { ...j.results[i], ...unitResult };
              j.totalPromptTokens = (j.totalPromptTokens || 0) + deltaPrompt;
              j.totalCandidatesTokens = (j.totalCandidatesTokens || 0) + deltaCandidates;
              j.estimatedCost = Number(((j.estimatedCost || 0) + billedCostUsd).toFixed(6));
              const settledCount = j.results.filter(
                (r) => r.status === "done" || r.status === "error" || r.status === "skipped"
              ).length;
              j.progress = Math.round((settledCount / Math.max(1, j.results.length)) * 100);
              j.updatedAt = Date.now();
              if (unitResult.status === "done" && unitResult.contentHtml) {
                const uStrandCode = normalizeCanonicalStrand(
                  unitResult.strandCode,
                  unitResult.strandTitle
                ).strandCode;
                const combinedStrandHtml = j.results
                  .filter((r) => r.status === "done" && r.contentHtml)
                  .filter(
                    (r) =>
                      normalizeCanonicalStrand(r.strandCode, r.strandTitle).strandCode === uStrandCode
                  )
                  .map((r) => String(r.contentHtml || ""))
                  .join("\n");
                if (detectConsolidationSections(combinedStrandHtml).missingCount === 0) {
                  completedConsolidationStrands.add(uStrandCode);
                }
              }
            });
          } catch (err: any) {
            await mutateNotesJobsStore((jobs) => {
              const idx = jobs.findIndex((j) => j.id === jobId);
              if (idx === -1) return;
              const j = jobs[idx];
              j.results[i] = {
                ...j.results[i],
                status: "error",
                error: err?.message || "Failed to generate sub-strand post.",
                completedAt: Date.now(),
              };
              const settledCount = j.results.filter(
                (r) => r.status === "done" || r.status === "error" || r.status === "skipped"
              ).length;
              j.progress = Math.round((settledCount / Math.max(1, j.results.length)) * 100);
              j.updatedAt = Date.now();
            });
          }
        }
      })
    );

    await mutateNotesJobsStore((jobs) => {
      const idx = jobs.findIndex((j) => j.id === jobId);
      if (idx === -1) return;
      const job = jobs[idx];
      if (job.cancelled || job.status === "cancelled") {
        job.status = "cancelled";
      } else {
        const allFailed = job.results.length > 0 && job.results.every((r) => r.status === "error");
        job.status = allFailed ? "failed" : "completed";
        if (allFailed) {
          job.error = job.results.find((r) => r.error)?.error || "All curriculum units failed.";
        }
      }
      job.currentStage = job.status === "failed" ? "failed" : "completed";
      job.currentStageLabel =
        job.status === "failed"
          ? job.error || "Batch generation failed."
          : "All sections, diagrams & .DOCX exports ready.";
      job.progress = 100;
      job.completedAt = Date.now();
      job.updatedAt = Date.now();
    });
  } catch (topErr: any) {
    console.error(`[NotesJobWorker] Fatal error in job ${jobId}:`, topErr);
    try {
      await mutateNotesJobsStore((latestJobs) => {
        const latestIdx = latestJobs.findIndex((j) => j.id === jobId);
        if (latestIdx !== -1 && !latestJobs[latestIdx].cancelled) {
          latestJobs[latestIdx] = {
            ...latestJobs[latestIdx],
            status: "failed",
            error: topErr?.message || "Unexpected background worker error.",
            updatedAt: Date.now(),
          };
        }
      });
    } catch {
      // ignore store write error in fatal handler
    }
  } finally {
    activeNotesWorkers.delete(jobId);
    kickPendingNotesJobsQueue();
  }
}

export function createNotesGenerationJob(params: {
  userId: string;
  sessionId: string;
  siteName?: string;
  siteLogoUrl?: string;
  targetSiteId?: string;
  urlBasePrefix?: string;
  destination?: Partial<NotesPublishDestinationConfig>;
  hierarchy?: Partial<NotesCurriculumHierarchy>;
  publishMode?: "draft" | "publish";
  publisherId?: string;
  publisherProfile?: PublisherProfile;
  personaId?: string;
  personaInstructions?: string;
  modelMode?: "balanced" | "quality" | "cost";
  designTheme?: string;
  visualMode?: "original_svg" | "hybrid" | "extracted";
  originalityMode?: NotesOriginalityMode;
  outputPackaging?: NotesOutputPackaging;
  generationSettings?: NotesGenerationSettings;
  kicdReference?: KicdCurriculumReference;
  optimization?: ApiOptimizationSettings;
  customGeminiApiKey?: string;
}): NotesGenerationJob {
  if (!isValidUserId(params.userId)) {
    throw new Error("Invalid userId.");
  }
  const session = loadStoredSession(params.sessionId);
  if (!session) {
    throw new Error("Extracted notes session not found.");
  }
  const selectedUnits = session.units.filter((u) => u.selected);
  if (selectedUnits.length === 0) {
    throw new Error("Select at least one sub-strand/lesson unit to generate.");
  }

  const publisher = params.publisherProfile
    ? normalizePublisherProfile(params.publisherProfile)
    : DEFAULT_PUBLISHERS[0];

  const destination = normalizeDestinationConfig(params.destination);
  const endpoints = resolveWpEndpointsForDestination(destination);

  const baseHierarchy =
    session.hierarchy ||
    buildDefaultHierarchy({
      level: session.level,
      subject: session.subject,
      fileName: session.fileName,
      fileType: session.fileType,
    });
  const hierarchy: NotesCurriculumHierarchy = buildDefaultHierarchy({
    level: params.hierarchy?.grade || baseHierarchy.grade || session.level,
    subject: params.hierarchy?.subject || baseHierarchy.subject || session.subject,
    fileName: session.fileName,
    fileType: session.fileType,
    resourceType: params.hierarchy?.resourceType || baseHierarchy.resourceType,
    schoolLevel: params.hierarchy?.schoolLevel || baseHierarchy.schoolLevel,
  });

  const now = Date.now();
  const jobId = `notesjob_${now}_${crypto.randomBytes(4).toString("hex")}`;

  const record: InternalNotesJobRecord = {
    id: jobId,
    sessionId: session.id,
    userId: params.userId,
    fileName: session.fileName,
    level: hierarchy.grade,
    subject: hierarchy.subject,
    hierarchy,
    destination,
    siteName: (params.siteName || "Teacher.co.ke").trim(),
    ...(params.siteLogoUrl ? { siteLogoUrl: params.siteLogoUrl.trim() } : {}),
    targetSiteId: params.targetSiteId || "",
    urlBasePrefix: (params.urlBasePrefix || "").trim().replace(/\/+$/, ""),
    publishMode: params.publishMode === "publish" ? "publish" : "draft",
    publisherId: publisher.id,
    publisherName: publisher.display_name,
    personaId: params.personaId || "",
    personaInstructions: params.personaInstructions || "",
    publisherProfile: publisher,
    modelMode: params.modelMode || "balanced",
    designTheme: resolveExportTheme(
      params.designTheme || "auto",
      hierarchy.grade,
      hierarchy.subject
    ).resolvedThemeId,
    visualMode: params.visualMode || "original_svg",
    originalityMode: params.originalityMode === "rewrite" ? "rewrite" : "preserve",
    outputPackaging: params.outputPackaging || session.outputPackaging || "single",
    ...(session.inputMode ? { inputMode: session.inputMode } : {}),
    generationSettings: params.generationSettings,
    kicdReference: params.kicdReference || session.kicdReference,
    optimization: params.optimization,
    customGeminiApiKey: params.customGeminiApiKey,
    status: "pending",
    progress: 0,
    currentUnitIndex: 0,
    totalPromptTokens: 0,
    totalCandidatesTokens: 0,
    estimatedCost: 0,
    results: selectedUnits.map((u, i) => {
      const canonicalStrand = normalizeCanonicalStrand(u.strandCode, u.strandTitle);
      const chain = buildHierarchyTermChain({
        hierarchy,
        strandCode: canonicalStrand.strandCode,
        strandTitle: canonicalStrand.strandTitle,
        subStrandCode: u.subStrandCode,
        subStrandTitle: u.title,
        isFrontMatter: u.isFrontMatter,
        destinationType: destination.type,
      }).map((n) => n.name);

      return {
        unitId: u.id,
        index: i,
        strandCode: canonicalStrand.strandCode,
        strandTitle: canonicalStrand.strandTitle,
        canonicalStrandTitle: canonicalStrand.canonicalLabel,
        subStrandCode: u.subStrandCode,
        title: formatDisplayUnitTitle(hierarchy.grade, hierarchy.subject, u.title),
        slug: u.slug,
        menuOrder:
          typeof u.menuOrder === "number"
            ? u.menuOrder
            : computeSequentialMenuOrder(u.subStrandCode, i, u.isFrontMatter),
        hierarchyChain: chain,
        destinationType: destination.type,
        wpPostEndpoint: endpoints.restBase,
        status: "pending",
        sourceWordCount: u.sourceWordCount,
        ...(typeof u.targetWordCount === "number" ? { targetWordCount: u.targetWordCount } : {}),
        mediaCount: u.mediaIds.length,
      };
    }),
    createdAt: now,
    updatedAt: now,
  };

  const jobs = readNotesJobsStore();
  jobs.unshift(record);
  writeNotesJobsStore(jobs, true);

  if (activeNotesWorkers.size < MAX_CONCURRENT_BOOK_JOBS) {
    setImmediate(() => {
      processNotesJob(jobId).catch((e) => console.error("[NotesJobWorker] Error:", e));
    });
  }

  return toPublicNotesJob(record);
}

export function createBulkNotesGenerationJobs(
  payloads: Array<Parameters<typeof createNotesGenerationJob>[0]>
): { jobs: NotesGenerationJob[]; activeWorkers: number; maxConcurrentBooks: number } {
  const created: NotesGenerationJob[] = [];
  for (const item of payloads) {
    created.push(createNotesGenerationJob(item));
  }
  kickPendingNotesJobsQueue();
  return {
    jobs: created,
    activeWorkers: activeNotesWorkers.size,
    maxConcurrentBooks: MAX_CONCURRENT_BOOK_JOBS,
  };
}

export function listNotesGenerationJobs(userId: string, includeAll = false): NotesGenerationJob[] {
  const jobs = readNotesJobsStore();
  const now = Date.now();

  // Auto-resume watchdog: rescue stalled processing/pending jobs up to MAX_CONCURRENT_BOOK_JOBS
  let plannedLaunches = activeNotesWorkers.size;
  for (const job of jobs) {
    if (plannedLaunches >= MAX_CONCURRENT_BOOK_JOBS) break;
    if (
      !job.cancelled &&
      (job.status === "pending" || job.status === "processing") &&
      !activeNotesWorkers.has(job.id) &&
      now - (job.updatedAt || job.createdAt || 0) > 10000
    ) {
      plannedLaunches++;
      console.warn(`[NotesJobWorker] Auto-resuming stalled job ${job.id} (status=${job.status}).`);
      setImmediate(() => {
        processNotesJob(job.id).catch((e) => console.error("[NotesJobWorker] Auto-resume error:", e));
      });
    }
  }

  return jobs
    .filter((j) => includeAll || j.userId === userId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(toPublicNotesJob);
}

export function resumeSingleNotesJob(
  jobId: string,
  userId: string,
  isSuperAdmin = false
): NotesGenerationJob | null {
  const jobs = readNotesJobsStore();
  const idx = jobs.findIndex((j) => j.id === jobId);
  if (idx === -1) return null;
  const job = jobs[idx];
  if (!isSuperAdmin && job.userId !== userId) throw new Error("Forbidden");

  const nextResults = job.results.map((r) =>
    r.status === "error" || r.status === "processing"
      ? { ...r, status: "pending" as const, error: undefined }
      : r
  );
  const hasRemaining = nextResults.some((r) => r.status === "pending");
  if (!hasRemaining) {
    return toPublicNotesJob(job);
  }

  const settledCount = nextResults.filter((r) => r.status === "done" || r.status === "skipped").length;
  jobs[idx] = {
    ...job,
    cancelled: false,
    status: "processing",
    error: undefined,
    results: nextResults,
    progress: Math.round((settledCount / Math.max(1, nextResults.length)) * 100),
    updatedAt: Date.now(),
  };
  writeNotesJobsStore(jobs);

  setImmediate(() => {
    processNotesJob(jobId).catch((e) => console.error("[NotesJobWorker] Manual resume error:", e));
  });

  return toPublicNotesJob(jobs[idx]);
}

export function restoreNotesJobFromClient(params: {
  job: NotesGenerationJob;
  userId: string;
  isSuperAdmin?: boolean;
}): { job: NotesGenerationJob; sessionMissing: boolean; resumed: boolean } {
  const incoming = params.job;
  if (!incoming || !incoming.id || !Array.isArray(incoming.results)) {
    throw new Error("Invalid saved job snapshot.");
  }
  if (!isValidUserId(params.userId)) {
    throw new Error("Invalid userId.");
  }
  if (!params.isSuperAdmin && incoming.userId && incoming.userId !== params.userId) {
    throw new Error("Forbidden");
  }

  const jobs = readNotesJobsStore();
  const existingIdx = jobs.findIndex((j) => j.id === incoming.id);
  if (existingIdx !== -1) {
    const resumedJob = resumeSingleNotesJob(incoming.id, params.userId, Boolean(params.isSuperAdmin));
    const finalJob = resumedJob || toPublicNotesJob(jobs[existingIdx]);
    const hasSession = Boolean(loadStoredSession(finalJob.sessionId));
    return {
      job: finalJob,
      sessionMissing: !hasSession,
      resumed: finalJob.status === "pending" || finalJob.status === "processing",
    };
  }

  const session = loadStoredSession(incoming.sessionId);
  const nextResults = incoming.results.map((r) =>
    r.status === "processing" || r.status === "error"
      ? { ...r, status: "pending" as const, error: undefined }
      : r
  );
  const doneCount = nextResults.filter((r) => r.status === "done" || r.status === "skipped").length;
  const hasRemaining = nextResults.some((r) => r.status === "pending");
  const now = Date.now();

  if (!session) {
    const restoredRecord: InternalNotesJobRecord = {
      ...incoming,
      userId: incoming.userId || params.userId,
      status: hasRemaining ? "failed" : "completed",
      error: hasRemaining
        ? `Server restarted and the source PDF session was cleared. Your ${doneCount}/${nextResults.length} completed strand(s) are restored — re-upload the PDF to finish the remaining strands.`
        : undefined,
      results: nextResults,
      progress: Math.round((doneCount / Math.max(1, nextResults.length)) * 100),
      currentStage: hasRemaining ? "failed" : "completed",
      currentStageLabel: hasRemaining
        ? `Restored ${doneCount}/${nextResults.length} strands (re-upload PDF to continue)`
        : "Restored completed strands from browser backup.",
      updatedAt: now,
    };
    jobs.unshift(restoredRecord);
    writeNotesJobsStore(jobs, true);
    return { job: toPublicNotesJob(restoredRecord), sessionMissing: true, resumed: false };
  }

  const restoredRecord: InternalNotesJobRecord = {
    ...incoming,
    userId: incoming.userId || params.userId,
    cancelled: false,
    status: hasRemaining ? "pending" : "completed",
    error: undefined,
    results: nextResults,
    progress: Math.round((doneCount / Math.max(1, nextResults.length)) * 100),
    currentStage: hasRemaining ? "generating" : "completed",
    currentStageLabel: hasRemaining
      ? `Restored job from browser backup (${doneCount}/${nextResults.length} done). Resuming...`
      : "All sections restored.",
    updatedAt: now,
  };
  jobs.unshift(restoredRecord);
  writeNotesJobsStore(jobs, true);

  if (hasRemaining) {
    kickPendingNotesJobsQueue();
  }
  return {
    job: toPublicNotesJob(restoredRecord),
    sessionMissing: false,
    resumed: hasRemaining,
  };
}

export function cancelNotesGenerationJob(
  jobId: string,
  userId: string,
  isSuperAdmin = false
): NotesGenerationJob | null {
  const jobs = readNotesJobsStore();
  const idx = jobs.findIndex((j) => j.id === jobId);
  if (idx === -1) return null;
  if (!isSuperAdmin && jobs[idx].userId !== userId) throw new Error("Forbidden");
  jobs[idx] = {
    ...jobs[idx],
    cancelled: true,
    status: "cancelled",
    updatedAt: Date.now(),
  };
  writeNotesJobsStore(jobs);
  return toPublicNotesJob(jobs[idx]);
}

export function deleteNotesGenerationJob(
  jobId: string,
  userId: string,
  isSuperAdmin = false
): boolean {
  const jobs = readNotesJobsStore();
  const target = jobs.find((j) => j.id === jobId);
  if (!target) return false;
  if (!isSuperAdmin && target.userId !== userId) throw new Error("Forbidden");
  writeNotesJobsStore(jobs.filter((j) => j.id !== jobId));
  return true;
}

export async function regenerateUnitOriginalDiagrams(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
  designTheme?: string;
  maxDiagrams?: number;
  generationSettings?: NotesGenerationSettings;
  customGeminiApiKey?: string;
}): Promise<{ job: NotesGenerationJob; unit: NotesGenerationUnitResult }> {
  const jobs = readNotesJobsStore();
  const jobIdx = jobs.findIndex((j) => j.id === params.jobId);
  if (jobIdx === -1) throw new Error("Notes generation job not found.");
  const job = jobs[jobIdx];
  if (!params.isSuperAdmin && job.userId !== params.userId) throw new Error("Forbidden");

  const unitIdx = job.results.findIndex((r) => r.unitId === params.unitId);
  if (unitIdx === -1) throw new Error("Lesson unit not found in job.");
  const unit = job.results[unitIdx];
  if (!unit.contentHtml) throw new Error("This lesson unit has no generated HTML content yet.");

  const apiKey =
    params.customGeminiApiKey ||
    job.customGeminiApiKey ||
    job.optimization?.aiProviders?.find((p) => p.type === "gemini" && p.apiKey)?.apiKey ||
    process.env.GEMINI_API_KEY ||
    process.env.API_KEY ||
    "";

  const themeKey =
    params.designTheme ||
    job.designTheme ||
    autoSelectDesignTheme(job.hierarchy?.grade || job.level, job.hierarchy?.subject || job.subject);

  const effectiveSettings = params.generationSettings || job.generationSettings;
  const resolvedMax =
    typeof params.maxDiagrams === "number"
      ? Math.max(0, Math.min(200, params.maxDiagrams))
      : effectiveSettings?.limitImagesPerDocument || effectiveSettings?.imageDistributionMode === "custom"
      ? Math.max(0, Math.min(200, effectiveSettings.maxImages))
      : undefined;

  const sessionForRegen = loadStoredSession(job.sessionId);
  const regenUnit = sessionForRegen?.units.find((u) => u.id === unit.unitId);
  const regenSourceMedia =
    sessionForRegen && regenUnit
      ? sessionForRegen.media.filter((m) => regenUnit.mediaIds.includes(m.mediaId))
      : [];

  const diagrams =
    resolvedMax === 0
      ? []
      : await generateOriginalSvgDiagrams({
          sessionId: job.sessionId || job.id,
          unitTitle: unit.title,
          grade: job.hierarchy?.grade || job.level,
          subject: job.hierarchy?.subject || job.subject,
          strandTitle: unit.canonicalStrandTitle || unit.strandTitle,
          contentHtml: unit.contentHtml,
          designTheme: themeKey,
          siteName: job.siteName,
          siteLogoUrl: job.siteLogoUrl,
          apiKey,
          ...(typeof resolvedMax === "number" ? { maxDiagrams: resolvedMax } : {}),
          imageDistributionMode: effectiveSettings?.imageDistributionMode,
          sourceMedia: regenSourceMedia,
        });

  const updatedHtml = stripUnreplacedFigureAnchors(
    injectOriginalDiagramsIntoHtml({
      contentHtml: unit.contentHtml,
      diagrams,
      replaceExisting: true,
    })
  );
  const newPlacements = diagrams.map((d) => d.placement);

  const updatedUnitBase: NotesGenerationUnitResult = {
    ...unit,
    contentHtml: updatedHtml,
    wordCount: countWords(updatedHtml),
    mediaPlacements: newPlacements,
    mediaCount: newPlacements.length,
    featuredImageUrl: newPlacements[0]?.pngUrl || newPlacements[0]?.url || unit.featuredImageUrl,
  };
  const updatedMasterDoc = buildMasterDocFromUnit({
    unit: updatedUnitBase,
    level: job.hierarchy?.grade || job.level,
    subject: job.hierarchy?.subject || job.subject,
    siteName: job.siteName || "Teacher.co.ke",
  });
  const updatedLintReport = runLocalPreflightLinter({
    unit: updatedUnitBase,
    masterDoc: updatedMasterDoc,
  });
  const updatedUnit: NotesGenerationUnitResult = {
    ...updatedUnitBase,
    masterDoc: updatedMasterDoc,
    lintReport: updatedLintReport,
  };

  // Re-read store to prevent clobbering concurrent updates
  const latestJobs = readNotesJobsStore();
  const latestJobIdx = latestJobs.findIndex((j) => j.id === params.jobId);
  if (latestJobIdx === -1) throw new Error("Notes generation job was removed.");
  const latestUnitIdx = latestJobs[latestJobIdx].results.findIndex((r) => r.unitId === params.unitId);
  if (latestUnitIdx !== -1) {
    latestJobs[latestJobIdx].results[latestUnitIdx] = updatedUnit;
  }
  latestJobs[latestJobIdx].designTheme = themeKey;
  latestJobs[latestJobIdx].updatedAt = Date.now();
  writeNotesJobsStore(latestJobs);

  return {
    job: toPublicNotesJob(latestJobs[latestJobIdx]),
    unit: updatedUnit,
  };
}

export function markNotesUnitsSynced(
  jobId: string,
  userId: string,
  syncedItems: { unitId: string; draftId: string }[],
  isSuperAdmin = false
): NotesGenerationJob | null {
  const jobs = readNotesJobsStore();
  const idx = jobs.findIndex((j) => j.id === jobId);
  if (idx === -1) return null;
  if (!isSuperAdmin && jobs[idx].userId !== userId) throw new Error("Forbidden");

  const map = new Map(syncedItems.map((s) => [s.unitId, s.draftId]));
  let changed = false;
  jobs[idx].results = jobs[idx].results.map((r) => {
    const draftId = map.get(r.unitId);
    if (draftId && r.syncedDraftId !== draftId) {
      changed = true;
      return { ...r, syncedDraftId: draftId };
    }
    return r;
  });
  if (changed) {
    jobs[idx].updatedAt = Date.now();
    writeNotesJobsStore(jobs);
  }
  return toPublicNotesJob(jobs[idx]);
}

export function resumePendingNotesJobs(): void {
  const jobs = readNotesJobsStore();
  let launched = activeNotesWorkers.size;
  for (const job of jobs) {
    if (launched >= MAX_CONCURRENT_BOOK_JOBS) break;
    if (!job.cancelled && (job.status === "pending" || job.status === "processing") && !activeNotesWorkers.has(job.id)) {
      launched++;
      setImmediate(() => {
        processNotesJob(job.id).catch((e) => console.error("[NotesJobWorker] Resume error:", e));
      });
    }
  }

  if (!watchdogTimer) {
    watchdogTimer = setInterval(() => {
      try {
        const liveJobs = readNotesJobsStore();
        const now = Date.now();
        let activeCount = activeNotesWorkers.size;
        for (const job of liveJobs) {
          if (activeCount >= MAX_CONCURRENT_BOOK_JOBS) break;
          if (
            !job.cancelled &&
            (job.status === "pending" || job.status === "processing") &&
            !activeNotesWorkers.has(job.id) &&
            now - (job.updatedAt || job.createdAt || 0) > 20000
          ) {
            activeCount++;
            console.warn(`[NotesJobWorker] Watchdog rescuing stalled job ${job.id} (status=${job.status}).`);
            setImmediate(() => {
              processNotesJob(job.id).catch((e) => console.error("[NotesJobWorker] Watchdog error:", e));
            });
          }
        }
      } catch (err: any) {
        console.error("[NotesJobWorker] Watchdog tick error:", err?.message || err);
      }
    }, 30000);
    watchdogTimer.unref?.();
  }
}

async function uploadNotesMediaFileToWp(params: {
  cleanWpUrl: string;
  authHeader: string;
  localFilePath: string;
  fileName: string;
  altText?: string;
  caption?: string;
}): Promise<{ id: number; url: string } | null> {
  const { cleanWpUrl, authHeader, localFilePath, fileName, altText, caption } = params;
  if (!fs.existsSync(localFilePath)) return null;

  const buf = fs.readFileSync(localFilePath);
  const ext = path.extname(fileName).toLowerCase();
  const mimeType =
    ext === ".png" ? "image/png" : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/webp";

  const safeName = path.basename(fileName).replace(/["\r\n]/g, "_");
  const uploadRes = await fetch(`${cleanWpUrl}/wp-json/wp/v2/media`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${authHeader}`,
      "Content-Disposition": `attachment; filename="${safeName}"`,
      "Content-Type": mimeType,
    },
    body: buf,
  });
  if (!uploadRes.ok) return null;
  const mediaData: any = await uploadRes.json().catch(() => null);
  if (!mediaData?.id || !mediaData?.source_url) return null;

  if (altText || caption) {
    await fetch(`${cleanWpUrl}/wp-json/wp/v2/media/${mediaData.id}`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${authHeader}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: altText || safeName,
        alt_text: altText || safeName,
        caption: caption || "",
      }),
    }).catch(() => {});
  }

  return { id: Number(mediaData.id), url: String(mediaData.source_url) };
}

/**
 * Publishes an entire generated Notes Series OR selected unit(s) to WordPress:
 * 1. Targets the configured destination (BetterDocs `docs`, `posts`, `pages`, or `custom` CPT).
 * 2. Resolves/creates strict parent -> child taxonomy terms (School Level -> Grade -> Subject -> Strand -> Sub-Strand),
 *    never dumping BetterDocs docs into a duplicate root "Study Notes" bucket.
 * 3. Uploads all extracted `.webp` diagrams cleanly to WordPress Media Library with SEO filenames & alt tags.
 * 4. Publishes (or saves as Draft) with sequential `menu_order` (0, 10000, 10200, ...), featured image, and FAQPage schema.
 * 5. Performs a second pass updating `<nav class="lesson-navigation">` and internal cross-links using exact live WordPress URLs.
 */
export async function publishNotesJobSeriesToWp(params: {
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
  const {
    jobId,
    userId,
    wpSite,
    publishStatus,
    unitIds,
    destinationOverride,
    hierarchyOverride,
    isSuperAdmin = false,
  } = params;

  const jobs = readNotesJobsStore();
  const idx = jobs.findIndex((j) => j.id === jobId);
  if (idx === -1) throw new Error("Notes generation job not found.");

  let job = jobs[idx];
  if (!isSuperAdmin && job.userId !== userId) throw new Error("Forbidden.");

  const cleanWpUrl = String(wpSite.wpUrl || "").trim().replace(/\/+$/, "");
  const cleanUser = String(wpSite.username || "").trim();
  const cleanPass = String(wpSite.appPassword || "").trim();
  if (!cleanWpUrl || !cleanUser || !cleanPass) {
    throw new Error("WordPress site credentials are incomplete.");
  }

  const destination = normalizeDestinationConfig(destinationOverride || job.destination);
  const endpoints = resolveWpEndpointsForDestination(destination);
  const hierarchy: NotesCurriculumHierarchy = buildDefaultHierarchy({
    level: hierarchyOverride?.grade || job.hierarchy?.grade || job.level,
    subject: hierarchyOverride?.subject || job.hierarchy?.subject || job.subject,
    fileName: job.fileName,
    resourceType: hierarchyOverride?.resourceType || job.hierarchy?.resourceType,
    schoolLevel: hierarchyOverride?.schoolLevel || job.hierarchy?.schoolLevel,
  });

  if (destinationOverride) job.destination = destination;
  if (hierarchyOverride) {
    job.hierarchy = hierarchy;
    job.level = hierarchy.grade;
    job.subject = hierarchy.subject;
  }

  const authHeader = Buffer.from(`${cleanUser}:${cleanPass}`).toString("base64");
  const jsonHeaders = {
    Authorization: `Basic ${authHeader}`,
    "Content-Type": "application/json",
  };

  // Resolve parent page ID if publishing to WordPress Pages
  let resolvedParentPageId: number | null = destination.parentPageId || null;
  let resolvedParentPageSlug = destination.parentPageSlug || "";
  if (endpoints.supportsParentPage && !resolvedParentPageId && destination.createParentPagePerSeries !== false) {
    const parentTitle = `${hierarchy.grade} ${hierarchy.subject} — ${hierarchy.resourceType}`;
    const parentSlug =
      resolvedParentPageSlug ||
      slugifyCurriculumText(`${hierarchy.grade} ${hierarchy.subject} ${hierarchy.resourceType}`, 65);
    const parentPage = await ensureWpSeriesParentPage({
      cleanWpUrl,
      headers: jsonHeaders,
      title: parentTitle,
      slug: parentSlug,
      status: publishStatus,
      description: `${hierarchy.schoolLevel} · ${hierarchy.grade} ${hierarchy.subject} ${hierarchy.resourceType} index.`,
    });
    if (parentPage) {
      resolvedParentPageId = parentPage.id;
      resolvedParentPageSlug = parentPage.slug;
    }
  }

  const termCache = new Map<string, number>();
  const authorId = resolveWpAuthorId(job.publisherProfile, wpSite, job.siteName);
  const targetSet = unitIds && unitIds.length > 0 ? new Set(unitIds) : null;
  const targetSiteHost = normalizeCatalogHost(cleanWpUrl);

  // Pre-seed slugToLiveUrl with already-published sibling units on the SAME WordPress site
  // (both from sibling jobs sharing sessionId and from the current job)
  const slugToLiveUrl = new Map<string, string>();
  for (const otherJob of jobs) {
    if (otherJob.sessionId !== job.sessionId) continue;
    for (const r of otherJob.results || []) {
      if (r.publishedUrl && r.slug) {
        const host = normalizeCatalogHost(r.publishedUrl || r.wpSiteUrl);
        if (!targetSiteHost || !host || host === targetSiteHost) {
          slugToLiveUrl.set(r.slug, r.publishedUrl);
        }
      }
    }
  }
  for (const r of job.results) {
    if (r.publishedUrl && r.slug) {
      const host = normalizeCatalogHost(r.publishedUrl || r.wpSiteUrl);
      if (!targetSiteHost || !host || host === targetSiteHost) {
        slugToLiveUrl.set(r.slug, r.publishedUrl);
      }
    }
  }

  let publishedCount = 0;
  let failedCount = 0;
  const errors: string[] = [];

  for (let i = 0; i < job.results.length; i++) {
    const unitRes = job.results[i];
    if (unitRes.status !== "done" || !unitRes.contentHtml) continue;
    if (targetSet && !targetSet.has(unitRes.unitId)) continue;

    try {
      let updatedHtml = unitRes.contentHtml;
      if (slugToLiveUrl.size > 0) {
        const prePass = rewriteHtmlWithLiveUrls({
          html: updatedHtml,
          slugToLiveUrl,
          endpoints,
          destination,
          urlBasePrefix: job.urlBasePrefix,
          resolvedParentPageSlug,
        });
        updatedHtml = prePass.html;
      }
      let featuredMediaId: number | null = null;
      let featuredWpUrl: string | null = unitRes.featuredImageUrl || null;
      const updatedPlacements: NotesMediaPlacement[] = [];

      // Upload local /api/notes-media/... assets to WordPress Media Library
      for (const mp of unitRes.mediaPlacements || []) {
        let wpUrl = mp.wpMediaUrl || "";
        if (!wpUrl && mp.url.startsWith("/api/notes-media/")) {
          const safePath = resolveSafeMediaPath(job.sessionId, mp.seoFileName);
          if (safePath) {
            const uploaded = await uploadNotesMediaFileToWp({
              cleanWpUrl,
              authHeader,
              localFilePath: safePath,
              fileName: mp.seoFileName,
              altText: mp.altText,
              caption: mp.caption,
            });
            if (uploaded) {
              wpUrl = uploaded.url;
              if (mp.isFeatured && !featuredMediaId) {
                featuredMediaId = uploaded.id;
                featuredWpUrl = uploaded.url;
              } else if (!featuredMediaId) {
                featuredMediaId = uploaded.id;
                featuredWpUrl = uploaded.url;
              }
            }
          }
        }
        if (wpUrl) {
          updatedHtml = updatedHtml.replaceAll(mp.url, wpUrl);
        }
        updatedPlacements.push({ ...mp, wpMediaUrl: wpUrl || mp.wpMediaUrl });
      }

      // Append LearningResource JSON-LD schema for study notes if not already present
      if (!updatedHtml.includes('"@type":"LearningResource"') && !updatedHtml.includes('"@type": "LearningResource"')) {
        const lrSchema = buildPrimarySchemaNode({
          schemaType: "LearningResource",
          title: unitRes.title,
          seoTitle: unitRes.seoTitle,
          excerpt: unitRes.metaDescription || unitRes.excerpt || "",
          content: updatedHtml,
          focusKeyword: unitRes.seoKeywords?.[0],
          seoKeywords: unitRes.seoKeywords,
          featuredImageUrl: featuredWpUrl,
          siteName: wpSite.name || job.siteName,
          grade: hierarchy.grade,
          resourceCategory: hierarchy.resourceType,
        });
        if (lrSchema) {
          updatedHtml += `\n\n<script type="application/ld+json">\n${JSON.stringify(lrSchema, null, 2)}\n</script>`;
        }
      }

      // Append FAQPage JSON-LD schema if FAQs exist
      if (unitRes.faqs && unitRes.faqs.length > 0 && !updatedHtml.includes('"@type":"FAQPage"') && !updatedHtml.includes('"@type": "FAQPage"')) {
        const faqJsonLd = {
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: unitRes.faqs.map((f) => ({
            "@type": "Question",
            name: f.question,
            acceptedAnswer: { "@type": "Answer", text: f.answer },
          })),
        };
        updatedHtml += `\n\n<script type="application/ld+json">\n${JSON.stringify(faqJsonLd, null, 2)}\n</script>`;
      }

      // Build strict parent -> child hierarchy chain & resolve WP taxonomy IDs
      const canonicalStrand = normalizeCanonicalStrand(unitRes.strandCode, unitRes.strandTitle);
      const hierarchyNodes = buildHierarchyTermChain({
        hierarchy,
        strandCode: canonicalStrand.strandCode,
        strandTitle: canonicalStrand.strandTitle,
        subStrandCode: unitRes.subStrandCode,
        subStrandTitle: unitRes.title,
        isFrontMatter: unitRes.subStrandCode === "0.0",
        destinationType: endpoints.type,
      });

      let categoryIds: number[] = [];
      if (endpoints.categoryTaxonomy) {
        categoryIds = await resolveWpHierarchyChain({
          cleanWpUrl,
          headers: jsonHeaders,
          taxonomy: endpoints.categoryTaxonomy,
          chain: hierarchyNodes,
          termCache,
        });
      }

      let tagIds: number[] = [];
      if (endpoints.tagTaxonomy && Array.isArray(unitRes.tags) && unitRes.tags.length > 0) {
        tagIds = await resolveWpFlatTerms({
          cleanWpUrl,
          headers: jsonHeaders,
          taxonomy: endpoints.tagTaxonomy,
          names: unitRes.tags,
          termCache,
        });
      }

      const menuOrder =
        typeof unitRes.menuOrder === "number"
          ? unitRes.menuOrder
          : computeSequentialMenuOrder(unitRes.subStrandCode, unitRes.index, unitRes.subStrandCode === "0.0");

      const postPayload: Record<string, any> = {
        title: unitRes.title,
        content: updatedHtml,
        excerpt: unitRes.metaDescription || unitRes.excerpt || "",
        slug: unitRes.slug,
        status: publishStatus,
      };

      if (endpoints.categoryTaxonomy && categoryIds.length > 0) {
        postPayload[endpoints.categoryTaxonomy] = categoryIds;
      }
      if (endpoints.tagTaxonomy && tagIds.length > 0) {
        postPayload[endpoints.tagTaxonomy] = tagIds;
      }
      if (endpoints.supportsMenuOrder && destination.sequentialMenuOrder !== false) {
        postPayload.menu_order = menuOrder;
      }
      if (endpoints.supportsParentPage && resolvedParentPageId) {
        postPayload.parent = resolvedParentPageId;
      }

      if (featuredMediaId) postPayload.featured_media = featuredMediaId;
      if (authorId) postPayload.author = authorId;
      const unitFocusKw = Array.isArray(unitRes.seoKeywords) ? unitRes.seoKeywords[0] : "";
      if (unitRes.seoTitle || unitRes.metaDescription || unitFocusKw) {
        postPayload.meta = {
          ...(unitRes.seoTitle ? { _yoast_wpseo_title: unitRes.seoTitle, rank_math_title: unitRes.seoTitle } : {}),
          ...(unitRes.metaDescription
            ? { _yoast_wpseo_metadesc: unitRes.metaDescription, rank_math_description: unitRes.metaDescription }
            : {}),
          ...(unitFocusKw
            ? { _yoast_wpseo_focuskw: unitFocusKw, rank_math_focus_keyword: unitFocusKw }
            : {}),
        };
      }

      const getHostname = (raw?: string | null): string => {
        if (!raw) return "";
        try {
          const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
          return new URL(normalized).hostname.replace(/^www\./i, "").toLowerCase();
        } catch {
          return "";
        }
      };
      const prevHost = getHostname(unitRes.publishedUrl || unitRes.wpSiteUrl);
      const targetHost = getHostname(cleanWpUrl);
      const isSameSite =
        (!unitRes.wpSiteId || unitRes.wpSiteId === wpSite.id) &&
        (!prevHost || !targetHost || prevHost === targetHost);

      const canUpdateExisting =
        isSameSite &&
        Boolean(unitRes.wpPostId) &&
        (!unitRes.wpPostEndpoint || unitRes.wpPostEndpoint === endpoints.restBase);

      const restPath = encodeURIComponent(endpoints.restBase);
      const endpoint = canUpdateExisting
        ? `${cleanWpUrl}/wp-json/wp/v2/${restPath}/${unitRes.wpPostId}`
        : `${cleanWpUrl}/wp-json/wp/v2/${restPath}`;
      const method = canUpdateExisting ? "PUT" : "POST";

      let wpRes = await fetch(endpoint, {
        method,
        headers: jsonHeaders,
        body: JSON.stringify(postPayload),
      });
      let wpData: any = await wpRes.json().catch(() => ({}));

      if (!wpRes.ok && postPayload.meta) {
        delete postPayload.meta;
        wpRes = await fetch(endpoint, {
          method,
          headers: jsonHeaders,
          body: JSON.stringify(postPayload),
        });
        wpData = await wpRes.json().catch(() => ({}));
      }

      if (
        !wpRes.ok &&
        (wpData?.code === "rest_cannot_assign_term" ||
          wpData?.code === "rest_forbidden_term" ||
          String(wpData?.message || "").toLowerCase().includes("assign"))
      ) {
        if (endpoints.categoryTaxonomy) delete postPayload[endpoints.categoryTaxonomy];
        if (endpoints.tagTaxonomy) delete postPayload[endpoints.tagTaxonomy];
        wpRes = await fetch(endpoint, {
          method,
          headers: jsonHeaders,
          body: JSON.stringify(postPayload),
        });
        wpData = await wpRes.json().catch(() => ({}));
      }

      if (!wpRes.ok) {
        throw new Error(
          wpData?.message ||
            `WordPress HTTP ${wpRes.status} on /wp-json/wp/v2/${endpoints.restBase}`
        );
      }

      const liveUrl = String(wpData.link || "").trim();
      const wpPostId = String(wpData.id || "");
      if (liveUrl) slugToLiveUrl.set(unitRes.slug, liveUrl);

      if (publishStatus === "publish" && isLivePublishedPermalink(liveUrl)) {
        try {
          upsertPublishedCatalogEntries([
            {
              userId: job.userId,
              siteId: wpSite.id || targetSiteHost,
              siteName: wpSite.name || job.siteName || targetSiteHost,
              siteHost: targetSiteHost,
              wpPostId,
              postType:
                endpoints.type === "docs"
                  ? "doc"
                  : endpoints.type === "pages"
                  ? "page"
                  : "post",
              title: unitRes.title,
              url: liveUrl,
              excerpt: unitRes.metaDescription || unitRes.excerpt || "",
              categories: hierarchyNodes.map((n) => n.name),
              tags: unitRes.tags || [],
              grade: hierarchy.grade,
              source: "notes_pipeline",
              publishedAt: Date.now(),
            },
          ]);
        } catch (catErr) {
          console.warn("Catalog upsert notice in notesJobWorker:", catErr);
        }
      }

      const nowTs = Date.now();
      const updatedUnit: NotesGenerationUnitResult = {
        ...unitRes,
        contentHtml: updatedHtml,
        wordCount: countWords(updatedHtml),
        featuredImageUrl: featuredWpUrl,
        mediaPlacements: updatedPlacements,
        wpSiteId: wpSite.id,
        wpSiteUrl: cleanWpUrl,
        wpPostId,
        wpPostEndpoint: endpoints.restBase,
        destinationType: endpoints.type,
        menuOrder,
        hierarchyChain: hierarchyNodes.map((n) => n.name),
        publishedUrl: liveUrl || unitRes.publishedUrl,
        lastWpSyncAt: nowTs,
      };
      job.results[i] = updatedUnit;

      // Re-read store before persisting so concurrent background job progress is never overwritten
      const latestJobs = readNotesJobsStore();
      const latestIdx = latestJobs.findIndex((j) => j.id === jobId);
      if (latestIdx !== -1) {
        latestJobs[latestIdx].results[i] = updatedUnit;
        latestJobs[latestIdx].targetSiteId = wpSite.id;
        if (destinationOverride) latestJobs[latestIdx].destination = destination;
        if (hierarchyOverride) {
          latestJobs[latestIdx].hierarchy = hierarchy;
          latestJobs[latestIdx].level = hierarchy.grade;
          latestJobs[latestIdx].subject = hierarchy.subject;
        }
        latestJobs[latestIdx].updatedAt = nowTs;
        writeNotesJobsStore(latestJobs);
        job = latestJobs[latestIdx];
      } else {
        job.updatedAt = nowTs;
        jobs[idx] = job;
        writeNotesJobsStore(jobs);
      }
      publishedCount++;
    } catch (err: any) {
      failedCount++;
      errors.push(`${unitRes.subStrandCode} ${unitRes.title}: ${err?.message || "Publish failed"}`);
    }
  }

  // Second Pass: Rewrite predicted 0.0 Subject Hub links, <nav class="lesson-navigation">, & cross-links using exact live WP URLs
  if (slugToLiveUrl.size > 0) {
    for (let i = 0; i < job.results.length; i++) {
      const unitRes = job.results[i];
      if (!unitRes.wpPostId || !unitRes.contentHtml) continue;
      const unitHost = normalizeCatalogHost(unitRes.publishedUrl || unitRes.wpSiteUrl);
      if (targetSiteHost && unitHost && unitHost !== targetSiteHost) continue;

      const isHubUnit = unitRes.subStrandCode === "0.0";
      if (!isHubUnit && targetSet && !targetSet.has(unitRes.unitId) && !slugToLiveUrl.has(unitRes.slug)) {
        continue;
      }

      const rewrittenPass = rewriteHtmlWithLiveUrls({
        html: unitRes.contentHtml,
        slugToLiveUrl,
        endpoints,
        destination,
        urlBasePrefix: job.urlBasePrefix,
        resolvedParentPageSlug,
      });

      if (rewrittenPass.changed) {
        const targetRestBase = encodeURIComponent(unitRes.wpPostEndpoint || endpoints.restBase);
        await fetch(`${cleanWpUrl}/wp-json/wp/v2/${targetRestBase}/${unitRes.wpPostId}`, {
          method: "PUT",
          headers: jsonHeaders,
          body: JSON.stringify({ content: rewrittenPass.html }),
        }).catch(() => {});
        job.results[i] = {
          ...unitRes,
          contentHtml: rewrittenPass.html,
          wordCount: countWords(rewrittenPass.html),
          lastWpSyncAt: Date.now(),
        };
      }
    }
  }

  const finalJobs = readNotesJobsStore();
  const finalIdx = finalJobs.findIndex((j) => j.id === jobId);
  if (finalIdx !== -1) {
    for (let i = 0; i < job.results.length; i++) {
      if (job.results[i]?.wpPostId) {
        finalJobs[finalIdx].results[i] = job.results[i];
      }
    }
    finalJobs[finalIdx].targetSiteId = wpSite.id;
    finalJobs[finalIdx].updatedAt = Date.now();
    writeNotesJobsStore(finalJobs);
    job = finalJobs[finalIdx];
  } else {
    job.updatedAt = Date.now();
    jobs[idx] = job;
    writeNotesJobsStore(jobs);
  }

  if (publishStatus === "publish" && wpSite.indexNowKey && wpSite.autoIndexNow !== false && slugToLiveUrl.size > 0) {
    try {
      await submitIndexNowAndPingSitemap({
        urls: Array.from(slugToLiveUrl.values()),
        siteUrl: cleanWpUrl,
        indexNowKey: wpSite.indexNowKey,
        sitemapUrl: wpSite.sitemapUrl,
      });
    } catch (idxErr: any) {
      console.warn("Notes series IndexNow ping notice:", idxErr?.message || idxErr);
    }
  }

  return {
    job: toPublicNotesJob(job),
    publishedCount,
    failedCount,
    errors,
  };
}

// ---------------------------------------------------------------------------
// Master JSON In-Place Editing, Preflight Lint/Repair & Dry-Run Diagram Helpers
// ---------------------------------------------------------------------------

export function getNotesUnitForAction(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
}): {
  job: NotesGenerationJob;
  unit: NotesGenerationUnitResult;
  apiKey: string;
} {
  const jobs = readNotesJobsStore();
  const job = jobs.find((j) => j.id === params.jobId);
  if (!job) throw new Error("Notes generation job not found.");
  if (!params.isSuperAdmin && job.userId !== params.userId) throw new Error("Forbidden.");
  const unit = job.results.find((r) => r.unitId === params.unitId);
  if (!unit) throw new Error("Lesson unit not found.");
  const apiKey =
    job.customGeminiApiKey ||
    job.optimization?.aiProviders?.find((p) => p.type === "gemini" && p.apiKey)?.apiKey ||
    process.env.GEMINI_API_KEY ||
    process.env.API_KEY ||
    "";
  return { job: toPublicNotesJob(job), unit, apiKey };
}

export function ensureUnitMasterDoc(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
}) {
  const { job, unit } = getNotesUnitForAction(params);
  const masterDoc =
    unit.masterDoc ||
    buildMasterDocFromUnit({
      unit,
      level: job.hierarchy?.grade || job.level,
      subject: job.hierarchy?.subject || job.subject,
      siteName: job.siteName || "Teacher.co.ke",
    });
  const lintReport = unit.lintReport || runLocalPreflightLinter({ unit, masterDoc });
  return { job, unit: { ...unit, masterDoc, lintReport }, masterDoc, lintReport };
}

export async function editUnitSectionInPlaceApi(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
  sectionId: string;
  action: InPlaceSectionAction;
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
  const { job, unit, apiKey } = getNotesUnitForAction(params);
  const masterDoc =
    unit.masterDoc ||
    buildMasterDocFromUnit({
      unit,
      level: job.hierarchy?.grade || job.level,
      subject: job.hierarchy?.subject || job.subject,
      siteName: job.siteName || "Teacher.co.ke",
    });

  const edited = await editMasterDocSectionInPlace({
    masterDoc,
    unit,
    sessionId: job.sessionId || job.id,
    sectionId: params.sectionId,
    action: params.action,
    customInstruction: params.customInstruction,
    difficultyMix: params.difficultyMix,
    diagramPayload: params.diagramPayload,
    apiKey,
    designTheme: job.designTheme,
    modelMode: job.modelMode,
  });

  if (edited.promptTokens > 0 || edited.candidatesTokens > 0) {
    recordServerAiUsage({
      userId: job.userId,
      model: edited.modelUsed,
      taskType: "article_short",
      source: "notes_worker",
      promptTokens: edited.promptTokens,
      candidatesTokens: edited.candidatesTokens,
      hasCustomKey: Boolean(apiKey),
      ...(edited.apiKeyTier ? { apiKeyTier: edited.apiKeyTier } : {}),
    });
  }

  const jobs = readNotesJobsStore();
  const jIdx = jobs.findIndex((j) => j.id === params.jobId);
  if (jIdx === -1) throw new Error("Job not found.");
  const uIdx = jobs[jIdx].results.findIndex((r) => r.unitId === params.unitId);
  if (uIdx === -1) throw new Error("Unit not found.");

  const updatedUnit: NotesGenerationUnitResult = {
    ...jobs[jIdx].results[uIdx],
    contentHtml: edited.contentHtml,
    wordCount: countWords(edited.contentHtml),
    mediaPlacements: edited.mediaPlacements,
    mediaCount: edited.mediaPlacements.length,
    featuredImageUrl:
      edited.mediaPlacements[0]?.pngUrl ||
      edited.mediaPlacements[0]?.url ||
      jobs[jIdx].results[uIdx].featuredImageUrl,
    masterDoc: edited.masterDoc,
    lintReport: edited.lintReport,
    promptTokens: (jobs[jIdx].results[uIdx].promptTokens || 0) + edited.promptTokens,
    candidatesTokens: (jobs[jIdx].results[uIdx].candidatesTokens || 0) + edited.candidatesTokens,
  };

  jobs[jIdx].results[uIdx] = updatedUnit;
  jobs[jIdx].totalPromptTokens = (jobs[jIdx].totalPromptTokens || 0) + edited.promptTokens;
  jobs[jIdx].totalCandidatesTokens = (jobs[jIdx].totalCandidatesTokens || 0) + edited.candidatesTokens;
  jobs[jIdx].updatedAt = Date.now();
  writeNotesJobsStore(jobs);

  return { job: toPublicNotesJob(jobs[jIdx]), unit: updatedUnit };
}

export function restoreUnitMasterDocVersionApi(params: {
  jobId: string;
  unitId: string;
  versionId: string;
  userId: string;
  isSuperAdmin?: boolean;
}): { job: NotesGenerationJob; unit: NotesGenerationUnitResult } {
  const { job, unit, masterDoc } = ensureUnitMasterDoc(params);
  const restoredDoc = restoreMasterDocVersion(masterDoc, params.versionId);
  const restoredHtml = restoredDoc.sections
    .map((s) => s.bodyHtml)
    .concat(
      [
        restoredDoc.end_matter.summaryHtml,
        restoredDoc.end_matter.checklistHtml,
        restoredDoc.end_matter.glossaryHtml,
        restoredDoc.end_matter.mixedExamHtml,
      ].filter(Boolean)
    )
    .join("\n\n")
    .trim();

  const lintReport = runLocalPreflightLinter({
    unit: { ...unit, contentHtml: restoredHtml },
    masterDoc: restoredDoc,
  });

  const jobs = readNotesJobsStore();
  const jIdx = jobs.findIndex((j) => j.id === params.jobId);
  if (jIdx === -1) throw new Error("Job not found.");
  const uIdx = jobs[jIdx].results.findIndex((r) => r.unitId === params.unitId);
  if (uIdx === -1) throw new Error("Unit not found.");

  const updatedUnit: NotesGenerationUnitResult = {
    ...jobs[jIdx].results[uIdx],
    contentHtml: restoredHtml,
    wordCount: countWords(restoredHtml),
    masterDoc: restoredDoc,
    lintReport,
  };
  jobs[jIdx].results[uIdx] = updatedUnit;
  jobs[jIdx].updatedAt = Date.now();
  writeNotesJobsStore(jobs);

  return { job: toPublicNotesJob(jobs[jIdx]), unit: updatedUnit };
}

export async function runUnitPreflightLintAndRepairApi(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
  repair?: boolean;
}): Promise<{ job: NotesGenerationJob; unit: NotesGenerationUnitResult }> {
  const { job, unit, apiKey } = getNotesUnitForAction(params);
  let masterDoc =
    unit.masterDoc ||
    buildMasterDocFromUnit({
      unit,
      level: job.hierarchy?.grade || job.level,
      subject: job.hierarchy?.subject || job.subject,
      siteName: job.siteName || "Teacher.co.ke",
    });

  let updatedHtml = unit.contentHtml || "";
  let lintReport = runLocalPreflightLinter({ unit, masterDoc });

  if (params.repair) {
    const repaired = await repairPreflightIssues({
      masterDoc,
      unit,
      apiKey,
      modelMode: job.modelMode,
    });
    masterDoc = repaired.masterDoc;
    lintReport = repaired.lintReport;
    updatedHtml = repaired.html;
  }

  const jobs = readNotesJobsStore();
  const jIdx = jobs.findIndex((j) => j.id === params.jobId);
  if (jIdx === -1) throw new Error("Job not found.");
  const uIdx = jobs[jIdx].results.findIndex((r) => r.unitId === params.unitId);
  if (uIdx === -1) throw new Error("Unit not found.");

  const updatedUnit: NotesGenerationUnitResult = {
    ...jobs[jIdx].results[uIdx],
    contentHtml: updatedHtml,
    wordCount: countWords(updatedHtml),
    masterDoc,
    lintReport,
  };
  jobs[jIdx].results[uIdx] = updatedUnit;
  jobs[jIdx].updatedAt = Date.now();
  writeNotesJobsStore(jobs);

  return { job: toPublicNotesJob(jobs[jIdx]), unit: updatedUnit };
}

export async function approveDryRunDiagramsApi(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
  proposals: DryRunDiagramProposal[];
}): Promise<{ job: NotesGenerationJob; unit: NotesGenerationUnitResult }> {
  const { job, unit, apiKey } = getNotesUnitForAction(params);
  if (!unit.contentHtml) throw new Error("Unit HTML is empty.");

  const diagrams = await generateOriginalSvgDiagrams({
    sessionId: job.sessionId || job.id,
    unitTitle: unit.title,
    grade: job.hierarchy?.grade || job.level,
    subject: job.hierarchy?.subject || job.subject,
    strandTitle: unit.canonicalStrandTitle || unit.strandTitle,
    contentHtml: unit.contentHtml,
    designTheme: job.designTheme,
    siteName: job.siteName,
    siteLogoUrl: job.siteLogoUrl,
    apiKey,
    approvedProposals: params.proposals,
    allowAiRasterImages: true,
  });

  const injectedHtml = stripUnreplacedFigureAnchors(
    injectOriginalDiagramsIntoHtml({
      contentHtml: unit.contentHtml,
      diagrams,
      replaceExisting: true,
    })
  );
  const newPlacements = diagrams.map((d) => d.placement);
  const masterDoc = buildMasterDocFromUnit({
    unit: { ...unit, contentHtml: injectedHtml, mediaPlacements: newPlacements },
    level: job.hierarchy?.grade || job.level,
    subject: job.hierarchy?.subject || job.subject,
    siteName: job.siteName || "Teacher.co.ke",
  });
  const lintReport = runLocalPreflightLinter({
    unit: { ...unit, contentHtml: injectedHtml, mediaPlacements: newPlacements },
    masterDoc,
  });

  const jobs = readNotesJobsStore();
  const jIdx = jobs.findIndex((j) => j.id === params.jobId);
  if (jIdx === -1) throw new Error("Job not found.");
  const uIdx = jobs[jIdx].results.findIndex((r) => r.unitId === params.unitId);
  if (uIdx === -1) throw new Error("Unit not found.");

  const updatedUnit: NotesGenerationUnitResult = {
    ...jobs[jIdx].results[uIdx],
    contentHtml: injectedHtml,
    wordCount: countWords(injectedHtml),
    mediaPlacements: newPlacements,
    mediaCount: newPlacements.length,
    featuredImageUrl: newPlacements[0]?.pngUrl || newPlacements[0]?.url || unit.featuredImageUrl,
    dryRunDiagrams: undefined,
    masterDoc,
    lintReport,
  };
  jobs[jIdx].results[uIdx] = updatedUnit;
  jobs[jIdx].updatedAt = Date.now();
  writeNotesJobsStore(jobs);

  return { job: toPublicNotesJob(jobs[jIdx]), unit: updatedUnit };
}

export function saveUnitSecondaryResourcesApi(params: {
  jobId: string;
  unitId: string;
  userId: string;
  isSuperAdmin?: boolean;
  secondaryResources: SecondaryResourcesBundle;
  cachedTokensSaved?: number;
}): { job: NotesGenerationJob; unit: NotesGenerationUnitResult } {
  const jobs = readNotesJobsStore();
  const jIdx = jobs.findIndex((j) => j.id === params.jobId);
  if (jIdx === -1) throw new Error("Job not found.");
  if (!params.isSuperAdmin && jobs[jIdx].userId !== params.userId) throw new Error("Forbidden.");
  const uIdx = jobs[jIdx].results.findIndex((r) => r.unitId === params.unitId);
  if (uIdx === -1) throw new Error("Unit not found.");

  const prev = jobs[jIdx].results[uIdx].secondaryResources || {};
  const nextBundle: SecondaryResourcesBundle = {
    ...prev,
    ...params.secondaryResources,
    updatedAt: Date.now(),
  };

  jobs[jIdx].results[uIdx] = {
    ...jobs[jIdx].results[uIdx],
    secondaryResources: nextBundle,
  };
  if (typeof params.cachedTokensSaved === "number" && params.cachedTokensSaved > 0) {
    jobs[jIdx].cachedTokensSaved = (jobs[jIdx].cachedTokensSaved || 0) + params.cachedTokensSaved;
  }
  jobs[jIdx].updatedAt = Date.now();
  writeNotesJobsStore(jobs);

  return { job: toPublicNotesJob(jobs[jIdx]), unit: jobs[jIdx].results[uIdx] };
}

/**
 * Resumes / retries ONLY the failed (`!`) sub-sections inside an already-completed unit
 * (e.g. when a long Term 1–3 PDF hit a mid-run rate/token limit around section 8.4.3),
 * splicing regenerated sections cleanly in place and persisting after each section.
 */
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
  const { job, unit, apiKey } = getNotesUnitForAction(params);
  if (!apiKey) {
    throw new Error("Gemini API key is missing on the server.");
  }

  const subSections: NotesSubSectionProgress[] = Array.isArray(unit.subSections)
    ? unit.subSections.map((s) => ({ ...s }))
    : [];
  const failedIndices = subSections
    .map((s, idx) => (s.status === "error" || s.status === "pending" ? idx : -1))
    .filter((idx) => idx >= 0);

  if (failedIndices.length === 0) {
    return {
      job,
      unit,
      retriedCount: 0,
      remainingErrors: 0,
    };
  }

  const session = loadStoredSession(job.sessionId);
  const storedUnit = session?.units.find((u) => u.id === unit.unitId);
  const numberedSections = storedUnit
    ? extractNumberedSections(storedUnit.rawText, unit.subStrandCode, unit.title)
    : [];

  const internalJob = readNotesJobsStore().find((j) => j.id === params.jobId);
  const opt = mergeOptimizationSettings({
    ...(internalJob?.optimization || {}),
    level: job.modelMode || internalJob?.optimization?.level || "balanced",
  });
  const quota = getQuotaStatus({
    freeDailyTokenLimit: opt.freeDailyTokenLimit,
    freeDailyRequestLimit: opt.freeDailyRequestLimit,
  });
  const activeGeminiProvider =
    opt.aiProviders?.find((p) => p.type === "gemini" && p.isEnabled) || DEFAULT_GEMINI_PROVIDER;
  const selection = selectModelAndThinking({
    provider: activeGeminiProvider,
    optimization: opt,
    taskType: "article_long",
    targetWordCount: 1800,
    quota,
  });
  let effectiveModel = selection.model;
  let retryUsedPaidKey = false;
  let retryUsedFreeKey = false;
  const customRetryPaidKey =
    internalJob?.customGeminiApiKey ||
    internalJob?.optimization?.aiProviders?.find((p) => p.type === "gemini" && p.apiKey)?.apiKey;

  const originalityMode: NotesOriginalityMode = job.originalityMode || "preserve";
  const systemInstructionText =
    originalityMode === "rewrite"
      ? NOTES_ORIGINAL_REWRITE_INSTRUCTION
      : NOTES_CURRICULUM_SYSTEM_INSTRUCTION;

  const activeGenSettings: NotesGenerationSettings = {
    limitImagesPerDocument: false,
    maxImages: 200,
    imageDistributionMode: "auto",
    dryRunDiagrams: false,
    workedExamplesMode: "auto",
    customWorkedExamplesCount: 4,
    includeSubStrandExercises: true,
    subStrandExercisesCount: 5,
    assessmentTasksMode: "auto",
    assessmentTasksCount: 5,
    includeAnswerKey: true,
    queueAsBatchJob: false,
    ...(job.generationSettings || {}),
  };

  const workedPolicyText = buildWorkedExamplesPolicyText(
    activeGenSettings.workedExamplesMode,
    activeGenSettings.customWorkedExamplesCount
  );
  const subExercisePolicy = buildSubStrandExercisePolicyText(activeGenSettings);
  const hierarchy = job.hierarchy || {
    resourceType: "Study Notes",
    schoolLevel: "Senior School (Grade 10-12)",
    grade: job.level,
    subject: job.subject,
  };
  const canonicalStrand = normalizeCanonicalStrand(unit.strandCode, unit.strandTitle);

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const callWithRetry = async (contents: string, reqConfig: any) => {
    const delays = [2000, 5000, 10000];
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        const { response: wfRes, keyTier: wfTier } = await generateContentWithWaterfall({
          model: effectiveModel,
          contents,
          config: reqConfig,
          customPaidApiKey: customRetryPaidKey,
        });
        if (wfTier === "PAID") retryUsedPaidKey = true;
        else retryUsedFreeKey = true;
        return wfRes;
      } catch (err: any) {
        const info = classifyGeminiApiError(err);
        if (info.isCreditDepleted) {
          markServerCreditDepleted();
          throw new Error(info.shortMessage);
        }
        if (info.hardAbort) {
          throw new Error(info.shortMessage);
        }
        if (info.isTransient && attempt < delays.length) {
          if (info.isRateLimit) markServerRateLimited();
          await sleep(delays[attempt]);
          continue;
        }
        if (info.isTransient && effectiveModel !== "gemini-3.1-flash-lite") {
          effectiveModel = "gemini-3.1-flash-lite";
          const { thinkingConfig: _t, ...fallbackCfg } = reqConfig;
          let lastFbErr: any = err;
          for (let fTry = 0; fTry < 2; fTry++) {
            await sleep(fTry === 0 ? 2500 : 5000);
            try {
              const { response: fbRes, keyTier: fbTier } = await generateContentWithWaterfall({
                model: effectiveModel,
                contents,
                config: fallbackCfg,
                customPaidApiKey: customRetryPaidKey,
              });
              if (fbTier === "PAID") retryUsedPaidKey = true;
              else retryUsedFreeKey = true;
              if (fbRes?.text?.trim()) return fbRes;
            } catch (fbErr) {
              const fbInfo = classifyGeminiApiError(fbErr);
              if (fbInfo.isCreditDepleted) {
                markServerCreditDepleted();
                throw new Error(fbInfo.shortMessage);
              }
              if (fbInfo.hardAbort) {
                throw new Error(fbInfo.shortMessage);
              }
              lastFbErr = fbErr;
            }
          }
          throw lastFbErr;
        }
        throw err;
      }
    }
    throw new Error("Exhausted retry attempts.");
  };

  let workingHtml = unit.contentHtml || "";
  let retriedCount = 0;
  let addedPromptTokens = 0;
  let addedCandidatesTokens = 0;
  const RETRY_WAVE_SIZE = 3;
  const kicdCompact = job.kicdReference
    ? `KICD: ${[job.kicdReference.strand, job.kicdReference.subStrand].filter(Boolean).join(" › ")}`
    : "";

  for (let wStart = 0; wStart < failedIndices.length; wStart += RETRY_WAVE_SIZE) {
    const waveIndices = failedIndices.slice(wStart, wStart + RETRY_WAVE_SIZE);
    let sawRateLimit = false;
    let wavePromptTok = 0;
    let waveCandTok = 0;

    const waveResults = await Promise.all(
      waveIndices.map(async (sIdx, localIdx) => {
        if (localIdx > 0) await sleep(localIdx * 450);
        const subMeta = subSections[sIdx];
        const matchedSec =
          numberedSections[sIdx] &&
          (!subMeta.code || numberedSections[sIdx].code === subMeta.code)
            ? numberedSections[sIdx]
            : numberedSections.find(
                (n) =>
                  (subMeta.code && n.code === subMeta.code) ||
                  n.title.toLowerCase().trim() === subMeta.title.toLowerCase().trim()
              );

        const secCode = matchedSec?.code || subMeta.code || "";
        const secTitle = matchedSec?.title || subMeta.title || "Section";
        const displayHeading = secCode ? `${secCode} ${secTitle}` : secTitle;
        const isParentOverview = Boolean(matchedSec?.isParentOverview);
        const sourceBody = matchedSec?.body || "";
        const sectionWordCount = Math.max(250, sourceBody.split(/\s+/).filter(Boolean).length);

        const sectionPrompt = isParentOverview
          ? [
              `LEVEL: ${hierarchy.grade || job.level} | SUBJECT: ${hierarchy.subject || job.subject} | STRAND: ${canonicalStrand.canonicalLabel}`,
              `SECTION: ${displayHeading}`,
              `PARENT_OVERVIEW_MODE: Write ONLY 1 brief introductory paragraph (2–3 sentences, 45–85 words) after <h2>${displayHeading}</h2>.`,
              sourceBody ? `SOURCE_OVERVIEW:\n${sourceBody.slice(0, 2800)}` : "",
            ]
              .filter(Boolean)
              .join("\n")
          : [
              `MODE: ${
                originalityMode === "rewrite"
                  ? "ORIGINAL_REWRITE (fresh prose, Kenyan examples, full depth)"
                  : "PRESERVE (retain exact facts, formulas, tables, worked examples; polish HTML)"
              }`,
              `LEVEL: ${hierarchy.grade || job.level} | SUBJECT: ${hierarchy.subject || job.subject} | STRAND: ${canonicalStrand.canonicalLabel}`,
              `SECTION: ${displayHeading}`,
              `TARGET_DEPTH: Complete textbook notes (~${Math.max(
                240,
                Math.round(sectionWordCount * 0.95)
              )}–${Math.max(420, Math.round(sectionWordCount * 1.3))} words).`,
              kicdCompact,
              `RULES:`,
              `1. Start with <h2>${displayHeading}</h2>.`,
              `2. ${workedPolicyText}`,
              subExercisePolicy ? `3. ${subExercisePolicy}` : "",
              `4. Use semantic <sub>/<sup> and <table>. Finish every sentence completely.`,
              !(activeGenSettings.limitImagesPerDocument || activeGenSettings.imageDistributionMode === "custom") ||
              activeGenSettings.maxImages > 0
                ? `5. Where a diagram helps, emit <p>[[FIG:${(secCode || `SEC_${sIdx + 1}`).replace(/[^a-zA-Z0-9.]/g, "_")}_SHORT_TOPIC|Caption: Concise student caption]]</p>.`
                : "",
              sourceBody ? `SOURCE_NOTES:\n${sourceBody.slice(0, 24000)}` : "",
            ]
              .filter(Boolean)
              .join("\n");

        const secConfig: any = {
          systemInstruction: systemInstructionText,
          responseMimeType: "application/json",
          responseSchema: NOTES_SECTION_RESPONSE_SCHEMA,
          maxOutputTokens: isParentOverview ? 2048 : 12288,
        };
        if (supportsThinkingLevel(effectiveModel)) {
          secConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }

        try {
          const secRes = await callWithRetry(sectionPrompt, secConfig);
          let pTok = secRes.usageMetadata?.promptTokenCount || Math.round(sourceBody.length / 4);
          let cTok = secRes.usageMetadata?.candidatesTokenCount || 0;
          let finishReason = secRes.candidates?.[0]?.finishReason;
          const rawSecText = secRes.text || "";
          let secHtml = "";
          try {
            const secParsed = safeParseJson(rawSecText);
            secHtml = sanitizeGeneratedHtml(secParsed?.section_html || "");
          } catch {
            secHtml = sanitizeGeneratedHtml(extractPartialJsonStringField(rawSecText, "section_html"));
          }
          if (!secHtml) throw new Error("Empty section HTML returned.");
          if (isParentOverview) {
            secHtml = keepParentOverviewIntroOnly(secHtml, secCode, secTitle);
          } else if (isHtmlTruncated(secHtml, finishReason)) {
            // Auto-continue truncated retried section so it finishes cleanly
            for (let contAttempt = 0; contAttempt < 2; contAttempt++) {
              if (!isHtmlTruncated(secHtml, finishReason)) break;
              try {
                const contRes = await callWithRetry(
                  [
                    `Continue "${displayHeading}" seamlessly from where it stopped until completely finished with proper punctuation and closing tags.`,
                    `Output ONLY remaining HTML inside {"section_html": "..."}.`,
                    `TAIL:\n${secHtml.slice(-2000)}`,
                    sourceBody ? `SOURCE_TAIL:\n${sourceBody.slice(-8000)}` : "",
                  ]
                    .filter(Boolean)
                    .join("\n"),
                  secConfig
                );
                pTok += contRes.usageMetadata?.promptTokenCount || 0;
                cTok += contRes.usageMetadata?.candidatesTokenCount || 0;
                finishReason = contRes.candidates?.[0]?.finishReason;
                const contRaw = contRes.text || "";
                let contHtml = "";
                try {
                  contHtml = sanitizeGeneratedHtml(safeParseJson(contRaw)?.section_html || "");
                } catch {
                  contHtml = sanitizeGeneratedHtml(extractPartialJsonStringField(contRaw, "section_html"));
                }
                if (!contHtml) break;
                secHtml = mergeHtmlContinuation(secHtml, contHtml);
              } catch {
                break;
              }
            }
          }
          return {
            ok: true as const,
            sIdx,
            secCode,
            secTitle,
            secHtml,
            pTok,
            cTok,
          };
        } catch (err: any) {
          const info = classifyGeminiApiError(err);
          if (info.isRateLimit) sawRateLimit = true;
          console.warn(`[notesJobWorker] Retry failed at section ${displayHeading}:`, info.shortMessage);
          return {
            ok: false as const,
            sIdx,
            hardAbort: info.hardAbort,
            error: info.shortMessage,
          };
        }
      })
    );

    let waveSucceeded = 0;
    let shouldAbort = false;
    let failedErrorUpdated = false;
    for (const r of waveResults) {
      if (!r.ok) {
        subSections[r.sIdx] = {
          ...subSections[r.sIdx],
          status: "error",
          error: r.error,
        };
        failedErrorUpdated = true;
        if (r.hardAbort) shouldAbort = true;
        continue;
      }
      const escapedCode = r.secCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const escapedTitle = r.secTitle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const h2Re = r.secCode
        ? new RegExp(`<h2\\b[^>]*>[^<]*\\b${escapedCode}\\b[\\s\\S]*?<\\/h2>`, "i")
        : new RegExp(`<h2\\b[^>]*>[^<]*${escapedTitle}[\\s\\S]*?<\\/h2>`, "i");
      const h2Match = workingHtml.match(h2Re);
      if (h2Match && typeof h2Match.index === "number") {
        const startIdx = h2Match.index;
        const afterH2 = startIdx + h2Match[0].length;
        const nextH2Offset = workingHtml.slice(afterH2).search(/<h2\b/i);
        const endIdx = nextH2Offset >= 0 ? afterH2 + nextH2Offset : workingHtml.length;
        workingHtml = `${workingHtml.slice(0, startIdx)}${r.secHtml}\n\n${workingHtml.slice(endIdx)}`;
      } else {
        workingHtml = `${workingHtml}\n\n${r.secHtml}`;
      }

      subSections[r.sIdx] = {
        ...subSections[r.sIdx],
        status: "done",
        wordCount: countWords(r.secHtml),
        error: undefined,
      };
      retriedCount++;
      waveSucceeded++;
      wavePromptTok += r.pTok;
      waveCandTok += r.cTok;
      addedPromptTokens += r.pTok;
      addedCandidatesTokens += r.cTok;
    }

    if (waveSucceeded > 0) {
      workingHtml = renumberWorkedExamplesBySubStrand(stripUnreplacedFigureAnchors(workingHtml));
      const liveMasterDoc = buildMasterDocFromUnit({
        unit: { ...unit, contentHtml: workingHtml },
        level: hierarchy.grade || job.level,
        subject: hierarchy.subject || job.subject,
        siteName: job.siteName || "Teacher.co.ke",
      });
      const liveLint = runLocalPreflightLinter({
        unit: { ...unit, contentHtml: workingHtml },
        masterDoc: liveMasterDoc,
      });

      const retryKeyTier: GeminiKeyTier | undefined = retryUsedPaidKey
        ? "PAID"
        : retryUsedFreeKey
          ? "FREE"
          : undefined;
      const ledgerEntry = recordServerAiUsage({
        userId: job.userId,
        model: effectiveModel,
        taskType: "article_long",
        source: "notes_worker",
        promptTokens: wavePromptTok,
        candidatesTokens: waveCandTok,
        hasCustomKey: Boolean(customRetryPaidKey),
        ...(retryKeyTier ? { apiKeyTier: retryKeyTier } : {}),
      });

      const jobs = readNotesJobsStore();
      const jIdx = jobs.findIndex((j) => j.id === params.jobId);
      if (jIdx !== -1) {
        const uIdx = jobs[jIdx].results.findIndex((r) => r.unitId === params.unitId);
        if (uIdx !== -1) {
          jobs[jIdx].results[uIdx] = {
            ...jobs[jIdx].results[uIdx],
            contentHtml: workingHtml,
            wordCount: countWords(workingHtml),
            subSections: subSections.map((s) => ({ ...s })),
            masterDoc: liveMasterDoc,
            lintReport: liveLint,
            promptTokens: (jobs[jIdx].results[uIdx].promptTokens || 0) + wavePromptTok,
            candidatesTokens: (jobs[jIdx].results[uIdx].candidatesTokens || 0) + waveCandTok,
          };
          jobs[jIdx].totalPromptTokens = (jobs[jIdx].totalPromptTokens || 0) + wavePromptTok;
          jobs[jIdx].totalCandidatesTokens = (jobs[jIdx].totalCandidatesTokens || 0) + waveCandTok;
          jobs[jIdx].estimatedCost = Number(
            ((jobs[jIdx].estimatedCost || 0) + (ledgerEntry?.estimatedCost || 0)).toFixed(6)
          );
          jobs[jIdx].updatedAt = Date.now();
          writeNotesJobsStore(jobs);
        }
      }
    } else if (failedErrorUpdated) {
      const jobs = readNotesJobsStore();
      const jIdx = jobs.findIndex((j) => j.id === params.jobId);
      if (jIdx !== -1) {
        const uIdx = jobs[jIdx].results.findIndex((r) => r.unitId === params.unitId);
        if (uIdx !== -1) {
          jobs[jIdx].results[uIdx] = {
            ...jobs[jIdx].results[uIdx],
            subSections: subSections.map((s) => ({ ...s })),
          };
          jobs[jIdx].updatedAt = Date.now();
          writeNotesJobsStore(jobs);
        }
      }
    }

    if (shouldAbort) break;
    if (wStart + RETRY_WAVE_SIZE < failedIndices.length) {
      await sleep(sawRateLimit ? 4200 : 2200);
    }
  }

  const finalJobs = readNotesJobsStore();
  const fjIdx = finalJobs.findIndex((j) => j.id === params.jobId);
  const finalJob = fjIdx !== -1 ? toPublicNotesJob(finalJobs[fjIdx]) : job;
  const finalUnit =
    finalJob.results.find((r) => r.unitId === params.unitId) || {
      ...unit,
      contentHtml: workingHtml,
      subSections,
    };
  const remainingErrors = (finalUnit.subSections || []).filter(
    (s) => s.status === "error" || s.status === "pending"
  ).length;

  return {
    job: finalJob,
    unit: finalUnit,
    retriedCount,
    remainingErrors,
  };
}

