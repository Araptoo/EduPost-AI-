import crypto from "crypto";
import fs from "fs";
import path from "path";
import { DiagramLibraryEntry, HybridDiagramType, NotesMediaPlacement } from "../src/types";

const LIBRARY_FILE = path.resolve(process.cwd(), "data", "diagram-library.json");

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "from", "this", "into", "diagram",
  "figure", "illustration", "showing", "overview", "grade", "notes", "lesson",
  "study", "kenya", "cbc", "cbe", "process", "structure", "system", "model",
  "prior", "knowledge", "introduction", "summary", "revision", "practice",
  "exercises", "self", "check", "meaning", "importance", "types", "type",
  "main", "uses", "effects", "factors", "methods", "steps", "properties",
  "control", "management", "common", "basic", "general", "chapter", "strand",
  "sub", "unit", "term", "school", "senior", "junior", "primary", "curriculum",
]);

function ensureDataDir(): void {
  const dir = path.dirname(LIBRARY_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function extractConceptKeywords(text: string): string[] {
  const tokens = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]+/g, " ")
    .split(/[\s_-]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
  return Array.from(new Set(tokens)).slice(0, 18);
}

export function readDiagramLibrary(): DiagramLibraryEntry[] {
  try {
    if (!fs.existsSync(LIBRARY_FILE)) return [];
    const raw = fs.readFileSync(LIBRARY_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeDiagramLibrary(entries: DiagramLibraryEntry[]): void {
  ensureDataDir();
  fs.writeFileSync(LIBRARY_FILE, JSON.stringify(entries.slice(0, 400), null, 2), "utf8");
}

export function searchDiagramLibrary(params: {
  subject?: string;
  query: string;
  diagramType?: HybridDiagramType;
  limit?: number;
}): { entry: DiagramLibraryEntry; score: number }[] {
  const entries = readDiagramLibrary();
  if (entries.length === 0) return [];

  const targetSubj = String(params.subject || "").toLowerCase().trim();
  const queryLower = String(params.query || "").toLowerCase();
  const queryIsIntro = /\b\d+\.0\.0\b|introduction\s*&?\s*prior\s*knowledge/i.test(queryLower);
  const queryKeywords = extractConceptKeywords(params.query);
  const querySet = new Set(queryKeywords);
  if (querySet.size === 0) return [];

  const scored: { entry: DiagramLibraryEntry; score: number }[] = [];

  for (const entry of entries) {
    // Never auto-reuse a generic "1.0.0 Introduction & Prior Knowledge" card for a specific sub-topic
    const entryTitleLower = String(entry.title || "").toLowerCase();
    const entryIsIntro = /\b\d+\.0\.0\b|introduction\s*&?\s*prior\s*knowledge/i.test(entryTitleLower);
    if (entryIsIntro && !queryIsIntro) continue;

    let score = 0;
    const entrySubj = String(entry.subject || "").toLowerCase().trim();
    // Avoid cross-subject pollution when both subjects are specified and clearly different
    if (targetSubj && entrySubj && entrySubj !== targetSubj && !entrySubj.includes(targetSubj) && !targetSubj.includes(entrySubj)) {
      continue;
    }

    const entryKw = new Set([
      ...(entry.conceptKeywords || []).map((k) => k.toLowerCase()).filter((k) => !STOPWORDS.has(k)),
      ...extractConceptKeywords(`${entry.title} ${entry.caption}`),
    ]);

    let overlap = 0;
    for (const qk of querySet) {
      if (entryKw.has(qk)) overlap++;
      else {
        for (const ek of entryKw) {
          if (ek.length >= 6 && qk.length >= 6 && (ek.includes(qk) || qk.includes(ek))) {
            overlap += 0.6;
            break;
          }
        }
      }
    }

    const coverage = overlap / Math.max(1, Math.min(querySet.size, entryKw.size || querySet.size));
    if (overlap >= 1.5 || (overlap >= 1 && coverage >= 0.5)) {
      score += overlap * 10;
      if (overlap >= 2) score += 6;
      if (targetSubj && entrySubj === targetSubj) score += 8;
      else if (targetSubj && entrySubj && (entrySubj.includes(targetSubj) || targetSubj.includes(entrySubj))) score += 5;
      if (params.diagramType && entry.diagramType === params.diagramType) score += 3;
      scored.push({ entry, score });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score || b.entry.usageCount - a.entry.usageCount)
    .slice(0, params.limit ?? 8);
}

export function findBestDiagramLibraryMatch(params: {
  subject?: string;
  query: string;
  minScore?: number;
}): DiagramLibraryEntry | null {
  const results = searchDiagramLibrary({
    subject: params.subject,
    query: params.query,
    limit: 1,
  });
  if (results.length === 0) return null;
  const minScore = params.minScore ?? 30;
  return results[0].score >= minScore ? results[0].entry : null;
}

export function saveDiagramToLibrary(params: {
  subject: string;
  grade?: string;
  diagramType: HybridDiagramType;
  title: string;
  caption: string;
  altText: string;
  seoFileName: string;
  steps?: string[];
  keyPoint?: string;
  imagePrompt?: string;
  pngUrl: string;
  svgUrl?: string;
  sourceType: "original_svg" | "ai_raster";
}): DiagramLibraryEntry {
  const entries = readDiagramLibrary();
  const conceptKeywords = extractConceptKeywords(`${params.title} ${params.caption} ${params.altText}`);
  const normalizedTitle = params.title.toLowerCase().trim();
  const normalizedSubj = (params.subject || "").toLowerCase().trim();

  const existingIdx = entries.findIndex(
    (e) =>
      e.subject.toLowerCase().trim() === normalizedSubj &&
      e.title.toLowerCase().trim() === normalizedTitle
  );

  const now = Date.now();
  if (existingIdx !== -1) {
    const updated: DiagramLibraryEntry = {
      ...entries[existingIdx],
      ...params,
      conceptKeywords: Array.from(new Set([...(entries[existingIdx].conceptKeywords || []), ...conceptKeywords])),
      usageCount: (entries[existingIdx].usageCount || 1) + 1,
      updatedAt: now,
    };
    entries[existingIdx] = updated;
    writeDiagramLibrary(entries);
    return updated;
  }

  const created: DiagramLibraryEntry = {
    id: `diaglib_${now}_${crypto.randomBytes(3).toString("hex")}`,
    subject: params.subject || "General",
    grade: params.grade,
    conceptKeywords,
    diagramType: params.diagramType,
    title: params.title,
    caption: params.caption,
    altText: params.altText,
    seoFileName: params.seoFileName,
    steps: params.steps,
    keyPoint: params.keyPoint,
    imagePrompt: params.imagePrompt,
    pngUrl: params.pngUrl,
    svgUrl: params.svgUrl,
    sourceType: params.sourceType,
    usageCount: 1,
    createdAt: now,
    updatedAt: now,
  };
  entries.unshift(created);
  writeDiagramLibrary(entries);
  return created;
}

export function incrementDiagramLibraryUsage(entryId: string): DiagramLibraryEntry | null {
  const entries = readDiagramLibrary();
  const idx = entries.findIndex((e) => e.id === entryId);
  if (idx === -1) return null;
  entries[idx] = {
    ...entries[idx],
    usageCount: (entries[idx].usageCount || 0) + 1,
    updatedAt: Date.now(),
  };
  writeDiagramLibrary(entries);
  return entries[idx];
}

export function libraryEntryToPlacement(
  entry: DiagramLibraryEntry,
  anchorId?: string,
  isFeatured = false
): NotesMediaPlacement {
  return {
    mediaId: `lib_${entry.id}_${crypto.randomBytes(2).toString("hex")}`,
    ...(anchorId ? { anchorId } : {}),
    seoFileName: entry.seoFileName,
    altText: entry.altText,
    caption: entry.caption,
    title: entry.title,
    diagramType: entry.diagramType,
    steps: entry.steps,
    keyPoint: entry.keyPoint,
    imagePrompt: entry.imagePrompt,
    reusedFromLibrary: true,
    libraryEntryId: entry.id,
    url: entry.pngUrl,
    pngUrl: entry.pngUrl,
    svgUrl: entry.svgUrl,
    sourceType: entry.sourceType,
    isFeatured,
  };
}
