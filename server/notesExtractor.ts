import crypto from "crypto";
import fs from "fs";
import path from "path";
import JSZip from "jszip";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import sharp from "sharp";
import * as XLSX from "xlsx";
import {
  NotesCurriculumHierarchy,
  NotesExtractionSession,
  NotesFileType,
  NotesInputMode,
  NotesLessonUnit,
  NotesMediaItem,
  NotesSplitMode,
} from "../src/types";
import {
  buildCleanExportFilename,
  buildCurriculumUnitSlug,
  buildDefaultHierarchy,
  computeSequentialMenuOrder,
  computeTargetWordCountForUnit,
  dedupeLeadGradeSubjectTitle,
  getKicdWeeklyBaseline,
  inferSchoolLevelFromGrade,
  normalizeCanonicalStrand,
  normalizeGradeLabel,
  normalizeSubStrandTitle,
  slugifyCurriculumText,
} from "../src/lib/curriculumHierarchy";
import { resolveKicdCurriculumBlueprint } from "./kicdBlueprintEngine";

const DATA_ROOT = path.resolve(process.cwd(), "data");
const SESSIONS_DIR = path.resolve(DATA_ROOT, "notes-sessions");
const MEDIA_ROOT = path.resolve(DATA_ROOT, "notes-media");

export interface StoredLessonUnit extends NotesLessonUnit {
  rawText: string;
}

export interface StoredNotesSession extends Omit<NotesExtractionSession, "units"> {
  units: StoredLessonUnit[];
  alignmentSource?: string;
  strandSequenceWarnings?: any[];
  resolvedBlueprint?: any;
}

function ensureDirs(): void {
  for (const dir of [DATA_ROOT, SESSIONS_DIR, MEDIA_ROOT]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

export function isValidSafeId(id: string): boolean {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{4,80}$/.test(id);
}

export function isValidMediaFileName(name: string): boolean {
  return (
    typeof name === "string" &&
    /^[a-zA-Z0-9._-]{3,140}\.(webp|png|jpg|jpeg|gif|svg)$/i.test(name) &&
    !name.includes("..")
  );
}

export function resolveSafeMediaPath(sessionId: string, fileName: string): string | null {
  if (!isValidSafeId(sessionId) || !isValidMediaFileName(fileName)) return null;
  const dir = path.resolve(MEDIA_ROOT, sessionId);
  const full = path.resolve(dir, path.basename(fileName));
  if (!full.startsWith(MEDIA_ROOT + path.sep)) return null;
  return full;
}

function resolveSessionPath(sessionId: string): string {
  if (!isValidSafeId(sessionId)) {
    throw new Error("Invalid session ID.");
  }
  ensureDirs();
  const full = path.resolve(SESSIONS_DIR, `${sessionId}.json`);
  if (!full.startsWith(SESSIONS_DIR + path.sep)) {
    throw new Error("Invalid session storage path.");
  }
  return full;
}

export function saveStoredSession(session: StoredNotesSession): void {
  const file = resolveSessionPath(session.id);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const payload = JSON.stringify(session);
  fs.writeFileSync(tmp, payload, "utf8");
  try {
    if (fs.existsSync(file)) {
      fs.copyFileSync(file, `${file}.bak`);
    }
  } catch {
    // non-fatal backup copy error
  }
  fs.renameSync(tmp, file);
}

export function loadStoredSession(sessionId: string): StoredNotesSession | null {
  try {
    const file = resolveSessionPath(sessionId);
    if (fs.existsSync(file)) {
      try {
        return JSON.parse(fs.readFileSync(file, "utf8")) as StoredNotesSession;
      } catch (parseErr) {
        console.warn(`[NotesExtractor] Session JSON unreadable for ${sessionId}, trying backup:`, (parseErr as any)?.message);
      }
    }
    const bak = `${file}.bak`;
    if (fs.existsSync(bak)) {
      return JSON.parse(fs.readFileSync(bak, "utf8")) as StoredNotesSession;
    }
    return null;
  } catch {
    return null;
  }
}

export function listStoredSessions(userId: string, includeAll = false): NotesExtractionSession[] {
  ensureDirs();
  try {
    const files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith(".json"));
    const list: NotesExtractionSession[] = [];
    for (const file of files) {
      try {
        const raw = fs.readFileSync(path.join(SESSIONS_DIR, file), "utf8");
        const parsed = JSON.parse(raw) as StoredNotesSession;
        if (!includeAll && parsed.userId !== userId) continue;
        list.push(toPublicSession(parsed));
      } catch {
        // skip corrupted session file
      }
    }
    return list.sort((a, b) => b.createdAt - a.createdAt).slice(0, 30);
  } catch {
    return [];
  }
}

export function deleteStoredSession(
  sessionId: string,
  userId: string,
  isSuperAdmin = false
): boolean {
  const existing = loadStoredSession(sessionId);
  if (!existing) return false;
  if (!isSuperAdmin && existing.userId !== userId) {
    throw new Error("Forbidden");
  }
  const file = resolveSessionPath(sessionId);
  if (fs.existsSync(file)) {
    fs.unlinkSync(file);
  }
  return true;
}

export function toPublicSession(session: StoredNotesSession): NotesExtractionSession {
  return {
    ...session,
    units: session.units.map(({ rawText, ...rest }) => ({
      ...rest,
      rawTextPreview: rawText.slice(0, 420),
    })),
  };
}

export function slugifyText(input: string, maxLen = 78): string {
  return slugifyCurriculumText(input, maxLen);
}

function countWords(text: string): number {
  const cleaned = text.replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.split(" ").length : 0;
}

function estimateTokens(text: string): number {
  return Math.max(50, Math.ceil(text.length / 4));
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}

function detectFileType(fileName: string): NotesFileType {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === ".pdf") return "pdf";
  if (ext === ".docx") return "docx";
  if (ext === ".pptx") return "pptx";
  if (ext === ".csv") return "csv";
  if (ext === ".xlsx" || ext === ".xls") return "xlsx";
  if (ext === ".txt" || ext === ".md") return "txt";
  throw new Error(`Unsupported file format "${ext || "unknown"}". Supported: PDF, Word (.docx), Excel (.xlsx/.xls/.csv), PowerPoint (.pptx), Text (.txt/.md).`);
}

function inferLevelAndSubject(fileName: string, openingText: string): { level: string; subject: string } {
  const combined = `${fileName.replace(/[_-]+/g, " ")}\n${openingText.slice(0, 1800)}`;

  let level = "Grade 11";
  const levelMatch =
    combined.match(/\b(Grade\s+\d{1,2}|Form\s+[1-4]|PP\s*[12]|Senior\s+School|Junior\s+School)\b/i);
  if (levelMatch) {
    level = levelMatch[1].replace(/\s+/g, " ").trim();
    level = level.charAt(0).toUpperCase() + level.slice(1);
  }

  const knownSubjects = [
    "Community Service Learning",
    "Sports and Recreation",
    "Physical Education",
    "Business Studies",
    "Computer Science",
    "Home Science",
    "Christian Religious Education",
    "Islamic Religious Education",
    "Hindu Religious Education",
    "Social Studies",
    "Integrated Science",
    "Pre-Technical Studies",
    "Creative Arts",
    "Music and Dance",
    "Theatre and Film",
    "Fine Arts",
    "Aviation Technology",
    "Power Mechanics",
    "Building Construction",
    "Drawing and Design",
    "Kenyan Sign Language",
    "Agriculture",
    "Mathematics",
    "Chemistry",
    "Biology",
    "Physics",
    "Geography",
    "History",
    "Kiswahili",
    "English",
    "French",
    "German",
    "Arabic",
  ];
  let subject = "Curriculum Notes";
  for (const s of knownSubjects) {
    if (new RegExp(`\\b${s.replace(/[-/]/g, "\\$&")}\\b`, "i").test(combined)) {
      subject = s;
      break;
    }
  }
  if (subject === "Curriculum Notes") {
    const cleanBase = path.basename(fileName, path.extname(fileName))
      .replace(/[_-]+/g, " ")
      .replace(/\b(complete|notes|term|grade|form|\d+|[a-f0-9]{8})\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleanBase.length >= 3) {
      subject = cleanBase.slice(0, 50);
    }
  }

  return { level, subject };
}

function stripPageArtifacts(pagesText: string[]): { cleanedPages: string[]; strippedCount: number } {
  let strippedCount = 0;
  const lineFreq = new Map<string, number>();

  for (const pageText of pagesText) {
    const seenOnPage = new Set<string>();
    const lines = pageText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const edgeLines = [...lines.slice(0, 3), ...lines.slice(-3)];
    for (const line of edgeLines) {
      const normalized = line.replace(/\d+/g, "#").toLowerCase();
      if (normalized.length >= 4 && normalized.length <= 120 && !seenOnPage.has(normalized)) {
        seenOnPage.add(normalized);
        lineFreq.set(normalized, (lineFreq.get(normalized) || 0) + 1);
      }
    }
  }

  const minRepeat = Math.max(4, Math.floor(pagesText.length * 0.35));

  const cleanedPages = pagesText.map((pageText) => {
    const outLines: string[] = [];
    for (const rawLine of pageText.split(/\r?\n/)) {
      let line = rawLine.trim();
      if (!line) continue;

      const beforeLen = line.length;
      line = line
        .replace(/Download this and other FREE materials from https?:\/\/\S+/gi, "")
        .replace(/\|\s*Page\s+\d+\s+of\s+\d+/gi, "")
        .replace(/^(?:P?age)\s+\d+\s+of\s+\d+\s*$/gi, "")
        .replace(/^\d{1,3}$/, "")
        .trim();

      if (line.length !== beforeLen) {
        strippedCount++;
      }
      if (!line) continue;

      const norm = line.replace(/\d+/g, "#").toLowerCase();
      if (
        pagesText.length >= 6 &&
        (lineFreq.get(norm) || 0) >= minRepeat &&
        !/^(STRAND|SUB-STRAND|CHAPTER|UNIT)\b/i.test(line)
      ) {
        strippedCount++;
        continue;
      }

      outLines.push(line);
    }
    return outLines.join("\n");
  });

  return { cleanedPages, strippedCount };
}

interface RawExtractedPage {
  locationLabel: string;
  pageNumber: number;
  text: string;
  mediaIds: string[];
}

function pdfImageToRawBuffer(obj: any): { buffer: Buffer; channels: 1 | 3 | 4; width: number; height: number } | null {
  if (!obj || !obj.width || !obj.height || !obj.data) return null;
  const width = Number(obj.width);
  const height = Number(obj.height);
  const data = obj.data as Uint8Array | Uint8ClampedArray;
  const pixelCount = width * height;

  if (obj.kind === 3 && data.length >= pixelCount * 4) {
    return { buffer: Buffer.from(data.subarray(0, pixelCount * 4)), channels: 4, width, height };
  }
  if (obj.kind === 2 && data.length >= pixelCount * 3) {
    return { buffer: Buffer.from(data.subarray(0, pixelCount * 3)), channels: 3, width, height };
  }
  if (obj.kind === 1) {
    // 1-bit grayscale packed MSB first
    const gray = Buffer.alloc(pixelCount);
    const rowBytes = Math.ceil(width / 8);
    if (data.length >= rowBytes * height) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const byteVal = data[y * rowBytes + (x >> 3)];
          const bit = (byteVal >> (7 - (x & 7))) & 1;
          gray[y * width + x] = bit ? 255 : 0;
        }
      }
      return { buffer: gray, channels: 1, width, height };
    }
    if (data.length >= pixelCount) {
      return { buffer: Buffer.from(data.subarray(0, pixelCount)), channels: 1, width, height };
    }
  }
  return null;
}

function buildCleanContextSnippet(rawText: string, maxLen = 480): string {
  const cleaned = String(rawText || "")
    .replace(/Download this and other FREE materials from https?:\/\/\S+/gi, " ")
    .replace(/^\s*(?:\|\s*)?Page\s+\d+\b(?:\s*\|)?/gim, " ")
    .replace(/\b\d+\s*\|\s*Page\s+\d+\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  const bounded = cleaned.slice(0, maxLen);
  const lastSentenceEnd = Math.max(
    bounded.lastIndexOf(". "),
    bounded.lastIndexOf("! "),
    bounded.lastIndexOf("? ")
  );
  if (lastSentenceEnd >= Math.floor(maxLen * 0.45)) {
    return bounded.slice(0, lastSentenceEnd + 1).trim();
  }
  const lastSpace = bounded.lastIndexOf(" ");
  return (lastSpace > 40 ? bounded.slice(0, lastSpace) : bounded).trim();
}

async function extractPdfDocument(
  fileBuffer: Buffer,
  sessionId: string
): Promise<{
  pages: RawExtractedPage[];
  media: NotesMediaItem[];
  strippedWatermarksCount: number;
  filteredWatermarkImagesCount: number;
}> {
  if (!fileBuffer || fileBuffer.length === 0) {
    throw new Error("The uploaded PDF file is empty (0 bytes).");
  }
  const data = new Uint8Array(fileBuffer.buffer, fileBuffer.byteOffset, fileBuffer.byteLength).slice();

  let pdfDoc: any = null;
  try {
    pdfDoc = await pdfjsLib.getDocument({
      data,
      verbosity: 0,
      disableFontFace: true,
      useSystemFonts: true,
      isEvalSupported: false,
      stopAtErrors: false,
      ignoreErrors: true,
    } as any).promise;
  } catch (loadErr: any) {
    const rawMsg = String(loadErr?.message || loadErr || "");
    if (/password/i.test(rawMsg) || loadErr?.name === "PasswordException") {
      throw new Error("This PDF is password-protected or encrypted. Remove the password and upload again.");
    }
    if (/invalid pdf|format error|corrupt/i.test(rawMsg)) {
      throw new Error("This PDF appears corrupted or malformed. Re-export or print it to PDF and try again.");
    }
    throw new Error(`Could not open PDF: ${rawMsg.slice(0, 180) || "unreadable file structure"}.`);
  }

  const MAX_EXTRACTED_IMAGES = 90;
  const MAX_IMAGES_PER_PAGE = 24;
  const numPages = pdfDoc.numPages;

  const mediaDir = path.resolve(MEDIA_ROOT, sessionId);
  if (!fs.existsSync(mediaDir)) {
    fs.mkdirSync(mediaDir, { recursive: true });
  }

  const rawPageTexts: string[] = [];
  const sigCounts = new Map<string, number>();
  const sigMeta = new Map<string, { width: number; height: number; pages: number[] }>();
  const savedBySig = new Map<string, { mediaId: string; fileName: string; destPath: string; item: NotesMediaItem }[]>();
  const pageMediaMap = new Map<number, string[]>();
  const skippedRepeatSigs = new Set<string>();
  let filteredWatermarkImagesCount = 0;
  let imgSeq = 0;
  let totalSavedImages = 0;

  try {
    for (let p = 1; p <= numPages; p++) {
      let page: any = null;
      let text = "";
      try {
        page = await pdfDoc.getPage(p);
        try {
          const tc = await page.getTextContent();
          text = tc.items
            .map((item: any) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : ""))
            .join("");
        } catch (tcErr: any) {
          console.warn(`[NotesExtractor] Page ${p} text extraction warning:`, tcErr?.message || tcErr);
          text = "";
        }
        rawPageTexts.push(text);

        // Extract images directly to disk per page to avoid pinning hundreds of raw RGBA buffers in RAM
        if (totalSavedImages < MAX_EXTRACTED_IMAGES) {
          try {
            const opList = await page.getOperatorList();
            const seenOnPage = new Set<string>();
            let inspectedOnPage = 0;
            let pageObjErrors = 0;

            for (let i = 0; i < opList.fnArray.length; i++) {
              if (inspectedOnPage >= MAX_IMAGES_PER_PAGE || pageObjErrors >= 3) break;
              if (totalSavedImages >= MAX_EXTRACTED_IMAGES) break;
              const fn = opList.fnArray[i];
              if (fn !== pdfjsLib.OPS.paintImageXObject && fn !== pdfjsLib.OPS.paintInlineImageXObject) continue;
              inspectedOnPage++;

              let obj: any = null;
              if (fn === pdfjsLib.OPS.paintInlineImageXObject) {
                obj = opList.argsArray[i]?.[0];
              } else {
                const name = opList.argsArray[i]?.[0];
                if (!name || seenOnPage.has(name)) continue;
                seenOnPage.add(name);
                obj = await new Promise((resolve) => {
                  const timer = setTimeout(() => resolve(null), 400);
                  const done = (val: any) => {
                    clearTimeout(timer);
                    resolve(val ?? null);
                  };
                  try {
                    if (page.objs.has(name)) {
                      page.objs.get(name, done);
                      return;
                    }
                    if (page.commonObjs.has(name)) {
                      page.commonObjs.get(name, done);
                      return;
                    }
                    page.objs.get(name, done);
                  } catch {
                    done(null);
                  }
                });
                if (!obj) pageObjErrors++;
              }

              const converted = pdfImageToRawBuffer(obj);
              if (!converted) continue;
              if (converted.width < 110 || converted.height < 80) continue;
              if (converted.width > 4200 || converted.height > 4200) continue;

              const digest = crypto
                .createHash("sha1")
                .update(converted.buffer.subarray(0, Math.min(8192, converted.buffer.length)))
                .digest("hex")
                .slice(0, 12);
              const sig = `${converted.width}x${converted.height}:${converted.buffer.length}:${digest}`;

              const nextCount = (sigCounts.get(sig) || 0) + 1;
              sigCounts.set(sig, nextCount);
              const meta = sigMeta.get(sig) || { width: converted.width, height: converted.height, pages: [] };
              meta.pages.push(p);
              sigMeta.set(sig, meta);

              // Skip immediately if already identified as repeating watermark/logo
              const isKnownLogo =
                skippedRepeatSigs.has(sig) ||
                (nextCount >= 2 && converted.width <= 420 && converted.height <= 125) ||
                (numPages >= 4 && nextCount >= 3 && nextCount >= Math.max(3, Math.ceil(numPages * 0.2)));

              if (isKnownLogo) {
                if (!skippedRepeatSigs.has(sig)) {
                  skippedRepeatSigs.add(sig);
                  // Remove any previously saved duplicates of this repeating logo
                  const prior = savedBySig.get(sig);
                  if (prior) {
                    for (const saved of prior) {
                      filteredWatermarkImagesCount++;
                      try {
                        if (fs.existsSync(saved.destPath)) fs.unlinkSync(saved.destPath);
                      } catch {
                        // ignore cleanup error
                      }
                    }
                    savedBySig.delete(sig);
                    totalSavedImages = Math.max(0, totalSavedImages - prior.length);
                  }
                }
                filteredWatermarkImagesCount++;
                continue;
              }

              // Skip duplicate copy of exact same image after first occurrence if already saved twice
              const existingForSig = savedBySig.get(sig);
              if (existingForSig && existingForSig.length >= 2) {
                filteredWatermarkImagesCount++;
                continue;
              }

              imgSeq++;
              const mediaId = `img_p${p}_${imgSeq}`;
              const originalFileName = `${mediaId}.webp`;
              const destPath = path.resolve(mediaDir, originalFileName);

              try {
                await sharp(converted.buffer, {
                  raw: { width: converted.width, height: converted.height, channels: converted.channels },
                })
                  .resize({ width: 1280, withoutEnlargement: true })
                  .webp({ quality: 86 })
                  .toFile(destPath);

                const url = `/api/notes-media/${encodeURIComponent(sessionId)}/${encodeURIComponent(originalFileName)}`;
                const item: NotesMediaItem = {
                  mediaId,
                  originalFileName,
                  seoFileName: originalFileName,
                  url,
                  sourceLocation: `Page ${p}`,
                  sourcePage: p,
                  width: converted.width,
                  height: converted.height,
                  contextSnippet: buildCleanContextSnippet(text, 480),
                };

                const bucket = savedBySig.get(sig) || [];
                bucket.push({ mediaId, fileName: originalFileName, destPath, item });
                savedBySig.set(sig, bucket);
                totalSavedImages++;
              } catch (sharpErr) {
                console.warn(`[NotesExtractor] Sharp save failed for ${mediaId}:`, (sharpErr as any)?.message || sharpErr);
              }
            }
          } catch (opErr) {
            console.warn(`[NotesExtractor] Page ${p} operatorList skipped:`, (opErr as any)?.message || opErr);
          }
        }
      } catch (pageErr) {
        console.warn(`[NotesExtractor] Page ${p} skipped due to parse error:`, (pageErr as any)?.message || pageErr);
        if (rawPageTexts.length < p) rawPageTexts.push("");
      } finally {
        try {
          page?.cleanup?.();
        } catch {
          // ignore page cleanup error
        }
      }
    }
  } finally {
    try {
      await pdfDoc?.destroy?.();
    } catch {
      // ignore destroy error
    }
  }

  const { cleanedPages, strippedCount } = stripPageArtifacts(rawPageTexts);

  // Final pass: filter any signature that crossed the repeating-logo threshold late in the document
  const media: NotesMediaItem[] = [];
  for (const [sig, savedList] of savedBySig.entries()) {
    const count = sigCounts.get(sig) || savedList.length;
    const meta = sigMeta.get(sig);
    const isRepeatingLogo =
      skippedRepeatSigs.has(sig) ||
      (numPages >= 4 && count >= 3 && count >= numPages * 0.2) ||
      (meta && count >= 2 && meta.width <= 420 && meta.height <= 125);

    if (isRepeatingLogo) {
      for (const saved of savedList) {
        filteredWatermarkImagesCount++;
        try {
          if (fs.existsSync(saved.destPath)) fs.unlinkSync(saved.destPath);
        } catch {
          // ignore
        }
      }
      continue;
    }

    for (const saved of savedList) {
      const pageIdx = (saved.item.sourcePage || 1) - 1;
      const cleanPage = cleanedPages[pageIdx];
      if (cleanPage) {
        saved.item.contextSnippet = buildCleanContextSnippet(cleanPage, 480);
      }
      media.push(saved.item);
      const list = pageMediaMap.get(saved.item.sourcePage || 1) || [];
      list.push(saved.item.mediaId);
      pageMediaMap.set(saved.item.sourcePage || 1, list);
    }
  }

  media.sort((a, b) => (a.sourcePage || 0) - (b.sourcePage || 0));

  const pages: RawExtractedPage[] = cleanedPages.map((text, idx) => ({
    locationLabel: `Page ${idx + 1}`,
    pageNumber: idx + 1,
    text,
    mediaIds: pageMediaMap.get(idx + 1) || [],
  }));

  return {
    pages,
    media,
    strippedWatermarksCount: strippedCount,
    filteredWatermarkImagesCount,
  };
}

async function saveUploadedImageAsset(
  buffer: Buffer,
  sessionId: string,
  mediaId: string,
  sourceLocation: string,
  contextSnippet: string,
  sourcePage?: number
): Promise<NotesMediaItem | null> {
  try {
    const meta = await sharp(buffer).metadata();
    const width = meta.width || 0;
    const height = meta.height || 0;
    if (width < 100 || height < 75) return null;

    const mediaDir = path.resolve(MEDIA_ROOT, sessionId);
    if (!fs.existsSync(mediaDir)) fs.mkdirSync(mediaDir, { recursive: true });
    const originalFileName = `${mediaId}.webp`;
    const destPath = path.resolve(mediaDir, originalFileName);

    await sharp(buffer)
      .resize({ width: 1280, withoutEnlargement: true })
      .webp({ quality: 88 })
      .toFile(destPath);

    return {
      mediaId,
      originalFileName,
      seoFileName: originalFileName,
      url: `/api/notes-media/${encodeURIComponent(sessionId)}/${encodeURIComponent(originalFileName)}`,
      sourceLocation,
      sourcePage,
      width,
      height,
      contextSnippet,
    };
  } catch {
    return null;
  }
}

async function extractDocxDocument(
  fileBuffer: Buffer,
  sessionId: string
): Promise<{
  pages: RawExtractedPage[];
  media: NotesMediaItem[];
  strippedWatermarksCount: number;
  filteredWatermarkImagesCount: number;
}> {
  const zip = await JSZip.loadAsync(fileBuffer);
  const docXmlFile = zip.file("word/document.xml");
  if (!docXmlFile) {
    throw new Error("Invalid Word (.docx) archive: word/document.xml missing.");
  }
  const docXml = await docXmlFile.async("string");
  const relsXml = await zip.file("word/_rels/document.xml.rels")?.async("string");

  const rIdToTarget = new Map<string, string>();
  if (relsXml) {
    const relRegex = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = relRegex.exec(relsXml))) {
      rIdToTarget.set(m[1], m[2]);
    }
  }

  const media: NotesMediaItem[] = [];
  const extractedByTarget = new Map<string, NotesMediaItem>();
  let filteredWatermarkImagesCount = 0;
  let imgCounter = 0;

  // Walk body blocks (<w:p> or <w:tbl>)
  const bodyMatch = docXml.match(/<w:body>([\s\S]*)<\/w:body>/);
  const bodyXml = bodyMatch ? bodyMatch[1] : docXml;

  const blockTokens = bodyXml.match(/<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>/g) || [];
  const lines: string[] = [];
  const docMediaIds: string[] = [];

  for (const block of blockTokens) {
    if (block.startsWith("<w:tbl")) {
      const rows = block.match(/<w:tr\b[\s\S]*?<\/w:tr>/g) || [];
      const tableRows: string[][] = [];
      for (const row of rows) {
        const cells = row.match(/<w:tc\b[\s\S]*?<\/w:tc>/g) || [];
        const cellTexts = cells.map((cell) => {
          const texts = Array.from(cell.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)).map((t) =>
            decodeXmlEntities(t[1])
          );
          return texts.join("").replace(/\|/g, "/").replace(/\s+/g, " ").trim();
        });
        if (cellTexts.some(Boolean)) tableRows.push(cellTexts);
      }
      if (tableRows.length > 0) {
        const colCount = Math.max(...tableRows.map((r) => r.length));
        const padRow = (r: string[]) => Array.from({ length: colCount }, (_, i) => r[i] || "");
        const header = padRow(tableRows[0]);
        lines.push(`| ${header.join(" | ")} |`);
        lines.push(`| ${header.map(() => "---").join(" | ")} |`);
        for (const r of tableRows.slice(1)) {
          lines.push(`| ${padRow(r).join(" | ")} |`);
        }
        lines.push("");
      }
      continue;
    }

    // Paragraph
    const styleMatch = block.match(/<w:pStyle\s+w:val="([^"]+)"/);
    const style = styleMatch ? styleMatch[1] : "";
    const textParts = Array.from(block.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)).map((t) =>
      decodeXmlEntities(t[1])
    );
    const paraText = textParts.join("").replace(/\s+/g, " ").trim();

    // Check inline images in paragraph
    const embedMatches = Array.from(block.matchAll(/r:embed="([^"]+)"/g)).map((m) => m[1]);
    for (const rId of embedMatches) {
      const target = rIdToTarget.get(rId);
      if (!target) continue;
      const zipPath = target.startsWith("word/") ? target : `word/${target.replace(/^\/+/, "")}`;
      if (extractedByTarget.has(zipPath)) {
        filteredWatermarkImagesCount++;
        continue;
      }
      const imgEntry = zip.file(zipPath);
      if (!imgEntry) continue;
      const imgBuf = await imgEntry.async("nodebuffer");
      imgCounter++;
      const mediaId = `docx_img_${imgCounter}`;
      const saved = await saveUploadedImageAsset(
        imgBuf,
        sessionId,
        mediaId,
        "Word Document",
        paraText || lines.slice(-3).join(" ").slice(0, 220)
      );
      if (saved) {
        extractedByTarget.set(zipPath, saved);
        media.push(saved);
        docMediaIds.push(saved.mediaId);
        lines.push(`[EXTRACTED_DIAGRAM: ${saved.mediaId}]`);
      } else {
        filteredWatermarkImagesCount++;
      }
    }

    if (!paraText) continue;
    if (/^Heading1$/i.test(style)) {
      lines.push(`## ${paraText}`);
    } else if (/^Heading2$/i.test(style)) {
      lines.push(`### ${paraText}`);
    } else if (/^Heading[3-6]$/i.test(style)) {
      lines.push(`#### ${paraText}`);
    } else {
      lines.push(paraText);
    }
  }

  return {
    pages: [
      {
        locationLabel: "Document",
        pageNumber: 1,
        text: lines.join("\n"),
        mediaIds: docMediaIds,
      },
    ],
    media,
    strippedWatermarksCount: 0,
    filteredWatermarkImagesCount,
  };
}

async function extractPptxDocument(
  fileBuffer: Buffer,
  sessionId: string
): Promise<{
  pages: RawExtractedPage[];
  media: NotesMediaItem[];
  strippedWatermarksCount: number;
  filteredWatermarkImagesCount: number;
}> {
  const zip = await JSZip.loadAsync(fileBuffer);
  const slidePaths = Object.keys(zip.files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)/i)?.[1] || 0);
      const nb = Number(b.match(/slide(\d+)/i)?.[1] || 0);
      return na - nb;
    });

  if (slidePaths.length === 0) {
    throw new Error("No slides found in PowerPoint (.pptx) file.");
  }

  const pages: RawExtractedPage[] = [];
  const media: NotesMediaItem[] = [];
  const seenMediaSig = new Map<string, number>();
  const pendingSlidesMedia: {
    slideNum: number;
    zipPath: string;
    buf: Buffer;
    sig: string;
    contextSnippet: string;
  }[] = [];
  let filteredWatermarkImagesCount = 0;

  for (const slidePath of slidePaths) {
    const slideNum = Number(slidePath.match(/slide(\d+)/i)?.[1] || 1);
    const slideXml = await zip.file(slidePath)!.async("string");
    const paragraphs = Array.from(slideXml.matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)).map((m) => {
      const texts = Array.from(m[0].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)).map((t) =>
        decodeXmlEntities(t[1])
      );
      return texts.join("").replace(/\s+/g, " ").trim();
    }).filter(Boolean);

    // Notes slide
    const notesPath = `ppt/notesSlides/notesSlide${slideNum}.xml`;
    let notesText = "";
    if (zip.file(notesPath)) {
      const notesXml = await zip.file(notesPath)!.async("string");
      const noteTexts = Array.from(notesXml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g))
        .map((t) => decodeXmlEntities(t[1]).trim())
        .filter((t) => t && !/^\d+$/.test(t));
      if (noteTexts.length > 0) {
        notesText = `Speaker Notes: ${noteTexts.join(" ")}`;
      }
    }

    const hasExplicitHeading =
      Boolean(paragraphs[0]) &&
      /^(STRAND|SUB-?STRAND|CHAPTER|UNIT|TOPIC|MODULE|\d+\.\d+)/i.test(paragraphs[0]);
    const slideText = [
      hasExplicitHeading
        ? paragraphs[0]
        : `Slide ${slideNum}: ${paragraphs[0] || `Slide ${slideNum}`}`,
      ...paragraphs.slice(1),
      notesText,
    ]
      .filter(Boolean)
      .join("\n");

    pages.push({
      locationLabel: `Slide ${slideNum}`,
      pageNumber: slideNum,
      text: slideText,
      mediaIds: [],
    });

    // Slide rels for images
    const relsPath = `ppt/slides/_rels/slide${slideNum}.xml.rels`;
    if (zip.file(relsPath)) {
      const relsXml = await zip.file(relsPath)!.async("string");
      const targets = Array.from(relsXml.matchAll(/Target="([^"]*media\/[^"]+)"/gi)).map((m) => m[1]);
      for (const t of targets) {
        const normalizedZipPath = path.posix.normalize(path.posix.join("ppt/slides", t));
        const entry = zip.file(normalizedZipPath);
        if (!entry) continue;
        const buf = await entry.async("nodebuffer");
        const sig = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 16);
        seenMediaSig.set(sig, (seenMediaSig.get(sig) || 0) + 1);
        pendingSlidesMedia.push({
          slideNum,
          zipPath: normalizedZipPath,
          buf,
          sig,
          contextSnippet: buildCleanContextSnippet(paragraphs.join(" "), 480),
        });
      }
    }
  }

  let imgIdx = 0;
  for (const item of pendingSlidesMedia) {
    const repeats = seenMediaSig.get(item.sig) || 1;
    if (slidePaths.length >= 4 && repeats >= 3 && repeats >= slidePaths.length * 0.25) {
      filteredWatermarkImagesCount++;
      continue;
    }
    imgIdx++;
    const mediaId = `ppt_s${item.slideNum}_${imgIdx}`;
    const saved = await saveUploadedImageAsset(
      item.buf,
      sessionId,
      mediaId,
      `Slide ${item.slideNum}`,
      item.contextSnippet,
      item.slideNum
    );
    if (saved) {
      media.push(saved);
      const targetPage = pages.find((p) => p.pageNumber === item.slideNum);
      targetPage?.mediaIds.push(saved.mediaId);
    } else {
      filteredWatermarkImagesCount++;
    }
  }

  return {
    pages,
    media,
    strippedWatermarksCount: 0,
    filteredWatermarkImagesCount,
  };
}

async function extractSpreadsheetDocument(
  fileBuffer: Buffer,
  sessionId: string,
  fileType: "xlsx" | "csv"
): Promise<{
  pages: RawExtractedPage[];
  media: NotesMediaItem[];
  strippedWatermarksCount: number;
  filteredWatermarkImagesCount: number;
}> {
  const wb = XLSX.read(fileBuffer, { type: "buffer" });
  const pages: RawExtractedPage[] = [];

  wb.SheetNames.forEach((sheetName, idx) => {
    const ws = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, blankrows: false });
    const nonEmptyRows = rows
      .map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "").replace(/\|/g, "/").replace(/\s+/g, " ").trim()) : []))
      .filter((r) => r.some(Boolean));
    if (nonEmptyRows.length === 0) return;

    const maxCols = Math.min(18, Math.max(...nonEmptyRows.map((r) => r.length)));
    const lines: string[] = [`SUB-STRAND ${idx + 1}.0: ${sheetName}`];
    const pad = (r: string[]) => Array.from({ length: maxCols }, (_, i) => r[i] || "");

    const header = pad(nonEmptyRows[0]);
    lines.push(`| ${header.join(" | ")} |`);
    lines.push(`| ${header.map(() => "---").join(" | ")} |`);
    for (const r of nonEmptyRows.slice(1)) {
      lines.push(`| ${pad(r).join(" | ")} |`);
    }

    pages.push({
      locationLabel: `Sheet: ${sheetName}`,
      pageNumber: idx + 1,
      text: lines.join("\n"),
      mediaIds: [],
    });
  });

  const media: NotesMediaItem[] = [];
  let filteredWatermarkImagesCount = 0;

  if (fileType === "xlsx") {
    try {
      const zip = await JSZip.loadAsync(fileBuffer);
      const mediaKeys = Object.keys(zip.files).filter((k) => /^xl\/media\//i.test(k));
      let idx = 0;
      for (const mk of mediaKeys) {
        const buf = await zip.file(mk)!.async("nodebuffer");
        idx++;
        const saved = await saveUploadedImageAsset(
          buf,
          sessionId,
          `xls_img_${idx}`,
          "Workbook Media",
          `Embedded spreadsheet diagram (${path.basename(mk)})`,
          1
        );
        if (saved) {
          media.push(saved);
          pages[0]?.mediaIds.push(saved.mediaId);
        } else {
          filteredWatermarkImagesCount++;
        }
      }
    } catch {
      // CSV or non-zip spreadsheet
    }
  }

  return {
    pages,
    media,
    strippedWatermarksCount: 0,
    filteredWatermarkImagesCount,
  };
}

interface RawSegment {
  strandCode: string;
  strandTitle: string;
  subStrandCode: string;
  title: string;
  startPage: number;
  endPage: number;
  text: string;
  mediaIds: string[];
  isFrontMatter?: boolean;
}

export function inferStrandMetadataFromContent(
  sourceText: string,
  fallbackSubject: string,
  hintName = ""
): {
  strandNumber: string;
  strandCode: string;
  strandTitle: string;
  canonicalStrandTitle: string;
} {
  const sample = String(sourceText || "").slice(0, 24000);
  const counts = new Map<string, number>();

  for (const m of sample.matchAll(/(?:^|\n)\s*(?:#{1,4}\s*)?(\d+)\.(\d+)(?:\.\d+)?\s+[A-Z]/g)) {
    const major = m[1];
    if (major === "0" || Number(major) > 20) continue;
    counts.set(major, (counts.get(major) || 0) + 1);
  }

  let dominantMajor = "";
  let bestCount = 0;
  for (const [maj, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      bestCount = cnt;
      dominantMajor = maj;
    }
  }

  const explicitMatch =
    sample.match(/\bSTRAND\s+(\d+(?:\.\d+)?)\s*[:.\-–—]?\s*([A-Z][^\n]{2,80})?/i) ||
    hintName.match(/\bSTRAND[\s_-]+(\d+(?:\.\d+)?)(?:[\s_-]+([A-Za-z][^\n.]{2,60}))?/i);

  let strandNumber = dominantMajor || "1";
  let strandTitle = fallbackSubject;

  if (explicitMatch) {
    const rawCode = explicitMatch[1].trim();
    let majorPart = rawCode.split(".")[0];
    if (/^[1-9]0$/.test(majorPart)) {
      const candidate = majorPart[0];
      if (counts.has(candidate) || !counts.has(majorPart)) {
        majorPart = candidate;
      }
    }
    strandNumber = dominantMajor && (counts.get(dominantMajor) || 0) >= 3 ? dominantMajor : majorPart;
    const rawTitle = String(explicitMatch[2] || "")
      .replace(/\b(?:notes?|guide|cbc|cbe)\b.*$/i, "")
      .replace(/[:.\-–—\s]+$/, "")
      .trim();
    if (rawTitle && rawTitle.length >= 3 && rawTitle.length <= 75 && !/^(notes|study|grade)$/i.test(rawTitle)) {
      strandTitle = rawTitle;
    }
  }

  const strandCode = `${strandNumber}.0`;
  const canonical = normalizeCanonicalStrand(strandCode, strandTitle);
  return {
    strandNumber,
    strandCode: canonical.strandCode,
    strandTitle: canonical.strandTitle,
    canonicalStrandTitle: canonical.canonicalLabel,
  };
}

function buildSegmentedUnits(params: {
  pages: RawExtractedPage[];
  level: string;
  subject: string;
  splitMode: NotesSplitMode;
}): StoredLessonUnit[] {
  const { pages, level, subject, splitMode } = params;

  type LineItem = {
    pageNumber: number;
    line: string;
    pageMediaIds: string[];
  };

  const allLines: LineItem[] = [];
  for (const p of pages) {
    const pageLines = p.text.split(/\r?\n/);
    for (const l of pageLines) {
      const trimmed = l.trim();
      if (trimmed) {
        allLines.push({
          pageNumber: p.pageNumber,
          line: trimmed,
          pageMediaIds: p.mediaIds,
        });
      }
    }
  }

  const isCompactMode = splitMode === "compact_sections";
  // Match uppercase/title-case STRAND X or STRAND X.0 headers only (never wrapped lowercase "Sub-\nstrand 1.2:")
  const strandRegex = /^(?:#{1,3}\s*)?(?:STRAND|Strand)\s+(\d+(?:\.0)?)(?!\.\d)[:.\s-]*(.*)$/;
  const subStrandExplicitRegex = isCompactMode
    ? /^(?:#{1,3}\s*)?SUB-?STRAND\s+(\d+(?:\.\d+){1,2})(?!\.\d)[:.\s-]*(.+)$/i
    : /^(?:#{1,3}\s*)?SUB-?STRAND\s+(\d+\.\d+)(?!\.\d)[:.\s-]*(.+)$/i;
  const subStrandNumericRegex = isCompactMode
    ? /^(?:#{1,3}\s*)?(\d+(?:\.\d+){1,2})(?!\.\d)\s+([A-Z][A-Za-z0-9\s,&()'/-]{3,90})$/
    : /^(?:#{1,3}\s*)?(\d+\.\d+)(?!\.\d)\s+([A-Z][A-Za-z0-9\s,&()'/-]{3,90})$/;
  const chapterUnitRegex = isCompactMode
    ? /^(?:#{1,3}\s*)?(?:CHAPTER|UNIT|TOPIC|MODULE)\s+(\d+(?:\.\d+){0,2})(?!\.\d)[:.\s-]*(.+)$/i
    : /^(?:#{1,3}\s*)?(?:CHAPTER|UNIT|TOPIC|MODULE)\s+(\d+(?:\.\d+)?)(?!\.\d)[:.\s-]*(.+)$/i;
  const slideHeadingRegex = /^Slide\s+(\d+):\s+(.+)$/i;

  const isTocCluster = (lineIdx: number): boolean => {
    // Check if inside a Strand Map / Contents / Table of Contents block on the SAME page
    const curPage = allLines[lineIdx].pageNumber;
    for (let k = Math.max(0, lineIdx - 10); k < lineIdx; k++) {
      if (allLines[k].pageNumber !== curPage) continue;
      const prev = allLines[k].line;
      if (/^(?:Strand Map|Strand at a Glance|Table of Contents|Contents|Sub-strand\s+Main\s+)/i.test(prev)) {
        // Explicit SUB-STRAND X.Y: headings mark actual lesson start, not TOC rows
        if (!subStrandExplicitRegex.test(allLines[lineIdx].line)) {
          return true;
        }
      }
      if (subStrandExplicitRegex.test(prev)) break;
    }

    // Check if the next 1..9 lines contain another sub-strand header with no prose/tables (true TOC listing)
    let charsBetween = 0;
    for (let j = lineIdx + 1; j < Math.min(allLines.length, lineIdx + 10); j++) {
      const next = allLines[j].line;
      if (
        subStrandExplicitRegex.test(next) ||
        subStrandNumericRegex.test(next) ||
        chapterUnitRegex.test(next)
      ) {
        return charsBetween < 160 || allLines[lineIdx].pageNumber <= 4;
      }
      if (
        next.startsWith("|") ||
        (next.length > 28 && /[.!?]$/.test(next) && !/\.\.\.\s*\d+$/.test(next))
      ) {
        return false;
      }
      charsBetween += next.length;
      if (charsBetween >= 260) return false;
    }
    return false;
  };

  const inferredOpeningStrand = inferStrandMetadataFromContent(
    pages.slice(0, 6).map((p) => p.text).join("\n"),
    subject
  );
  const segments: RawSegment[] = [];
  const strandTitleByMajor = new Map<string, string>();
  let currentStrandCode = inferredOpeningStrand.strandCode;
  let currentStrandTitle = inferredOpeningStrand.strandTitle;

  let cur: RawSegment = {
    strandCode: "0.0",
    strandTitle: "Introduction & Overview",
    subStrandCode: "0.0",
    title: `${level} ${subject} Notes (Term 1, 2 & 3 Complete Guide)`,
    startPage: pages[0]?.pageNumber || 1,
    endPage: pages[0]?.pageNumber || 1,
    text: "",
    mediaIds: [],
    isFrontMatter: true,
  };

  const flushCur = () => {
    if (cur.text.trim().length > 0) {
      segments.push({
        ...cur,
        mediaIds: Array.from(new Set(cur.mediaIds)),
      });
    }
  };

  for (let i = 0; i < allLines.length; i++) {
    const item = allLines[i];
    const line = item.line;

    // 1. Strand header tracking
    const sm = line.match(strandRegex);
    if (sm) {
      const matchedMajor = sm[1].trim().split(".")[0];
      let candidateTitle = (sm[2] || "").trim().replace(/^[:.\-\s]+/, "").trim();
      if (!candidateTitle && i + 1 < allLines.length) {
        const nextLine = allLines[i + 1].line;
        if (!/^(STRAND|SUB-STRAND|COMPREHENSIVE|CURRICULUM|\d+\.\d+)/i.test(nextLine) && nextLine.length <= 95) {
          candidateTitle = nextLine;
        }
      }
      const looksLikeProseSentence =
        candidateTitle.length > 85 || /,\s+with\b|[.!?]\s+[A-Z]/i.test(candidateTitle);
      if (
        candidateTitle &&
        !looksLikeProseSentence &&
        !/^(REVISION|WHOLE-STRAND|CONSOLIDATION)/i.test(candidateTitle)
      ) {
        const cleanStrandTitle = candidateTitle;
        if (!strandTitleByMajor.has(matchedMajor) || item.pageNumber > 3) {
          strandTitleByMajor.set(matchedMajor, cleanStrandTitle);
        }
        currentStrandCode = sm[1].includes(".") ? sm[1].trim() : `${matchedMajor}.0`;
        currentStrandTitle = cleanStrandTitle;
      } else {
        currentStrandCode = sm[1].includes(".") ? sm[1].trim() : `${matchedMajor}.0`;
        if (strandTitleByMajor.has(matchedMajor)) {
          currentStrandTitle = strandTitleByMajor.get(matchedMajor)!;
        }
      }

      if (splitMode === "strands") {
        flushCur();
        cur = {
          strandCode: currentStrandCode,
          strandTitle: currentStrandTitle || `Strand ${currentStrandCode}`,
          subStrandCode: currentStrandCode,
          title: currentStrandTitle || `Strand ${currentStrandCode}`,
          startPage: item.pageNumber,
          endPage: item.pageNumber,
          text: line + "\n",
          mediaIds: [...item.pageMediaIds],
          isFrontMatter: false,
        };
        continue;
      }

      // If transitioning to a new major Strand (e.g. Strand 2.x -> Strand 3.0 Organic Chemistry)
      // and the previous sub-strand already has substantial content, flush so sections don't bleed across strands.
      const prevMajor = cur.strandCode.split(".")[0];
      const nextMajor = currentStrandCode.split(".")[0];
      if (
        !cur.isFrontMatter &&
        nextMajor !== prevMajor &&
        countWords(cur.text) >= 180 &&
        !/^(REVISION|WHOLE-STRAND|CONSOLIDATION)/i.test(candidateTitle)
      ) {
        flushCur();
        cur = {
          strandCode: currentStrandCode,
          strandTitle: currentStrandTitle || `Strand ${currentStrandCode}`,
          subStrandCode: currentStrandCode,
          title: currentStrandTitle || `Strand ${currentStrandCode}`,
          startPage: item.pageNumber,
          endPage: item.pageNumber,
          text: line + "\n",
          mediaIds: [...item.pageMediaIds],
          isFrontMatter: false,
        };
        continue;
      }
    }

    // 1b. Multi-booklet PDFs: detect mid-document "How to Use These Notes" / "About These Notes" starting the next known major Strand
    if (
      splitMode !== "strands" &&
      !cur.isFrontMatter &&
      item.pageNumber > 10 &&
      countWords(cur.text) >= 400 &&
      /^(?:.*•\s*)?(?:How to Use These Notes|About These Notes)\b/i.test(line)
    ) {
      const curMajorNum = Number(cur.strandCode.split(".")[0] || "1");
      const nextMajorStr = String(curMajorNum + 1);
      if (strandTitleByMajor.has(nextMajorStr)) {
        currentStrandCode = `${nextMajorStr}.0`;
        currentStrandTitle = strandTitleByMajor.get(nextMajorStr)!;
        flushCur();
        cur = {
          strandCode: currentStrandCode,
          strandTitle: currentStrandTitle,
          subStrandCode: currentStrandCode,
          title: currentStrandTitle,
          startPage: item.pageNumber,
          endPage: item.pageNumber,
          text: line + "\n",
          mediaIds: [...item.pageMediaIds],
          isFrontMatter: false,
        };
        continue;
      }
    }

    // 2. Explicit SUB-STRAND or numeric X.Y section boundary (skip TOC overview clusters)
    if (splitMode !== "strands") {
      const ssm = line.match(subStrandExplicitRegex);
      const snm = !ssm ? line.match(subStrandNumericRegex) : null;
      const cm = !ssm && !snm ? line.match(chapterUnitRegex) : null;

      const match = ssm || snm || cm;
      if (match && !isTocCluster(i)) {
        const code = match[1].trim();
        let title = match[2].trim();
        // Clean trailing syllabus summary descriptions if pasted on same line
        if (title.includes("   ")) {
          title = title.split(/\s{3,}/)[0].trim();
        }
        // Skip duplicate same-code headings occurring within 300 chars (e.g., repeated page banner)
        if (
          cur.subStrandCode === code &&
          cur.text.length < 300
        ) {
          cur.endPage = item.pageNumber;
          cur.text += line + "\n";
          cur.mediaIds.push(...item.pageMediaIds);
          continue;
        }

        const strandMajor = code.split(".")[0];
        if (strandMajor && strandMajor !== currentStrandCode.split(".")[0]) {
          currentStrandCode = `${strandMajor}.0`;
          if (strandTitleByMajor.has(strandMajor)) {
            currentStrandTitle = strandTitleByMajor.get(strandMajor)!;
          }
        }

        // If current segment is just the Strand header/overview with < 160 words and same strand code, merge cleanly into first sub-strand
        if (!cur.isFrontMatter && cur.subStrandCode === currentStrandCode && countWords(cur.text) < 160) {
          cur.strandCode = currentStrandCode;
          cur.strandTitle = currentStrandTitle || `Strand ${currentStrandCode}`;
          cur.subStrandCode = code;
          cur.title = title.replace(/^[:.\-\s]+/, "").trim() || `Sub-Strand ${code}`;
          cur.endPage = item.pageNumber;
          cur.text += line + "\n";
          cur.mediaIds.push(...item.pageMediaIds);
          continue;
        }

        flushCur();
        cur = {
          strandCode: currentStrandCode,
          strandTitle: currentStrandTitle || `Strand ${currentStrandCode}`,
          subStrandCode: code,
          title: title.replace(/^[:.\-\s]+/, "").trim() || `Sub-Strand ${code}`,
          startPage: item.pageNumber,
          endPage: item.pageNumber,
          text: line + "\n",
          mediaIds: [...item.pageMediaIds],
          isFrontMatter: false,
        };
        continue;
      }

      // Slide grouping for PPTX if no STRAND/SUB-STRAND headings detected
      const slm = line.match(slideHeadingRegex);
      if (slm && cur.isFrontMatter && Number(slm[1]) > 1 && cur.text.length > 250) {
        flushCur();
        cur = {
          strandCode: currentStrandCode,
          strandTitle: currentStrandTitle,
          subStrandCode: `S${slm[1]}`,
          title: slm[2].trim(),
          startPage: item.pageNumber,
          endPage: item.pageNumber,
          text: line + "\n",
          mediaIds: [...item.pageMediaIds],
          isFrontMatter: false,
        };
        continue;
      }
    }

    cur.endPage = item.pageNumber;
    cur.text += line + "\n";
    cur.mediaIds.push(...item.pageMediaIds);
  }
  flushCur();

  const pageMediaByNumber = new Map<number, string[]>();
  for (const p of pages) {
    pageMediaByNumber.set(p.pageNumber, p.mediaIds);
  }

  // Filter out empty/tiny TOC-only artifacts and subdivide oversized segments without SUB-STRAND markers
  const refinedSegments: RawSegment[] = [];
  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    const words = countWords(seg.text);
    const isSmallTocTail =
      words < 140 &&
      seg.subStrandCode === seg.strandCode &&
      seg.startPage <= 5 &&
      segments.slice(sIdx + 1).some((later) => later.subStrandCode.startsWith("1.1"));
    const isDuplicateTocStub =
      !seg.isFrontMatter &&
      words < 140 &&
      segments
        .slice(sIdx + 1)
        .some(
          (later) =>
            later.subStrandCode === seg.subStrandCode &&
            countWords(later.text) >= 150
        );
    if ((seg.isFrontMatter && words < 120 && segments.length > 1) || isSmallTocTail || isDuplicateTocStub) {
      continue;
    }

    const isStrandLevelCode = /^\d+(?:\.0)?$/.test(seg.subStrandCode);
    const isGenericStrandBucket = isStrandLevelCode && seg.subStrandCode === seg.strandCode;
    const shouldSubdivideOversized =
      (splitMode === "compact_sections" && words > 3600) ||
      (splitMode === "sub_strands" && isGenericStrandBucket && words > 4200);

    if (shouldSubdivideOversized) {
      // Find original lines with page numbers belonging to [seg.startPage..seg.endPage] matching this segment's text lines
      const segLineItems = allLines.filter(
        (li) => li.pageNumber >= seg.startPage && li.pageNumber <= seg.endPage
      );
      const linePageLookup = new Map<string, number[]>();
      for (const li of segLineItems) {
        const arr = linePageLookup.get(li.line) || [];
        arr.push(li.pageNumber);
        linePageLookup.set(li.line, arr);
      }

      const segLines = seg.text.split("\n");
      const subChunks: RawSegment[] = [];
      let bucketLines: { text: string; page: number }[] = [];
      let bucketTitle = seg.title;
      let partIdx = 1;
      let lastPage = seg.startPage;

      const pushBucket = () => {
        if (bucketLines.length === 0) return;
        const startP = bucketLines[0].page;
        const endP = bucketLines[bucketLines.length - 1].page;
        const bucketMedia = Array.from(
          new Set(
            Array.from({ length: Math.max(1, endP - startP + 1) }, (_, offset) => startP + offset)
              .flatMap((pNum) => pageMediaByNumber.get(pNum) || [])
          )
        );
        const isGenericParent = isGenericStrandBucket || seg.title === seg.strandTitle;
        const chunkTitle =
          partIdx === 1
            ? bucketTitle
            : bucketTitle.length >= 10
            ? bucketTitle
            : isGenericParent
            ? bucketTitle
            : `${seg.title}: ${bucketTitle}`;
        subChunks.push({
          ...seg,
          subStrandCode: partIdx === 1 && !isGenericParent ? `${seg.subStrandCode}.1` : `${seg.strandCode.split(".")[0]}.${partIdx}`,
          title: chunkTitle,
          startPage: startP,
          endPage: endP,
          text: bucketLines.map((b) => b.text).join("\n").trim(),
          mediaIds: bucketMedia.length > 0 ? bucketMedia : seg.mediaIds,
        });
      };

      for (const l of segLines) {
        const trimmed = l.trim();
        const pagesForLine = linePageLookup.get(trimmed);
        if (pagesForLine && pagesForLine.length > 0) {
          const candidatePage = pagesForLine.find((p) => p >= lastPage) ?? pagesForLine[0];
          lastPage = candidatePage;
        }
        const numHeading = trimmed.match(/^(?:#{2,3}\s*)?(\d{1,2})\.\s+([A-Z][A-Za-z0-9\s,&()'/-]{3,80})$/);
        const currentBucketText = bucketLines.map((b) => b.text).join("\n");
        if (numHeading && countWords(currentBucketText) >= 1500) {
          pushBucket();
          partIdx++;
          bucketTitle = numHeading[2].trim();
          bucketLines = [{ text: l, page: lastPage }];
        } else {
          bucketLines.push({ text: l, page: lastPage });
        }
      }
      pushBucket();
      refinedSegments.push(...subChunks);
    } else {
      refinedSegments.push(seg);
    }
  }

  // Fallback if entire file produced zero lessons
  const finalSegments =
    refinedSegments.length > 0
      ? refinedSegments
      : [
          {
            strandCode: inferredOpeningStrand.strandCode,
            strandTitle: inferredOpeningStrand.strandTitle,
            subStrandCode: `${inferredOpeningStrand.strandNumber}.1`,
            title: `${level} ${subject} Complete Notes`,
            startPage: pages[0]?.pageNumber || 1,
            endPage: pages[pages.length - 1]?.pageNumber || 1,
            text: pages.map((p) => p.text).join("\n\n"),
            mediaIds: Array.from(new Set(pages.flatMap((p) => p.mediaIds))),
            isFrontMatter: false,
          },
        ];

  // Synthesize a 0.0 Subject Hub segment for multi-lesson documents that jump straight to Strand 1.0
  const hasOverviewHubSegment = finalSegments.some(
    (s) => s.subStrandCode === "0.0" || s.isFrontMatter
  );
  if (!hasOverviewHubSegment && finalSegments.length >= 2) {
    const hubSummaryLines: string[] = [
      `${level} ${subject} Notes (Term 1, 2 & 3 Complete Guide)`,
      "Complete Kenyan CBC / CBE Curriculum Coverage Across All Strands & Sub-Strands:",
    ];
    const seenStrands = new Set<string>();
    for (const s of finalSegments) {
      const canonical = normalizeCanonicalStrand(s.strandCode, s.strandTitle);
      if (!seenStrands.has(canonical.canonicalLabel)) {
        seenStrands.add(canonical.canonicalLabel);
        hubSummaryLines.push(`- Strand ${canonical.canonicalLabel}`);
      }
      hubSummaryLines.push(`  * ${s.subStrandCode} ${normalizeSubStrandTitle(s.subStrandCode, s.title)}`);
    }
    finalSegments.unshift({
      strandCode: "0.0",
      strandTitle: "Introduction & Overview",
      subStrandCode: "0.0",
      title: `${level} ${subject} Notes (Term 1, 2 & 3 Complete Guide)`,
      startPage: pages[0]?.pageNumber || 1,
      endPage: pages[0]?.pageNumber || 1,
      text: hubSummaryLines.join("\n"),
      mediaIds: [],
      isFrontMatter: true,
    });
  }

  const usedSlugs = new Set<string>();

  const preliminaryUnits: StoredLessonUnit[] = finalSegments.map((seg, idx) => {
    const isHubUnit = seg.subStrandCode === "0.0";
    const isFront = Boolean(
      isHubUnit || seg.isFrontMatter || /^(Introduction & Overview|Table of Contents|How to Use)/i.test(seg.title)
    );
    const canonicalStrand = normalizeCanonicalStrand(seg.strandCode, seg.strandTitle);
    const cleanUnitTitle = isHubUnit
      ? `${level} ${subject} Notes (Term 1, 2 & 3 Complete Guide)`
      : isFront
      ? seg.title
      : normalizeSubStrandTitle(seg.subStrandCode, seg.title);

    let slug = buildCurriculumUnitSlug({
      grade: level,
      subject,
      subStrandCode: seg.subStrandCode,
      title: isHubUnit ? "Complete Guide Notes Overview" : cleanUnitTitle,
      isFrontMatter: isFront,
    });
    if (usedSlugs.has(slug)) {
      slug = `${slug}-${idx + 1}`;
    }
    usedSlugs.add(slug);

    const rangePrefix = pages[0]?.locationLabel.startsWith("Slide")
      ? "Slides"
      : pages[0]?.locationLabel.startsWith("Sheet")
      ? "Sheet"
      : "Pages";

    return {
      id: `unit_${idx + 1}_${crypto.randomBytes(3).toString("hex")}`,
      index: idx,
      strandCode: canonicalStrand.strandCode,
      strandTitle: canonicalStrand.strandTitle,
      canonicalStrandTitle: canonicalStrand.canonicalLabel,
      subStrandCode: seg.subStrandCode,
      title: cleanUnitTitle,
      slug,
      menuOrder: computeSequentialMenuOrder(seg.subStrandCode, idx, isFront),
      sourceRange:
        seg.startPage === seg.endPage
          ? `${rangePrefix === "Pages" ? "Page" : rangePrefix} ${seg.startPage}`
          : `${rangePrefix} ${seg.startPage}–${seg.endPage}`,
      sourceCharCount: seg.text.length,
      sourceWordCount: countWords(seg.text),
      estimatedInputTokens: estimateTokens(seg.text),
      rawText: seg.text.trim(),
      mediaIds: seg.mediaIds,
      selected: isHubUnit ? true : !isFront,
      isFrontMatter: isFront,
    };
  });

  return recomputeUnitChain(preliminaryUnits);
}

export function recomputeUnitChain(units: StoredLessonUnit[]): StoredLessonUnit[] {
  const activeIndices = units
    .map((u, idx) => (u.selected ? idx : -1))
    .filter((idx) => idx !== -1);

  return units.map((u, idx) => {
    const activePos = activeIndices.indexOf(idx);
    if (activePos === -1) {
      return { ...u, index: idx, prevUnit: null, nextUnit: null };
    }
    const prevIdx = activePos > 0 ? activeIndices[activePos - 1] : -1;
    const nextIdx = activePos < activeIndices.length - 1 ? activeIndices[activePos + 1] : -1;

    return {
      ...u,
      index: idx,
      prevUnit:
        prevIdx !== -1
          ? {
              code: units[prevIdx].subStrandCode,
              title: units[prevIdx].title,
              slug: units[prevIdx].slug,
            }
          : null,
      nextUnit:
        nextIdx !== -1
          ? {
              code: units[nextIdx].subStrandCode,
              title: units[nextIdx].title,
              slug: units[nextIdx].slug,
            }
          : null,
    };
  });
}

export function combineSourceRanges(firstRange: string, secondRange: string): string {
  const r1 = String(firstRange || "").trim();
  const r2 = String(secondRange || "").trim();
  if (!r1) return r2;
  if (!r2) return r1;

  const isSlides = /\bSlide/i.test(r1) || /\bSlide/i.test(r2);
  const isSheets = /\bSheet/i.test(r1) || /\bSheet/i.test(r2);
  const pluralPrefix = isSlides ? "Slides" : isSheets ? "Sheets" : "Pages";
  const singularPrefix = isSlides ? "Slide" : isSheets ? "Sheet" : "Page";

  const startMatch = r1.match(/(\d+)/);
  const endMatch = r2.match(/(\d+)\s*$/);
  if (startMatch && endMatch) {
    const startNum = Number(startMatch[1]);
    const endNum = Number(endMatch[1]);
    const lo = Math.min(startNum, endNum);
    const hi = Math.max(startNum, endNum);
    return lo === hi ? `${singularPrefix} ${lo}` : `${pluralPrefix} ${lo}–${hi}`;
  }
  return r1 === r2 ? r1 : `${r1.split("–")[0]}–${r2.split("–").pop()}`;
}

function mergeUnitPair(
  primary: StoredLessonUnit,
  secondary: StoredLessonUnit,
  secondaryPosition: "after" | "before"
): StoredLessonUnit {
  const headingLine = secondary.subStrandCode
    ? `${secondary.subStrandCode} ${secondary.title}`.trim()
    : secondary.title;
  const trimmedSecondary = secondary.rawText.trim();
  const hasHeadingAtTop =
    headingLine &&
    trimmedSecondary.slice(0, headingLine.length + 24).toLowerCase().includes(secondary.title.toLowerCase());
  const secondaryBlock = hasHeadingAtTop
    ? trimmedSecondary
    : `### ${headingLine}\n${trimmedSecondary}`;

  const mergedText =
    secondaryPosition === "after"
      ? `${primary.rawText.trim()}\n\n${secondaryBlock}`.trim()
      : `${secondaryBlock}\n\n${primary.rawText.trim()}`.trim();

  const mergedMedia =
    secondaryPosition === "after"
      ? Array.from(new Set([...primary.mediaIds, ...secondary.mediaIds]))
      : Array.from(new Set([...secondary.mediaIds, ...primary.mediaIds]));

  const mergedRange =
    secondaryPosition === "after"
      ? combineSourceRanges(primary.sourceRange, secondary.sourceRange)
      : combineSourceRanges(secondary.sourceRange, primary.sourceRange);

  return {
    ...primary,
    rawText: mergedText,
    mediaIds: mergedMedia,
    sourceRange: mergedRange,
    sourceCharCount: mergedText.length,
    sourceWordCount: countWords(mergedText),
    estimatedInputTokens: estimateTokens(mergedText),
  };
}

/**
 * Merges ultra-short non-front-matter sub-strands (< minWords source words, default 280)
 * into an adjacent preceding or following sub-strand (preferring same major strand first)
 * so every published post has rich source depth (~600+ enriched words) without thin-content sections.
 */
export function autoMergeShortUnits(
  units: StoredLessonUnit[],
  minWords = 280
): { units: StoredLessonUnit[]; mergedCount: number } {
  const threshold = Math.max(80, Math.min(800, Math.round(minWords || 280)));
  const working = units.map((u) => ({ ...u }));
  let mergedCount = 0;

  let madeProgress = true;
  while (madeProgress) {
    madeProgress = false;
    const lessonIndices = working
      .map((u, idx) => (!u.isFrontMatter ? idx : -1))
      .filter((idx) => idx !== -1);

    if (lessonIndices.length <= 1) break;

    for (let pos = 0; pos < lessonIndices.length; pos++) {
      const idx = lessonIndices[pos];
      const current = working[idx];
      if (current.sourceWordCount >= threshold) continue;

      const prevIdx = pos > 0 ? lessonIndices[pos - 1] : -1;
      const nextIdx = pos < lessonIndices.length - 1 ? lessonIndices[pos + 1] : -1;
      const prev = prevIdx !== -1 ? working[prevIdx] : null;
      const next = nextIdx !== -1 ? working[nextIdx] : null;

      if (!prev && !next) continue;

      // Prefer merging into same-strand neighbor first:
      // - Preceding same-strand unit if available (recap / trailing sub-section)
      // - Following same-strand unit if current is a short lead-in/intro section
      // - Otherwise fallback to preceding unit, then following unit
      const sameStrandPrev = Boolean(prev && prev.strandCode === current.strandCode);
      const sameStrandNext = Boolean(next && next.strandCode === current.strandCode);

      let targetDirection: "prev" | "next";
      if (sameStrandPrev) {
        targetDirection = "prev";
      } else if (sameStrandNext) {
        targetDirection = "next";
      } else if (prev) {
        targetDirection = "prev";
      } else {
        targetDirection = "next";
      }

      if (targetDirection === "prev" && prevIdx !== -1) {
        working[prevIdx] = mergeUnitPair(working[prevIdx], current, "after");
        working.splice(idx, 1);
      } else if (nextIdx !== -1) {
        working[nextIdx] = mergeUnitPair(working[nextIdx], current, "before");
        working.splice(idx, 1);
      }

      mergedCount++;
      madeProgress = true;
      break;
    }
  }

  return {
    units: recomputeUnitChain(working),
    mergedCount,
  };
}

function inferVisualTierForUnit(
  title: string,
  rawText: string
): "tier1_svg" | "tier2_table" | "tier3_ai" | "none" {
  const combined = `${title}\n${rawText.slice(0, 2500)}`.toLowerCase();
  if (
    /\b(ledger|t-?account|trial\s+balance|cash\s+book|balance\s+sheet|profit\s+and\s+loss|income\s+statement|journal\s+entr|double\s+entry|bank\s+reconciliation|petty\s+cash)\b/.test(
      combined
    )
  ) {
    return "tier2_table";
  }
  if (
    /\b(demand\s+and\s+supply|supply\s+and\s+demand|equilibrium|circular\s+flow|shift\s+in\s+(?:demand|supply)|titration|burette|pipette|electrolysis|circuit|apparatus|number\s+line|histogram|bar\s+chart|line\s+graph)\b/.test(
      combined
    )
  ) {
    return "tier1_svg";
  }
  if (
    /\b(lifecycle|life\s+cycle|anatomy|structure|system|diagram|cycle|organs|process|ecosystem|photosynthesis|respiration)\b/.test(
      combined
    )
  ) {
    return "tier3_ai";
  }
  return "none";
}

/**
 * Smart Fluff Filter for Curriculum Design & syllabus PDFs:
 * Extracts actionable Specific Learning Outcomes (SLOs), Suggested Learning Experiences (scope_hints),
 * and Key Inquiry Questions (KIQs) BEFORE stripping KICD boilerplate blocks (National Goals,
 * Essence Statements, Core Competencies, Values, PCIs, Assessment Rubrics, Appendix 1 activities, DRAFT watermarks).
 */
export function stripCurriculumDesignFluff(
  text: string,
  isCurriculumDesignDoc = false
): {
  cleanedText: string;
  slos: string[];
  scopeHints: string[];
  kiqs: string[];
  strippedBlocksCount: number;
} {
  const raw = String(text || "");
  const slos: string[] = [];
  const scopeHints: string[] = [];
  const kiqs: string[] = [];

  // Extract SLOs, scope_hints, and KIQs before pruning fluff
  const sloBlock = raw.match(
    /Specific\s+Learning\s+Outcomes?\s*[:\-]?\s*([\s\S]{10,1800}?)(?=(?:Suggested\s+Learning|Key\s+Inquiry|Core\s+Competencies|Assessment\s+Rubric|STRAND|SUB-?STRAND|$))/i
  );
  if (sloBlock) {
    for (const line of sloBlock[1].split(/\r?\n/)) {
      const clean = line.replace(/^[-*•\d.)\s]+/, "").trim();
      if (clean.length >= 12 && !/by\s+the\s+end\s+of\s+the\s+sub-?strand/i.test(clean)) {
        slos.push(clean);
      }
    }
  }

  const expBlock = raw.match(
    /Suggested\s+Learning\s+Experiences?\s*[:\-]?\s*([\s\S]{10,2000}?)(?=(?:Key\s+Inquiry|Core\s+Competencies|Assessment\s+Rubric|STRAND|SUB-?STRAND|$))/i
  );
  if (expBlock) {
    for (const line of expBlock[1].split(/\r?\n/)) {
      const clean = line.replace(/^[-*•\d.)\s]+/, "").trim();
      // Keep domain-concrete hints, drop generic pedagogical filler like "role play", "talking walls", "songs"
      if (
        clean.length >= 15 &&
        !/\b(?:talking\s+walls?|learning\s+corners?|drama\s+festivals?|sing\s+songs?|debate\s+in\s+groups)\b/i.test(
          clean
        )
      ) {
        scopeHints.push(clean);
      }
    }
  }

  const kiqBlock = raw.match(
    /Key\s+Inquiry\s+Questions?\s*[:\-]?\s*([\s\S]{8,1000}?)(?=(?:Core\s+Competencies|Suggested\s+Learning|Assessment\s+Rubric|Values|STRAND|SUB-?STRAND|$))/i
  );
  if (kiqBlock) {
    for (const line of kiqBlock[1].split(/\r?\n/)) {
      const clean = line.replace(/^[-*•\d.)\s]+/, "").trim();
      if (clean.length >= 10 && clean.includes("?")) {
        kiqs.push(clean);
      }
    }
  }

  const hasFluffMarkers =
    isCurriculumDesignDoc ||
    /\b(?:National\s+Goals\s+of\s+Education|Essence\s+Statement|Core\s+Competencies\s+to\s+be\s+Developed|Assessment\s+Rubrics?|Appendix\s+1|Exceeds?\s+Expectations)\b/i.test(
      raw
    );

  if (!hasFluffMarkers) {
    return {
      cleanedText: raw,
      slos: Array.from(new Set(slos)).slice(0, 12),
      scopeHints: Array.from(new Set(scopeHints)).slice(0, 12),
      kiqs: Array.from(new Set(kiqs)).slice(0, 8),
      strippedBlocksCount: 0,
    };
  }

  let strippedBlocksCount = 0;
  const stopBoundary =
    "(?=\\n(?:#{1,3}\\s*|(?:STRAND|SUB-?STRAND|Specific\\s+Learning\\s+Outcomes?|Suggested\\s+Learning\\s+Experiences?|Key\\s+Inquiry\\s+Questions?|Core\\s+Competencies|Pertinent|Values|Essence\\s+Statement|General\\s+Learning|Subject\\s+General|Lesson\\s+Allocation|Assessment\\s+Rubrics?|Appendix)\\b)|$)";
  const blockDropPatterns: RegExp[] = [
    new RegExp(`(?:^|\\n)#{0,3}\\s*National\\s+Goals\\s+of\\s+Education[\\s\\S]*?${stopBoundary}`, "gi"),
    new RegExp(`(?:^|\\n)#{0,3}\\s*Essence\\s+Statement[\\s\\S]*?${stopBoundary}`, "gi"),
    new RegExp(`(?:^|\\n)#{0,3}\\s*(?:Subject\\s+)?General\\s+Learning\\s+Outcomes[\\s\\S]*?${stopBoundary}`, "gi"),
    new RegExp(`(?:^|\\n)\\s*Core\\s+Competencies\\s+to\\s+be\\s+Developed\\s*:?[\\s\\S]*?${stopBoundary}`, "gi"),
    new RegExp(`(?:^|\\n)\\s*Pertinent\\s+and\\s+Contemporary\\s+Issues\\s*(?:\\(PCIs\\))?\\s*:?[\\s\\S]*?${stopBoundary}`, "gi"),
    new RegExp(`(?:^|\\n)\\s*Assessment\\s+Rubrics?\\b[\\s\\S]*?${stopBoundary}`, "gi"),
    /(?:^|\n)#{0,3}\s*Appendix\s+\d+[\s\S]*?(?=\n#{1,2}\s*STRAND\b|$)/gi,
  ];

  let cleanedText = raw;
  for (const rx of blockDropPatterns) {
    cleanedText = cleanedText.replace(rx, () => {
      strippedBlocksCount++;
      return "\n";
    });
  }

  // Strip standalone DRAFT watermark lines or talking wall / learning corner bullet lines
  cleanedText = cleanedText
    .replace(/^\s*(?:DRAFT|CURRICULUM\s+DESIGN\s+DRAFT|KICD\s+DRAFT)\s*$/gim, () => {
      strippedBlocksCount++;
      return "";
    })
    .replace(
      /^.*?\b(?:talking\s+walls?|learning\s+corners?|drama\s+festivals?|parental\s+empowerment\s+and\s+engagement|Community\s+Service\s+Learning\s+\(CSL\)|Exceeds\s+Expectations|Meets\s+Expectations|Approaches\s+Expectations|Below\s+Expectations)\b.*$/gim,
      () => {
        strippedBlocksCount++;
        return "";
      }
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    cleanedText: cleanedText || raw,
    slos: Array.from(new Set(slos)).slice(0, 12),
    scopeHints: Array.from(new Set(scopeHints)).slice(0, 12),
    kiqs: Array.from(new Set(kiqs)).slice(0, 8),
    strippedBlocksCount,
  };
}

/**
 * Validation Gate after unit segmentation: flags truncated strand titles,
 * duplicate sub-strand IDs, or Curriculum Design units missing Specific Learning Outcomes.
 */
export function validateExtractedUnits(
  units: StoredLessonUnit[],
  resourceType?: string
): StoredLessonUnit[] {
  const seenCodes = new Map<string, number>();
  for (const u of units) {
    const key = `${u.strandCode}::${u.subStrandCode}`;
    seenCodes.set(key, (seenCodes.get(key) || 0) + 1);
  }

  return units.map((u) => {
    const warnings: string[] = [...(u.validationWarnings || [])];
    const isCd = /curriculum\s*design/i.test(String(resourceType || ""));

    if (!u.isFrontMatter) {
      if (!u.strandTitle || u.strandTitle.trim().length < 3 || /\.\.\.$/.test(u.strandTitle.trim())) {
        warnings.push("Incomplete or truncated strand title detected.");
      }
      if ((seenCodes.get(`${u.strandCode}::${u.subStrandCode}`) || 0) > 1) {
        warnings.push(`Duplicate sub-strand code (${u.subStrandCode}) detected.`);
      }
      if (isCd && (!u.slos || u.slos.length === 0)) {
        warnings.push("Curriculum Design sub-strand has no extracted Specific Learning Outcomes (SLOs).");
      }
    }

    return {
      ...u,
      visualTier: u.visualTier || inferVisualTierForUnit(u.title, u.rawText),
      ...(warnings.length > 0 ? { validationWarnings: Array.from(new Set(warnings)) } : {}),
    };
  });
}

/**
 * Optional native Multimodal PDF parser using gemini-3.5-flash-lite for scanned or complex tabular
 * Curriculum Design PDFs where pdf.js yields thin text.
 */
export async function extractPdfWithGeminiMultimodal(params: {
  pdfBuffer: Buffer;
  level: string;
  subject: string;
  apiKey?: string;
}): Promise<{
  queueItems: {
    level: string;
    pathway?: string;
    learning_area: string;
    strand_id: string;
    strand_title: string;
    sub_strand_id: string;
    sub_strand_title: string;
    slos: string[];
    scope_hints: string[];
    kiqs: string[];
    visual_tier: "tier1_svg" | "tier2_table" | "tier3_ai" | "none";
  }[];
}> {
  const apiKey = (params.apiKey || process.env.GEMINI_API_KEY || process.env.API_KEY || "").trim();
  if (!apiKey || params.pdfBuffer.length > 18 * 1024 * 1024) {
    return { queueItems: [] };
  }

  try {
    const { GoogleGenAI, Type } = await import("@google/genai");
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: [
        {
          inlineData: {
            mimeType: "application/pdf",
            data: params.pdfBuffer.toString("base64"),
          },
        },
        {
          text: `Extract ONLY substantive curriculum Strands and Sub-Strands for ${params.level} ${params.subject} as a JSON array. Ignore National Goals, Essence Statement, Core Competencies, Assessment Rubrics, and Appendix 1 classroom filler. Include Specific Learning Outcomes (slos), concrete content hints from Suggested Learning Experiences (scope_hints), Key Inquiry Questions (kiqs), and visual_tier ("tier1_svg" | "tier2_table" | "tier3_ai" | "none").`,
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              level: { type: Type.STRING },
              pathway: { type: Type.STRING },
              learning_area: { type: Type.STRING },
              strand_id: { type: Type.STRING },
              strand_title: { type: Type.STRING },
              sub_strand_id: { type: Type.STRING },
              sub_strand_title: { type: Type.STRING },
              slos: { type: Type.ARRAY, items: { type: Type.STRING } },
              scope_hints: { type: Type.ARRAY, items: { type: Type.STRING } },
              kiqs: { type: Type.ARRAY, items: { type: Type.STRING } },
              visual_tier: { type: Type.STRING },
            },
            required: ["strand_id", "strand_title", "sub_strand_id", "sub_strand_title"],
          },
        },
        maxOutputTokens: 8192,
      },
    });
    const parsed = JSON.parse(response.text || "[]");
    return { queueItems: Array.isArray(parsed) ? parsed : [] };
  } catch (err: any) {
    console.warn("[NotesExtractor] Multimodal PDF extraction fallback skipped:", err?.message || err);
    return { queueItems: [] };
  }
}

export async function extractDocumentSession(params: {
  userId: string;
  fileName: string;
  fileBuffer: Buffer;
  levelOverride?: string;
  subjectOverride?: string;
  resourceTypeOverride?: string;
  schoolLevelOverride?: string;
  splitMode?: NotesSplitMode;
  autoMergeShortUnits?: boolean;
  autoMergeMinWords?: number;
}): Promise<NotesExtractionSession> {
  ensureDirs();
  const {
    userId,
    fileName,
    fileBuffer,
    levelOverride,
    subjectOverride,
    resourceTypeOverride,
    schoolLevelOverride,
    splitMode = "sub_strands",
    autoMergeShortUnits: shouldAutoMerge = false,
    autoMergeMinWords = 280,
  } = params;
  const fileType = detectFileType(fileName);
  const sessionId = `ns_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

  let extracted: {
    pages: RawExtractedPage[];
    media: NotesMediaItem[];
    strippedWatermarksCount: number;
    filteredWatermarkImagesCount: number;
  };

  if (fileType === "pdf") {
    extracted = await extractPdfDocument(fileBuffer, sessionId);
  } else if (fileType === "docx") {
    extracted = await extractDocxDocument(fileBuffer, sessionId);
  } else if (fileType === "pptx") {
    extracted = await extractPptxDocument(fileBuffer, sessionId);
  } else if (fileType === "txt") {
    const rawText = fileBuffer.toString("utf8").replace(/\r\n/g, "\n").trim();
    extracted = {
      pages: [
        {
          locationLabel: "Page 1",
          pageNumber: 1,
          text: rawText,
          mediaIds: [],
        },
      ],
      media: [],
      strippedWatermarksCount: 0,
      filteredWatermarkImagesCount: 0,
    };
  } else {
    extracted = await extractSpreadsheetDocument(fileBuffer, sessionId, fileType);
  }

  const openingText = extracted.pages.slice(0, 3).map((p) => p.text).join("\n");
  const inferred = inferLevelAndSubject(fileName, openingText);
  const level = normalizeGradeLabel((levelOverride || "").trim() || inferred.level);
  const subject = (subjectOverride || "").trim() || inferred.subject;
  const hierarchy = buildDefaultHierarchy({
    level,
    subject,
    fileName,
    fileType,
    resourceType: resourceTypeOverride,
    schoolLevel: schoolLevelOverride,
  });

  const isCdMode = hierarchy.resourceType === "Curriculum Design";
  let extraFluffStripped = 0;

  // Resolve 3-tier KICD Curriculum Blueprint
  let resolvedBp: any = null;
  let alignmentSource = "None";
  try {
    const resBp = await resolveKicdCurriculumBlueprint({
      grade: level,
      subject,
      pdfBuffer: isCdMode ? fileBuffer : undefined,
      fileName,
    });
    resolvedBp = resBp.blueprint;
    alignmentSource = resBp.alignmentSource;
  } catch (bpErr) {
    console.warn("[NotesExtractor] Blueprint resolution warning:", bpErr);
  }
  console.log(`[NotesExtractor] Alignment source: ${alignmentSource}, resolvedBp:`, resolvedBp ? resolvedBp.id : "none");

  // Optional native multimodal fallback for scanned Curriculum Design PDFs yielding < 90 chars/page
  const avgCharsPerPage =
    extracted.pages.length > 0
      ? extracted.pages.reduce((sum, p) => sum + p.text.trim().length, 0) / extracted.pages.length
      : 0;
  let multimodalUnits: StoredLessonUnit[] = [];
  if (fileType === "pdf" && avgCharsPerPage < 90 && (process.env.GEMINI_API_KEY || process.env.API_KEY)) {
    const mm = await extractPdfWithGeminiMultimodal({
      pdfBuffer: fileBuffer,
      level,
      subject,
    });
    if (mm.queueItems.length > 0) {
      multimodalUnits = mm.queueItems.map((q, idx) => {
        const canonical = normalizeCanonicalStrand(q.strand_id || "1.0", q.strand_title);
        const subCode = String(q.sub_strand_id || `${idx + 1}.1`).trim();
        const subTitle = normalizeSubStrandTitle(subCode, q.sub_strand_title);
        const bodyLines = [
          `STRAND ${canonical.strandCode}: ${canonical.strandTitle}`,
          `SUB-STRAND ${subCode}: ${subTitle}`,
          q.slos?.length ? `Specific Learning Outcomes:\n${q.slos.map((s) => `- ${s}`).join("\n")}` : "",
          q.scope_hints?.length ? `Core Scope & Experiences:\n${q.scope_hints.map((s) => `- ${s}`).join("\n")}` : "",
          q.kiqs?.length ? `Key Inquiry Questions:\n${q.kiqs.map((s) => `- ${s}`).join("\n")}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");
        return {
          id: `unit_${idx + 1}_${crypto.randomBytes(3).toString("hex")}`,
          index: idx,
          strandCode: canonical.strandCode,
          strandTitle: canonical.strandTitle,
          canonicalStrandTitle: canonical.canonicalLabel,
          subStrandCode: subCode,
          title: subTitle,
          slug: buildCurriculumUnitSlug({
            grade: level,
            subject,
            subStrandCode: subCode,
            title: subTitle,
          }),
          menuOrder: computeSequentialMenuOrder(subCode, idx, false),
          sourceRange: "Pages 1–" + Math.max(1, extracted.pages.length),
          sourceCharCount: bodyLines.length,
          sourceWordCount: countWords(bodyLines),
          estimatedInputTokens: estimateTokens(bodyLines),
          rawText: bodyLines,
          mediaIds: [],
          selected: true,
          isFrontMatter: false,
          slos: q.slos || [],
          scopeHints: q.scope_hints || [],
          kiqs: q.kiqs || [],
          pathway: q.pathway,
          learningArea: q.learning_area || subject,
          visualTier:
            q.visual_tier === "tier1_svg" || q.visual_tier === "tier2_table" || q.visual_tier === "tier3_ai"
              ? q.visual_tier
              : inferVisualTierForUnit(subTitle, bodyLines),
        };
      });
    }
  }

  let units =
    multimodalUnits.length > 0
      ? recomputeUnitChain(multimodalUnits)
      : buildSegmentedUnits({
          pages: extracted.pages,
          level,
          subject,
          splitMode,
        }).map((u) => {
          const filtered = stripCurriculumDesignFluff(u.rawText, isCdMode);
          extraFluffStripped += filtered.strippedBlocksCount;
          const cleanBody = filtered.cleanedText || u.rawText;
          return {
            ...u,
            rawText: cleanBody,
            sourceCharCount: cleanBody.length,
            sourceWordCount: countWords(cleanBody),
            estimatedInputTokens: estimateTokens(cleanBody),
            ...(filtered.slos.length ? { slos: filtered.slos } : {}),
            ...(filtered.scopeHints.length ? { scopeHints: filtered.scopeHints } : {}),
            ...(filtered.kiqs.length ? { kiqs: filtered.kiqs } : {}),
            learningArea: subject,
          };
        });

  if (shouldAutoMerge) {
    units = autoMergeShortUnits(units, autoMergeMinWords).units;
  }
  units = validateExtractedUnits(units, hierarchy.resourceType);

  const baseline = getKicdWeeklyBaseline(hierarchy.schoolLevel || level, subject);
  const substantiveCount = Math.max(1, units.filter((u) => !u.isFrontMatter).length);
  units = units.map((u) => {
    const lessonMatch = u.rawText.match(/\b(?:lessons?\s*allocation|number\s*of\s*lessons|lessons?)\s*[:\-]?\s*(\d{1,2})\b/i);
    const allocatedLessons = lessonMatch ? Math.min(40, Math.max(1, Number(lessonMatch[1]))) : u.allocatedLessons;
    return {
      ...u,
      allocatedLessons,
      targetWordCount: computeTargetWordCountForUnit({
        grade: level,
        schoolLevel: hierarchy.schoolLevel,
        subject,
        allocatedLessons,
        totalUnitsInBook: substantiveCount,
        sourceWordCount: u.sourceWordCount,
        isFrontMatter: u.isFrontMatter,
      }),
    };
  });
  const bookTargetWordCount = units.reduce((sum, u) => sum + (u.targetWordCount || 0), 0);

  const strandWarnings = validateStrandSequence(units);
  let parityWarnings: StrandSequenceWarning[] = [];
  if (resolvedBp && Array.isArray(resolvedBp.strands) && resolvedBp.strands.length > 0) {
    const parityResult = applyBlueprintSubStrandParity({
      units,
      blueprint: resolvedBp,
      level,
      subject,
      sourcePageCount: extracted.pages.length,
    });
    units = parityResult.units;
    parityWarnings = parityResult.warnings;
  }

  const allWarnings = [...strandWarnings, ...parityWarnings];
  if (allWarnings.length > 0) {
    console.warn(`[NotesExtractor] Strand/Blueprint warnings for ${level} ${subject}:`, allWarnings);
  }

  const now = Date.now();

  const session: StoredNotesSession = {
    id: sessionId,
    userId,
    fileName,
    sourceFileNames: [fileName],
    fileType,
    fileSizeBytes: fileBuffer.length,
    pageOrSlideCount: extracted.pages.length,
    level,
    subject,
    hierarchy,
    splitMode,
    outputPackaging: "single",
    inputMode: isCdMode ? "KICD_CURRICULUM_DESIGN" : "SAMPLE_EXISTING_NOTES",
    kicdWeeklyLessons: baseline.weeklyLessons,
    bookTargetWordCount,
    strippedWatermarksCount: extracted.strippedWatermarksCount + extraFluffStripped,
    filteredWatermarkImagesCount: extracted.filteredWatermarkImagesCount,
    units,
    media: extracted.media,
    createdAt: now,
    updatedAt: now,
    alignmentSource,
    strandSequenceWarnings: allWarnings,
    resolvedBlueprint: resolvedBp,
  };

  saveStoredSession(session);
  return toPublicSession(session);
}

function extractMatchingReferenceExcerpts(
  unit: StoredLessonUnit,
  referenceChunks: { heading: string; text: string }[]
): string {
  if (!referenceChunks || referenceChunks.length === 0) return "";
  const stop = new Set(["the", "and", "for", "with", "from", "this", "that", "into", "notes", "lesson", "strand"]);
  const tokenize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !stop.has(w));
  const unitTokens = new Set([
    ...tokenize(unit.title),
    ...tokenize(unit.strandTitle),
    ...tokenize((unit.scopeHints || []).join(" ")),
  ]);
  const scored = referenceChunks
    .map((chunk) => {
      let score = 0;
      if (unit.subStrandCode && chunk.text.includes(unit.subStrandCode)) score += 20;
      if (chunk.heading.toLowerCase().includes(unit.title.toLowerCase().slice(0, 14))) score += 12;
      const chunkTokens = tokenize(`${chunk.heading} ${chunk.text.slice(0, 1500)}`);
      for (const ct of chunkTokens) {
        if (unitTokens.has(ct)) score += 2;
      }
      return { chunk, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  return scored
    .map((x) => `[${x.chunk.heading}]\n${x.chunk.text.slice(0, 4500)}`)
    .join("\n\n---\n\n")
    .slice(0, 12000);
}

/**
 * Extracts one or more uploaded documents in exact user order, supporting Tri-Mode Ingestion Gate:
 * - KICD_CURRICULUM_DESIGN: KICD Curriculum Design PDF as Master Blueprint
 * - SAMPLE_EXISTING_NOTES: Sample existing notes/slides/word doc
 * - HYBRID_DUAL_INPUT: KICD Curriculum Design as Master Blueprint + Sample Existing Notes as Reference Fact & Depth Bank
 */
export async function extractMultiDocumentSession(params: {
  userId: string;
  files: { fileName: string; fileBuffer: Buffer }[];
  blueprintFiles?: { fileName: string; fileBuffer: Buffer }[];
  referenceFiles?: { fileName: string; fileBuffer: Buffer }[];
  inputMode?: NotesInputMode;
  levelOverride?: string;
  subjectOverride?: string;
  resourceTypeOverride?: string;
  schoolLevelOverride?: string;
  splitMode?: NotesSplitMode;
  outputPackaging?: "single" | "merge" | "split";
  autoMergeShortUnits?: boolean;
  autoMergeMinWords?: number;
  kicdReference?: NotesExtractionSession["kicdReference"];
}): Promise<NotesExtractionSession> {
  ensureDirs();
  const {
    userId,
    files,
    blueprintFiles = [],
    referenceFiles = [],
    inputMode: requestedInputMode,
    levelOverride,
    subjectOverride,
    resourceTypeOverride,
    schoolLevelOverride,
    splitMode = "sub_strands",
    outputPackaging = files.length > 1 ? "merge" : "single",
    autoMergeShortUnits: shouldAutoMerge = false,
    autoMergeMinWords = 280,
    kicdReference,
  } = params;

  const allIncomingFiles =
    files && files.length > 0 ? files : [...blueprintFiles, ...referenceFiles];
  if (!allIncomingFiles || allIncomingFiles.length === 0) {
    throw new Error("No files provided for extraction.");
  }

  // Handle explicit single-file non-hybrid case fast
  if (
    allIncomingFiles.length === 1 &&
    outputPackaging !== "merge" &&
    requestedInputMode !== "HYBRID_DUAL_INPUT"
  ) {
    const single = await extractDocumentSession({
      userId,
      fileName: allIncomingFiles[0].fileName,
      fileBuffer: allIncomingFiles[0].fileBuffer,
      levelOverride,
      subjectOverride,
      resourceTypeOverride:
        requestedInputMode === "KICD_CURRICULUM_DESIGN"
          ? resourceTypeOverride || "Curriculum Design"
          : resourceTypeOverride,
      schoolLevelOverride,
      splitMode,
      autoMergeShortUnits: shouldAutoMerge,
      autoMergeMinWords,
    });
    const stored = loadStoredSession(single.id);
    if (stored) {
      stored.outputPackaging = outputPackaging;
      if (requestedInputMode) stored.inputMode = requestedInputMode;
      if (kicdReference) stored.kicdReference = kicdReference;
      saveStoredSession(stored);
      return toPublicSession(stored);
    }
    return single;
  }

  const sessionId = `ns_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

  const extractSingleBuffer = async (item: { fileName: string; fileBuffer: Buffer }) => {
    const fileType = detectFileType(item.fileName);
    if (fileType === "pdf") return await extractPdfDocument(item.fileBuffer, sessionId);
    if (fileType === "docx") return await extractDocxDocument(item.fileBuffer, sessionId);
    if (fileType === "pptx") return await extractPptxDocument(item.fileBuffer, sessionId);
    if (fileType === "txt") {
      return {
        pages: [
          {
            locationLabel: item.fileName,
            pageNumber: 1,
            text: item.fileBuffer.toString("utf8").replace(/\r\n/g, "\n").trim(),
            mediaIds: [] as string[],
          },
        ],
        media: [] as NotesMediaItem[],
        strippedWatermarksCount: 0,
        filteredWatermarkImagesCount: 0,
      };
    }
    return await extractSpreadsheetDocument(item.fileBuffer, sessionId, fileType);
  };

  // Determine effective Tri-Mode blueprint vs reference split
  let effectiveBlueprintFiles = blueprintFiles;
  let effectiveReferenceFiles = referenceFiles;
  if (
    requestedInputMode === "HYBRID_DUAL_INPUT" &&
    effectiveBlueprintFiles.length === 0 &&
    allIncomingFiles.length >= 2
  ) {
    // Auto-partition uploaded files when user dropped multiple files into generic dropzone under Hybrid Mode
    const cdIdx = allIncomingFiles.findIndex((f) => /curriculum|design|kicd|syllabus/i.test(f.fileName));
    const bpIdx = cdIdx >= 0 ? cdIdx : 0;
    effectiveBlueprintFiles = [allIncomingFiles[bpIdx]];
    effectiveReferenceFiles = allIncomingFiles.filter((_, idx) => idx !== bpIdx);
  }

  const resolvedInputMode: NotesInputMode =
    requestedInputMode ||
    (effectiveBlueprintFiles.length > 0 && effectiveReferenceFiles.length > 0
      ? "HYBRID_DUAL_INPUT"
      : resourceTypeOverride === "Curriculum Design"
      ? "KICD_CURRICULUM_DESIGN"
      : "SAMPLE_EXISTING_NOTES");

  // HYBRID_DUAL_INPUT: Blueprint files supply structure/SLOs; Reference files supply Kenyan examples, statutory citations & calculations
  if (resolvedInputMode === "HYBRID_DUAL_INPUT" && effectiveBlueprintFiles.length > 0) {
    const bpPages: RawExtractedPage[] = [];
    const combinedMedia: NotesMediaItem[] = [];
    let totalSizeBytes = 0;
    let totalStripped = 0;
    let totalFilteredImgs = 0;
    let nextPageNum = 1;
    const sourceFileNames: string[] = [];

    for (const bp of effectiveBlueprintFiles) {
      totalSizeBytes += bp.fileBuffer.length;
      sourceFileNames.push(bp.fileName);
      const ex = await extractSingleBuffer(bp);
      totalStripped += ex.strippedWatermarksCount;
      totalFilteredImgs += ex.filteredWatermarkImagesCount;
      for (const p of ex.pages) {
        bpPages.push({
          locationLabel: `${bp.fileName} (${p.locationLabel})`,
          pageNumber: nextPageNum++,
          text: p.text,
          mediaIds: p.mediaIds,
        });
      }
      combinedMedia.push(...ex.media);
    }

    const referenceChunks: { heading: string; text: string }[] = [];
    const referenceNames: string[] = [];
    for (const rf of effectiveReferenceFiles) {
      totalSizeBytes += rf.fileBuffer.length;
      sourceFileNames.push(rf.fileName);
      referenceNames.push(rf.fileName);
      const ex = await extractSingleBuffer(rf);
      totalStripped += ex.strippedWatermarksCount;
      totalFilteredImgs += ex.filteredWatermarkImagesCount;
      combinedMedia.push(...ex.media);
      const refText = ex.pages.map((p) => p.text).join("\n\n");
      const refSections = refText.split(/\n(?=(?:#{1,3}\s+|\d+\.\d+(?:\.\d+)?\s+[A-Z]))/);
      for (const sec of refSections) {
        const cleanSec = sec.trim();
        if (cleanSec.length < 40) continue;
        const firstLine = cleanSec.split(/\r?\n/)[0].replace(/^#+\s*/, "").trim().slice(0, 120);
        referenceChunks.push({ heading: firstLine || rf.fileName, text: cleanSec });
      }
    }

    const primaryFileName = effectiveBlueprintFiles[0].fileName;
    const primaryType = detectFileType(primaryFileName);
    const openingText = bpPages.slice(0, 3).map((p) => p.text).join("\n");
    const inferred = inferLevelAndSubject(primaryFileName, openingText);
    const level = normalizeGradeLabel((levelOverride || "").trim() || inferred.level);
    const subject = (subjectOverride || "").trim() || inferred.subject;
    const hierarchy = buildDefaultHierarchy({
      level,
      subject,
      fileName: primaryFileName,
      fileType: primaryType,
      resourceType: resourceTypeOverride || "Study Notes",
      schoolLevel: schoolLevelOverride,
    });
    const baseline = getKicdWeeklyBaseline(hierarchy.schoolLevel || level, subject);

    let units: StoredLessonUnit[] = buildSegmentedUnits({
      pages: bpPages,
      level,
      subject,
      splitMode: outputPackaging === "merge" ? "strands" : splitMode,
    }).map((u) => {
      const filtered = stripCurriculumDesignFluff(u.rawText, true);
      totalStripped += filtered.strippedBlocksCount;
      const cleanBody = filtered.cleanedText || u.rawText;
      const refContext = extractMatchingReferenceExcerpts(
        { ...u, scopeHints: filtered.scopeHints },
        referenceChunks
      );
      const lessonMatch = cleanBody.match(/\b(?:lessons?\s*allocation|number\s*of\s*lessons|lessons?)\s*[:\-]?\s*(\d{1,2})\b/i);
      const allocatedLessons = lessonMatch ? Math.min(40, Math.max(1, Number(lessonMatch[1]))) : undefined;
      return {
        ...u,
        rawText: cleanBody,
        sourceCharCount: cleanBody.length,
        sourceWordCount: countWords(cleanBody),
        estimatedInputTokens: estimateTokens(cleanBody),
        ...(filtered.slos.length ? { slos: filtered.slos } : {}),
        ...(filtered.scopeHints.length ? { scopeHints: filtered.scopeHints } : {}),
        ...(filtered.kiqs.length ? { kiqs: filtered.kiqs } : {}),
        ...(allocatedLessons ? { allocatedLessons } : {}),
        ...(refContext ? { referenceContext: refContext } : {}),
        learningArea: subject,
      };
    });

    if (shouldAutoMerge) {
      units = autoMergeShortUnits(units, autoMergeMinWords).units;
    }
    const substantiveCount = Math.max(1, units.filter((u) => !u.isFrontMatter).length);
    units = validateExtractedUnits(units, "Curriculum Design").map((u) => ({
      ...u,
      targetWordCount: computeTargetWordCountForUnit({
        grade: level,
        schoolLevel: hierarchy.schoolLevel,
        subject,
        allocatedLessons: u.allocatedLessons,
        totalUnitsInBook: substantiveCount,
        sourceWordCount: u.sourceWordCount,
        isFrontMatter: u.isFrontMatter,
      }),
    }));

    const now = Date.now();
    const session: StoredNotesSession = {
      id: sessionId,
      userId,
      fileName: primaryFileName,
      sourceFileNames,
      fileType: primaryType,
      fileSizeBytes: totalSizeBytes,
      pageOrSlideCount: bpPages.length,
      level,
      subject,
      hierarchy,
      splitMode,
      outputPackaging,
      inputMode: "HYBRID_DUAL_INPUT",
      blueprintFileNames: effectiveBlueprintFiles.map((b) => b.fileName),
      referenceFileNames: referenceNames,
      kicdWeeklyLessons: baseline.weeklyLessons,
      bookTargetWordCount: units.reduce((sum, u) => sum + (u.targetWordCount || 0), 0),
      kicdReference,
      strippedWatermarksCount: totalStripped,
      filteredWatermarkImagesCount: totalFilteredImgs,
      units,
      media: combinedMedia,
      createdAt: now,
      updatedAt: now,
    };
    saveStoredSession(session);
    return toPublicSession(session);
  }

  const combinedPages: RawExtractedPage[] = [];
  const combinedMedia: NotesMediaItem[] = [];
  let totalSizeBytes = 0;
  let totalStripped = 0;
  let totalFilteredImgs = 0;
  let nextPageNum = 1;
  const sourceFileNames: string[] = [];

  for (let fIdx = 0; fIdx < allIncomingFiles.length; fIdx++) {
    const item = allIncomingFiles[fIdx];
    totalSizeBytes += item.fileBuffer.length;
    sourceFileNames.push(item.fileName);

    const extracted = await extractSingleBuffer(item);

    totalStripped += extracted.strippedWatermarksCount;
    totalFilteredImgs += extracted.filteredWatermarkImagesCount;

    // Prefix section header when merging multiple files so document order is clear
    const docTitle = path.basename(item.fileName, path.extname(item.fileName)).replace(/[_-]+/g, " ").trim();
    for (let pIdx = 0; pIdx < extracted.pages.length; pIdx++) {
      const p = extracted.pages[pIdx];
      const textWithMarker =
        outputPackaging === "merge" && allIncomingFiles.length > 1 && pIdx === 0
          ? `## ${fIdx + 1}. ${docTitle}\n${p.text}`
          : p.text;
      combinedPages.push({
        locationLabel: `${item.fileName} (${p.locationLabel})`,
        pageNumber: nextPageNum++,
        text: textWithMarker,
        mediaIds: p.mediaIds,
      });
    }
    combinedMedia.push(...extracted.media);
  }

  const primaryFileName =
    allIncomingFiles.length === 1
      ? allIncomingFiles[0].fileName
      : `${path.basename(allIncomingFiles[0].fileName, path.extname(allIncomingFiles[0].fileName))}-merged-${allIncomingFiles.length}-files`;
  const primaryType = detectFileType(allIncomingFiles[0].fileName);
  const openingText = combinedPages.slice(0, 3).map((p) => p.text).join("\n");
  const inferred = inferLevelAndSubject(primaryFileName, openingText);
  const level = normalizeGradeLabel((levelOverride || "").trim() || inferred.level);
  const subject = (subjectOverride || "").trim() || inferred.subject;
  const hierarchy = buildDefaultHierarchy({
    level,
    subject,
    fileName: primaryFileName,
    fileType: primaryType,
    resourceType:
      resolvedInputMode === "KICD_CURRICULUM_DESIGN"
        ? resourceTypeOverride || "Curriculum Design"
        : resourceTypeOverride,
    schoolLevel: schoolLevelOverride,
  });

  let units: StoredLessonUnit[];
  const isCdMode =
    hierarchy.resourceType === "Curriculum Design" ||
    resolvedInputMode === "KICD_CURRICULUM_DESIGN";
  if (outputPackaging === "merge") {
    const rawMergedText = combinedPages.map((p) => p.text).join("\n\n").trim();
    const filteredMerged = stripCurriculumDesignFluff(rawMergedText, isCdMode);
    totalStripped += filteredMerged.strippedBlocksCount;
    const mergedText = filteredMerged.cleanedText || rawMergedText;
    const allMediaIds = Array.from(new Set(combinedPages.flatMap((p) => p.mediaIds)));
    const inferredMergedStrand = inferStrandMetadataFromContent(mergedText, subject, primaryFileName);
    const rawTailTitle =
      allIncomingFiles.length > 1
        ? "Combined Study Guide"
        : path.basename(allIncomingFiles[0].fileName, path.extname(allIncomingFiles[0].fileName)).replace(/[_-]+/g, " ");
    const mergedTitle = dedupeLeadGradeSubjectTitle(level, subject, rawTailTitle);
    const mergedSlug = buildCleanExportFilename({
      grade: level,
      subject,
      title: mergedTitle,
      maxLen: 80,
    });
    units = validateExtractedUnits(
      [
        {
          id: `unit_merged_${crypto.randomBytes(3).toString("hex")}`,
          index: 0,
          strandCode: inferredMergedStrand.strandCode,
          strandTitle: inferredMergedStrand.strandTitle,
          canonicalStrandTitle: inferredMergedStrand.canonicalStrandTitle,
          subStrandCode: inferredMergedStrand.strandCode,
          title: mergedTitle,
          slug: mergedSlug,
          menuOrder: 10000,
          sourceRange:
            combinedPages.length <= 1
              ? "Page 1"
              : `Pages 1–${combinedPages.length} (${allIncomingFiles.length} files)`,
          sourceCharCount: mergedText.length,
          sourceWordCount: countWords(mergedText),
          estimatedInputTokens: estimateTokens(mergedText),
          rawText: mergedText,
          mediaIds: allMediaIds,
          selected: true,
          isFrontMatter: false,
          ...(filteredMerged.slos.length ? { slos: filteredMerged.slos } : {}),
          ...(filteredMerged.scopeHints.length ? { scopeHints: filteredMerged.scopeHints } : {}),
          ...(filteredMerged.kiqs.length ? { kiqs: filteredMerged.kiqs } : {}),
          learningArea: subject,
        },
      ],
      hierarchy.resourceType
    );
  } else {
    units = buildSegmentedUnits({
      pages: combinedPages,
      level,
      subject,
      splitMode,
    }).map((u) => {
      const filtered = stripCurriculumDesignFluff(u.rawText, isCdMode);
      totalStripped += filtered.strippedBlocksCount;
      const cleanBody = filtered.cleanedText || u.rawText;
      return {
        ...u,
        rawText: cleanBody,
        sourceCharCount: cleanBody.length,
        sourceWordCount: countWords(cleanBody),
        estimatedInputTokens: estimateTokens(cleanBody),
        ...(filtered.slos.length ? { slos: filtered.slos } : {}),
        ...(filtered.scopeHints.length ? { scopeHints: filtered.scopeHints } : {}),
        ...(filtered.kiqs.length ? { kiqs: filtered.kiqs } : {}),
        learningArea: subject,
      };
    });
    if (shouldAutoMerge) {
      units = autoMergeShortUnits(units, autoMergeMinWords).units;
    }
    units = validateExtractedUnits(units, hierarchy.resourceType);
  }

  const baseline = getKicdWeeklyBaseline(hierarchy.schoolLevel || level, subject);
  const substantiveCount = Math.max(1, units.filter((u) => !u.isFrontMatter).length);
  units = units.map((u) => {
    const lessonMatch = u.rawText.match(/\b(?:lessons?\s*allocation|number\s*of\s*lessons|lessons?)\s*[:\-]?\s*(\d{1,2})\b/i);
    const allocatedLessons = lessonMatch ? Math.min(40, Math.max(1, Number(lessonMatch[1]))) : u.allocatedLessons;
    return {
      ...u,
      allocatedLessons,
      targetWordCount: computeTargetWordCountForUnit({
        grade: level,
        schoolLevel: hierarchy.schoolLevel,
        subject,
        allocatedLessons,
        totalUnitsInBook: substantiveCount,
        sourceWordCount: u.sourceWordCount,
        isFrontMatter: u.isFrontMatter,
      }),
    };
  });

  const now = Date.now();
  const session: StoredNotesSession = {
    id: sessionId,
    userId,
    fileName: primaryFileName,
    sourceFileNames,
    fileType: primaryType,
    fileSizeBytes: totalSizeBytes,
    pageOrSlideCount: combinedPages.length,
    level,
    subject,
    hierarchy,
    splitMode,
    outputPackaging,
    inputMode: resolvedInputMode,
    kicdWeeklyLessons: baseline.weeklyLessons,
    bookTargetWordCount: units.reduce((sum, u) => sum + (u.targetWordCount || 0), 0),
    kicdReference,
    strippedWatermarksCount: totalStripped,
    filteredWatermarkImagesCount: totalFilteredImgs,
    units,
    media: combinedMedia,
    createdAt: now,
    updatedAt: now,
  };

  saveStoredSession(session);
  return toPublicSession(session);
}

/**
 * Creates a curriculum extraction session from raw pasted text (e.g. Google Drive view-only fallback).
 */
export async function extractTextSession(params: {
  userId: string;
  title?: string;
  rawText: string;
  levelOverride?: string;
  subjectOverride?: string;
  resourceTypeOverride?: string;
  schoolLevelOverride?: string;
  splitMode?: NotesSplitMode;
  outputPackaging?: "single" | "merge" | "split";
  kicdReference?: NotesExtractionSession["kicdReference"];
}): Promise<NotesExtractionSession> {
  const cleaned = String(params.rawText || "").trim();
  if (cleaned.length < 40) {
    throw new Error("Please paste at least 40 characters of curriculum text.");
  }
  const safeBase = (params.title || "pasted-curriculum-notes")
    .trim()
    .replace(/[^a-zA-Z0-9._\-\s]/g, "")
    .slice(0, 60) || "pasted-curriculum-notes";
  const fileName = safeBase.endsWith(".txt") ? safeBase : `${safeBase}.txt`;

  return await extractMultiDocumentSession({
    userId: params.userId,
    files: [{ fileName, fileBuffer: Buffer.from(cleaned, "utf8") }],
    levelOverride: params.levelOverride,
    subjectOverride: params.subjectOverride,
    resourceTypeOverride: params.resourceTypeOverride,
    schoolLevelOverride: params.schoolLevelOverride,
    splitMode: params.splitMode || "sub_strands",
    outputPackaging: params.outputPackaging || "single",
    kicdReference: params.kicdReference,
  });
}

export function updateSessionUnitsConfig(
  sessionId: string,
  userId: string,
  updates: {
    level?: string;
    subject?: string;
    hierarchy?: Partial<NotesCurriculumHierarchy>;
    units?: {
      id: string;
      title?: string;
      slug?: string;
      strandTitle?: string;
      selected?: boolean;
      menuOrder?: number;
    }[];
    mergeUnitIdWithPrevious?: string;
    autoMergeMinWords?: number;
  },
  isSuperAdmin = false
): NotesExtractionSession | null {
  const session = loadStoredSession(sessionId);
  if (!session) return null;
  if (!isSuperAdmin && session.userId !== userId) {
    throw new Error("Forbidden");
  }

  if (typeof updates.level === "string" && updates.level.trim()) {
    session.level = normalizeGradeLabel(updates.level.trim());
  }
  if (typeof updates.subject === "string" && updates.subject.trim()) {
    session.subject = updates.subject.trim();
  }

  const currentHierarchy =
    session.hierarchy ||
    buildDefaultHierarchy({
      level: session.level,
      subject: session.subject,
      fileName: session.fileName,
      fileType: session.fileType,
    });

  if (updates.hierarchy) {
    const nextGrade = updates.hierarchy.grade?.trim()
      ? normalizeGradeLabel(updates.hierarchy.grade.trim())
      : updates.level?.trim()
      ? normalizeGradeLabel(updates.level.trim())
      : currentHierarchy.grade;
    const nextSubject = updates.hierarchy.subject?.trim()
      ? updates.hierarchy.subject.trim()
      : updates.subject?.trim()
      ? updates.subject.trim()
      : currentHierarchy.subject;
    const nextSchoolLevel = updates.hierarchy.schoolLevel?.trim()
      ? updates.hierarchy.schoolLevel.trim()
      : updates.hierarchy.grade?.trim() || updates.level?.trim()
      ? inferSchoolLevelFromGrade(nextGrade)
      : currentHierarchy.schoolLevel;

    session.hierarchy = {
      resourceType: updates.hierarchy.resourceType?.trim() || currentHierarchy.resourceType,
      schoolLevel: nextSchoolLevel,
      grade: nextGrade,
      subject: nextSubject,
    };
    session.level = nextGrade;
    session.subject = nextSubject;
  } else {
    session.hierarchy = {
      ...currentHierarchy,
      grade: session.level,
      subject: session.subject,
    };
  }

  if (Array.isArray(updates.units)) {
    const map = new Map(updates.units.map((u) => [u.id, u]));
    session.units = session.units.map((unit) => {
      const patch = map.get(unit.id);
      if (!patch) return unit;
      const nextStrandTitle =
        typeof patch.strandTitle === "string" && patch.strandTitle.trim()
          ? patch.strandTitle.trim()
          : unit.strandTitle;
      const canonicalStrand = normalizeCanonicalStrand(unit.strandCode, nextStrandTitle);
      return {
        ...unit,
        title: typeof patch.title === "string" && patch.title.trim() ? patch.title.trim() : unit.title,
        slug:
          typeof patch.slug === "string" && patch.slug.trim()
            ? slugifyCurriculumText(patch.slug.trim(), 90)
            : unit.slug,
        strandTitle: canonicalStrand.strandTitle,
        canonicalStrandTitle: canonicalStrand.canonicalLabel,
        menuOrder:
          typeof patch.menuOrder === "number" && Number.isFinite(patch.menuOrder)
            ? Math.max(0, Math.round(patch.menuOrder))
            : unit.menuOrder ?? computeSequentialMenuOrder(unit.subStrandCode, unit.index, unit.isFrontMatter),
        selected: typeof patch.selected === "boolean" ? patch.selected : unit.selected,
      };
    });
  }

  if (updates.mergeUnitIdWithPrevious) {
    const idx = session.units.findIndex((u) => u.id === updates.mergeUnitIdWithPrevious);
    if (idx > 0) {
      session.units[idx - 1] = mergeUnitPair(session.units[idx - 1], session.units[idx], "after");
      session.units.splice(idx, 1);
    }
  }

  if (typeof updates.autoMergeMinWords === "number" && Number.isFinite(updates.autoMergeMinWords)) {
    session.units = autoMergeShortUnits(session.units, updates.autoMergeMinWords).units;
  }

  session.units = recomputeUnitChain(session.units);
  session.updatedAt = Date.now();
  saveStoredSession(session);
  return toPublicSession(session);
}

export interface StrandSequenceWarning {
  unitId: string;
  strandCode: string;
  subStrandCode: string;
  title: string;
  message: string;
}

export function validateStrandSequence(
  units: Array<{ id: string; strandCode: string; subStrandCode: string; title: string; isFrontMatter?: boolean }>
): StrandSequenceWarning[] {
  const warnings: StrandSequenceWarning[] = [];
  if (!Array.isArray(units) || units.length === 0) return warnings;

  const substantive = units.filter((u) => !u.isFrontMatter);
  const strandNums: number[] = [];

  for (const u of substantive) {
    const codeStr = String(u.strandCode || u.subStrandCode || "").trim();
    const match = codeStr.match(/^(\d+)(?:\.\d+)*$/);
    if (match) {
      const sNum = parseInt(match[1], 10);
      if (Number.isFinite(sNum)) {
        strandNums.push(sNum);
      }
    }
  }

  if (strandNums.length === 0) return warnings;

  // Check for out of order or gaps
  let expectedNext = strandNums[0];
  for (let i = 0; i < substantive.length; i++) {
    const u = substantive[i];
    const codeStr = String(u.strandCode || u.subStrandCode || "").trim();
    const match = codeStr.match(/^(\d+)(?:\.\d+)*$/);
    if (!match) continue;
    const sNum = parseInt(match[1], 10);

    if (sNum < expectedNext) {
      warnings.push({
        unitId: u.id,
        strandCode: u.strandCode,
        subStrandCode: u.subStrandCode,
        title: u.title,
        message: `Strand sequence regression detected: Strand ${sNum}.0 appears after Strand ${expectedNext}.0.`,
      });
    } else if (sNum > expectedNext + 1) {
      warnings.push({
        unitId: u.id,
        strandCode: u.strandCode,
        subStrandCode: u.subStrandCode,
        title: u.title,
        message: `Strand sequence gap detected: Jump from Strand ${expectedNext}.0 to Strand ${sNum}.0 (missing intermediate strand).`,
      });
    }
    expectedNext = Math.max(expectedNext, sNum);
  }

  return warnings;
}

/**
 * Checks extracted units against a KICD blueprint to enforce strict sub-strand parity:
 * 1. Replaces vague generic titles (e.g. "Overview of Capacitors") with exact blueprint titles when codes match.
 * 2. Auto-inserts missing blueprint sub-strand X.Y entries into the unit list in canonical order.
 * 3. Returns structured parity warnings alongside the updated units array.
 */
export function applyBlueprintSubStrandParity(params: {
  units: StoredLessonUnit[];
  blueprint: {
    strands: Array<{
      strandNumber: number;
      strandTitle: string;
      subStrands: Array<{
        code: string;
        title: string;
        suggestedLessons?: number;
        specificLearningOutcomes?: string[];
        learningExperiences?: string[];
        keyInquiryQuestions?: string[];
        lessonTopics?: string[];
        keyTerms?: string[];
      }>;
    }>;
  };
  level: string;
  subject: string;
  sourcePageCount?: number;
}): { units: StoredLessonUnit[]; warnings: StrandSequenceWarning[]; insertedCount: number } {
  const warnings: StrandSequenceWarning[] = [];
  const nextUnits = [...params.units];
  const existingCodes = new Set<string>();
  const existingTitleNorms = new Set<string>();

  const STOP_WORDS = new Set([
    "the", "a", "an", "of", "in", "on", "to", "for", "and", "or", "by", "with", "at", "from", "into",
  ]);
  const stripOverviewPrefix = (t: string) =>
    String(t || "")
      .replace(/^\d+(?:\.\d+)*\s*/, "")
      .replace(/^(?:overview|introduction|summary|notes)\s+(?:of|to|on|about)\s+(?:the\s+)?/i, "")
      .trim();

  const normTitle = (t: string) =>
    String(t || "")
      .toLowerCase()
      .replace(/^\d+(?:\.\d+)*\s*/, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();

  const tokenizeCore = (t: string): string[] =>
    normTitle(stripOverviewPrefix(t))
      .split(" ")
      .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));

  const titleSimilarityScore = (unitTitle: string, bpTitle: string): number => {
    const uCore = normTitle(stripOverviewPrefix(unitTitle));
    const bCore = normTitle(stripOverviewPrefix(bpTitle));
    if (!uCore || !bCore) return 0;
    if (uCore === bCore) return 1;
    if (uCore.length >= 6 && bCore.length >= 6 && (uCore.includes(bCore) || bCore.includes(uCore))) {
      const shorter = Math.min(uCore.length, bCore.length);
      const longer = Math.max(uCore.length, bCore.length);
      return Math.max(0.75, shorter / longer);
    }
    const uToks = new Set(tokenizeCore(unitTitle));
    const bToks = new Set(tokenizeCore(bpTitle));
    if (uToks.size === 0 || bToks.size === 0) return 0;
    let shared = 0;
    for (const tok of uToks) {
      if (bToks.has(tok)) shared++;
    }
    if (shared === 0) return 0;
    const containment = shared / Math.min(uToks.size, bToks.size);
    const jaccard = shared / (uToks.size + bToks.size - shared);
    if (shared >= 2 && containment >= 0.75) return Math.max(jaccard, containment * 0.9);
    return jaccard;
  };

  // First pass: index blueprint entries and repair exact-code or title-matched generic/unnumbered titles
  interface BpEntry {
    code: string;
    strandNumber: number;
    strandTitle: string;
    sub: any;
  }
  const bpEntries: BpEntry[] = [];
  const bpByCode = new Map<string, BpEntry>();
  for (const strand of params.blueprint.strands) {
    for (const sub of strand.subStrands || []) {
      const code = String(sub.code || "").trim();
      if (code) {
        const entry: BpEntry = {
          code,
          strandNumber: strand.strandNumber,
          strandTitle: strand.strandTitle,
          sub,
        };
        bpEntries.push(entry);
        bpByCode.set(code, entry);
      }
    }
  }

  const matchedBpCodes = new Set<string>();
  const unitExactMatch = new Map<number, BpEntry>();
  for (let i = 0; i < nextUnits.length; i++) {
    const u = nextUnits[i];
    if (u.isFrontMatter) continue;
    const code = String(u.subStrandCode || "").trim();
    const matchBp = code ? bpByCode.get(code) : undefined;
    if (matchBp) {
      unitExactMatch.set(i, matchBp);
      matchedBpCodes.add(matchBp.code);
    }
  }

  for (let i = 0; i < nextUnits.length; i++) {
    const u = nextUnits[i];
    if (u.isFrontMatter) continue;
    const currentCode = String(u.subStrandCode || "").trim();
    let matchBp = unitExactMatch.get(i);
    let matchedBySimilarity = false;

    if (!matchBp) {
      // Try normalized title similarity against unmatched blueprint sub-strands
      // (catches unnumbered "Overview of Islamic Finance", "Overview of the Abbasid Dynasty", etc.)
      let bestEntry: BpEntry | undefined;
      let bestScore = 0;
      for (const entry of bpEntries) {
        if (matchedBpCodes.has(entry.code)) continue;
        const score = titleSimilarityScore(u.title, String(entry.sub?.title || ""));
        if (score > bestScore) {
          bestScore = score;
          bestEntry = entry;
        }
      }
      if (bestEntry && bestScore >= 0.65) {
        matchBp = bestEntry;
        matchedBpCodes.add(bestEntry.code);
        matchedBySimilarity = true;
      }
    }

    if (matchBp && matchBp.sub?.title) {
      const bpCode = matchBp.code;
      const bpCanonical = normalizeCanonicalStrand(`${matchBp.strandNumber}.0`, matchBp.strandTitle);
      const isOverviewTitle = /^overview\s+of\b/i.test(String(u.title || "").trim());
      const shouldRename = isOverviewTitle || matchedBySimilarity;
      const exactTitle = shouldRename
        ? normalizeSubStrandTitle(bpCode, String(matchBp.sub.title).trim())
        : u.title;
      const slos =
        Array.isArray(u.slos) && u.slos.length > 0
          ? u.slos
          : Array.isArray(matchBp.sub.specificLearningOutcomes)
          ? matchBp.sub.specificLearningOutcomes
          : [];
      const scopeHints =
        Array.isArray(u.scopeHints) && u.scopeHints.length > 0
          ? u.scopeHints
          : [
              ...(Array.isArray(matchBp.sub.learningExperiences) ? matchBp.sub.learningExperiences : []),
              ...(Array.isArray(matchBp.sub.lessonTopics) ? matchBp.sub.lessonTopics : []),
            ];
      const kiqs =
        Array.isArray(u.kiqs) && u.kiqs.length > 0
          ? u.kiqs
          : Array.isArray(matchBp.sub.keyInquiryQuestions)
          ? matchBp.sub.keyInquiryQuestions
          : [];

      if (shouldRename || currentCode !== bpCode) {
        nextUnits[i] = {
          ...u,
          strandCode: bpCanonical.strandCode,
          strandTitle: bpCanonical.strandTitle,
          canonicalStrandTitle: bpCanonical.canonicalLabel,
          subStrandCode: bpCode,
          title: exactTitle,
          slug: buildCurriculumUnitSlug({
            grade: params.level,
            subject: params.subject,
            subStrandCode: bpCode,
            title: exactTitle,
          }),
          menuOrder: computeSequentialMenuOrder(bpCode, i, false),
          slos,
          scopeHints,
          kiqs,
        };
        warnings.push({
          unitId: u.id,
          strandCode: bpCanonical.strandCode,
          subStrandCode: bpCode,
          title: exactTitle,
          message: `Matched "${u.title}" (${matchedBySimilarity ? "title similarity" : "code"}) to official KICD blueprint "${bpCode} ${exactTitle}".`,
        });
      }

      existingCodes.add(bpCode);
      const bpParentMatch = bpCode.match(/^(\d+\.\d+)\.\d+/);
      if (bpParentMatch) existingCodes.add(bpParentMatch[1]);
      existingTitleNorms.add(normTitle(exactTitle));
      existingTitleNorms.add(normTitle(String(matchBp.sub.title)));
    } else if (currentCode) {
      existingCodes.add(currentCode);
      const parentMatch = currentCode.match(/^(\d+\.\d+)\.\d+/);
      if (parentMatch) existingCodes.add(parentMatch[1]);
    }
    existingTitleNorms.add(normTitle(nextUnits[i].title));
    existingTitleNorms.add(normTitle(stripOverviewPrefix(u.title)));
  }

  // Second pass: detect and auto-insert missing blueprint sub-strands
  let insertedCount = 0;
  for (const strand of params.blueprint.strands) {
    const canonical = normalizeCanonicalStrand(`${strand.strandNumber}.0`, strand.strandTitle);
    for (const sub of strand.subStrands || []) {
      const code = String(sub.code || "").trim();
      const rawBpTitle = String(sub.title || "").trim();
      if (!code || !rawBpTitle) continue;
      if (matchedBpCodes.has(code) || existingCodes.has(code) || existingTitleNorms.has(normTitle(rawBpTitle))) {
        continue;
      }

      const cleanTitle = normalizeSubStrandTitle(code, rawBpTitle);
      const slos = Array.isArray(sub.specificLearningOutcomes) ? sub.specificLearningOutcomes : [];
      const learningExperiences = Array.isArray(sub.learningExperiences) ? sub.learningExperiences : [];
      const lessonTopics = Array.isArray(sub.lessonTopics) ? sub.lessonTopics : [];
      const scopeHints = [...learningExperiences, ...lessonTopics];
      const kiqs = Array.isArray(sub.keyInquiryQuestions) ? sub.keyInquiryQuestions : [];
      const bodyLines = [
        `STRAND ${canonical.strandCode}: ${canonical.strandTitle}`,
        `SUB-STRAND ${code}: ${cleanTitle}`,
        slos.length ? `Specific Learning Outcomes:\n${slos.map((s) => `- ${s}`).join("\n")}` : "",
        lessonTopics.length ? `Lesson Topics:\n${lessonTopics.map((s) => `- ${s}`).join("\n")}` : "",
        learningExperiences.length
          ? `Core Scope & Experiences:\n${learningExperiences.map((s) => `- ${s}`).join("\n")}`
          : "",
        kiqs.length ? `Key Inquiry Questions:\n${kiqs.map((s) => `- ${s}`).join("\n")}` : "",
        Array.isArray(sub.keyTerms) && sub.keyTerms.length ? `Key Terms: ${sub.keyTerms.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      const newUnitId = `unit_bp_${code.replace(/[^a-zA-Z0-9]/g, "_")}_${crypto.randomBytes(3).toString("hex")}`;
      nextUnits.push({
        id: newUnitId,
        index: nextUnits.length,
        strandCode: canonical.strandCode,
        strandTitle: canonical.strandTitle,
        canonicalStrandTitle: canonical.canonicalLabel,
        subStrandCode: code,
        title: cleanTitle,
        slug: buildCurriculumUnitSlug({
          grade: params.level,
          subject: params.subject,
          subStrandCode: code,
          title: cleanTitle,
        }),
        menuOrder: computeSequentialMenuOrder(code, nextUnits.length, false),
        sourceRange: `Blueprint ${code}` + (params.sourcePageCount ? ` (Pages 1–${params.sourcePageCount})` : ""),
        sourceCharCount: bodyLines.length,
        sourceWordCount: countWords(bodyLines),
        estimatedInputTokens: estimateTokens(bodyLines),
        rawText: bodyLines,
        mediaIds: [],
        selected: true,
        isFrontMatter: false,
        allocatedLessons: sub.suggestedLessons || 3,
        slos,
        scopeHints,
        kiqs,
        learningArea: params.subject,
        visualTier: inferVisualTierForUnit(cleanTitle, bodyLines),
      });
      insertedCount++;
      matchedBpCodes.add(code);
      existingCodes.add(code);
      existingTitleNorms.add(normTitle(rawBpTitle));

      warnings.push({
        unitId: newUnitId,
        strandCode: canonical.strandCode,
        subStrandCode: code,
        title: cleanTitle,
        message: `Blueprint parity gap auto-inserted: missing sub-strand "${code} ${cleanTitle}" added to queue.`,
      });
    }
  }

  return {
    units: insertedCount > 0 ? recomputeUnitChain(nextUnits) : nextUnits,
    warnings,
    insertedCount,
  };
}
