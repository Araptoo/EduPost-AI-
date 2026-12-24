import {
  AlignmentType,
  BorderStyle,
  convertMillimetersToTwip,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  NumberFormat,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  SectionType,
  ShadingType,
  Table,
  TableCell,
  TableOfContents,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from "docx";
import fs from "fs";
import * as he from "he";
import JSZip from "jszip";
import fetch from "node-fetch";
import sharp from "sharp";
import {
  NotesCurriculumHierarchy,
  NotesGenerationJob,
  NotesGenerationUnitResult,
  NotesOriginalityMode,
  NotesOutputPackaging,
  WPSite,
} from "../src/types";
import {
  DesignThemeConfig,
  resolveExportTheme,
  stripHash,
} from "../src/lib/designThemes";
import { resolveSafeMediaPath } from "./notesExtractor";
import { renderSvgToPngBuffer, runWithConcurrency } from "./originalDiagramEngine";
import { dedupeLeadGradeSubjectTitle } from "../src/lib/curriculumHierarchy";
import { runAutomatedQaGate, verifyAndRepairFigurePlacementHtml } from "../src/lib/qaSanitizer";

export type TextbookPathway = "STEM" | "BUSINESS" | "LANGUAGES" | "SOCIAL_SCIENCES" | "ARTS_SPORTS";

export function getPathwayProfile(subject: string): {
  pathway: TextbookPathway;
  keyFeatureLabel: string;
  evidenceLabel: string;
  copyrightItemsLabel: string;
} {
  const sub = String(subject || "").toLowerCase();
  if (/physical\s*education|\bp\.?e\.?\b|sports?\s*(?:science|and\s*recreation)?|fine\s*arts?|visual\s*arts?|performing\s*arts?|music|drama|theatre|dance/i.test(sub)) {
    return {
      pathway: "ARTS_SPORTS",
      keyFeatureLabel: "performance drills",
      evidenceLabel: "artistic compositions, tactical choreography plans, physical drills, and portfolio records",
      copyrightItemsLabel: "technique diagrams, score/layout guides, practical rubrics, revision questions, or marking schemes",
    };
  }
  if (/history|geography|\bcre\b|\bire\b|\bhre\b|islamic\s*religious|christian\s*religious|hindu\s*religious|social\s*(?:studies|sciences?)|\bcsl\b|citizenship/i.test(sub)) {
    return {
      pathway: "SOCIAL_SCIENCES",
      keyFeatureLabel: "case studies",
      evidenceLabel: "historical timelines, geographical mapping data, civic case studies, and ethical dilemmas",
      copyrightItemsLabel: "maps, timelines, data tables, source extracts, revision questions, or marking schemes",
    };
  }
  if (/math|chem|\bphys(?:ics)?\b|bio|science|computer|pre-tech|agriculture|home science|aviation|power|building|technical\s*drawing/i.test(sub)) {
    return {
      pathway: "STEM",
      keyFeatureLabel: "apparatus",
      evidenceLabel: "experimental readings, calculated derivations, and laboratory procedures",
      copyrightItemsLabel: "custom diagrams, data tables, revision questions, or marking schemes",
    };
  }
  if (/business|accounting|economics|entrepreneurship|financial/i.test(sub)) {
    return {
      pathway: "BUSINESS",
      keyFeatureLabel: "ledger tables",
      evidenceLabel: "financial schedules, ledger entries, balance sheet calculations, and market analyses",
      copyrightItemsLabel: "custom diagrams, ledger tables, financial schedules, revision questions, or marking schemes",
    };
  }
  if (/english|kiswahili|french|german|arabic|chinese|sign language|literature|languages/i.test(sub)) {
    return {
      pathway: "LANGUAGES",
      keyFeatureLabel: "linguistic structures",
      evidenceLabel: "literary text analyses, grammatical exemplars, discourse structures, and communicative tasks",
      copyrightItemsLabel: "annotated texts, grammar charts, model compositions, revision questions, or marking schemes",
    };
  }
  if (/history|geography|cre|ire|hre|social|csl|citizenship/i.test(sub)) {
    return {
      pathway: "SOCIAL_SCIENCES",
      keyFeatureLabel: "case studies",
      evidenceLabel: "historical timelines, geographical mapping data, civic case studies, and ethical dilemmas",
      copyrightItemsLabel: "maps, timelines, data tables, source extracts, revision questions, or marking schemes",
    };
  }
  return {
    pathway: "ARTS_SPORTS",
    keyFeatureLabel: "performance drills",
    evidenceLabel: "artistic compositions, tactical choreography plans, physical drills, and portfolio records",
    copyrightItemsLabel: "technique diagrams, score/layout guides, practical rubrics, revision questions, or marking schemes",
  };
}

export interface DocxArchiverParams {
  unit: NotesGenerationUnitResult;
  hierarchy: NotesCurriculumHierarchy;
  siteName: string;
  wpSite?: WPSite;
  designTheme?: string;
  selectedThemeOverride?: string;
  mode?: NotesOriginalityMode;
  outputPackaging?: NotesOutputPackaging;
}

// ---------------------------------------------------------------------------
// 1. HTML Entities & Unicode Formula Normalization
// ---------------------------------------------------------------------------

const UNICODE_SUB_MAP: Record<string, string> = {
  "₀": "0",
  "₁": "1",
  "₂": "2",
  "₃": "3",
  "₄": "4",
  "₅": "5",
  "₆": "6",
  "₇": "7",
  "₈": "8",
  "₉": "9",
  "₊": "+",
  "₋": "−",
  "₌": "=",
  "₍": "(",
  "₎": ")",
  "ₓ": "x",
  "ₙ": "n",
  "ₘ": "m",
  "ₐ": "a",
  "ₑ": "e",
  "ₕ": "h",
  "ᵢ": "i",
  "ⱼ": "j",
  "ₖ": "k",
  "ₗ": "l",
  "ₒ": "o",
  "ₚ": "p",
  "ᵣ": "r",
  "ₛ": "s",
  "ₜ": "t",
  "ᵤ": "u",
  "ᵥ": "v",
};

const UNICODE_SUP_MAP: Record<string, string> = {
  "⁰": "0",
  "¹": "1",
  "²": "2",
  "³": "3",
  "⁴": "4",
  "⁵": "5",
  "⁶": "6",
  "⁷": "7",
  "⁸": "8",
  "⁹": "9",
  "⁺": "+",
  "⁻": "−",
  "⁼": "=",
  "⁽": "(",
  "⁾": ")",
  "ⁿ": "n",
  "ⁱ": "i",
};

/**
 * Spec-complete HTML5 entity decoding (including &sup4;, &sup2;, &sup3;, &rarr;, &amp;, &minus;)
 * plus cleanup of stray PDF OCR / placeholder boxes and broken LaTeX fragments.
 */
const heDecodeFn: (value: string) => string =
  typeof he.decode === "function"
    ? he.decode
    : (he as unknown as { default?: { decode?: (value: string) => string } }).default?.decode ||
      ((v: string) => v);

function stripDuplicateNumberingPrefix(text: string): string {
  return String(text || "")
    .replace(/^\s*\d+(?:\.\d+)*\.?\s+(?=\d+\.\d+)/, "")
    .replace(/^\s*(\d+\.\d+(?:\.\d+)*)\.?\s+\1\.?\s+/, "$1 ")
    .replace(/^\s*(Grade\s+\d+\s+[A-Za-z &]+:\s*)\d+(?:\.\d+)*\.?\s+(?=\d+\.\d+)/i, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function convertSubSupTagsToUnicode(str: string): string {
  return String(str || "")
    .replace(/<sup\b[^>]*>([\s\S]*?)<\/sup>/gi, (_m, inner: string) =>
      toSupUnicode(inner.replace(/<[^>]+>/g, "").trim())
    )
    .replace(/<sub\b[^>]*>([\s\S]*?)<\/sub>/gi, (_m, inner: string) =>
      toSubUnicode(inner.replace(/<[^>]+>/g, "").trim())
    );
}

function decodeHtmlEntities(str: string): string {
  if (!str) return "";
  let decoded = heDecodeFn(String(str).replace(/\uFFFD/g, ""));
  // Fallback pass for any numeric/named entities missed in double-encoded content
  if (/&(?:[a-zA-Z0-9]+|#\d+|#x[0-9a-fA-F]+);/.test(decoded)) {
    decoded = heDecodeFn(decoded);
  }
  // Convert any leftover literal <sup>/<sub> tags in plain-text strings into crisp Unicode
  decoded = convertSubSupTagsToUnicode(decoded);
  return decoded
    .replace(/\u25A1/g, "") // stray □ placeholder glyph
    .replace(/Download this and other FREE[^\n<]*/gi, "")
    .replace(/\$([a-zA-Z0-9/+\-*=^_{}\\]+)\$/g, (_m, expr: string) =>
      expr
        .replace(/\^\{\\prime\}/g, "′")
        .replace(/\^\\prime/g, "′")
        .replace(/\\prime/g, "′")
        .replace(/\\times/g, "×")
        .replace(/\\div/g, "÷")
        .replace(/\\pm/g, "±")
        .replace(/\\cdot/g, "·")
        .replace(/\\rightarrow|\\to/g, "→")
        .replace(/\\leftarrow/g, "←")
        .replace(/\\leq/g, "≤")
        .replace(/\\geq/g, "≥")
        .replace(/\\neq/g, "≠")
        .replace(/\\approx/g, "≈")
        .replace(/\\Delta/g, "Δ")
        .replace(/[{}]/g, "")
    )
    .replace(/\s*\u00A0\s*/g, " ");
}

const SUP_DIGIT_MAP: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "-": "⁻",
  "−": "⁻",
  "+": "⁺",
};

const SUB_DIGIT_MAP: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
};

const toSupUnicode = (s: string) =>
  Array.from(s)
    .map((ch) => SUP_DIGIT_MAP[ch] ?? ch)
    .join("");

const toSubUnicode = (s: string) =>
  Array.from(s)
    .map((ch) => SUB_DIGIT_MAP[ch] ?? ch)
    .join("");

/**
 * Normalizes plain-text scientific notation and common chemical formulas into
 * Unicode subscripts/superscripts (which buildStyledRunsFromText converts into
 * native Word subScript / superScript runs for crisp rendering in Word & LibreOffice).
 */
function normalizeScientificText(text: string): string {
  if (!text) return "";
  let out = text;

  // Fix partially-encoded powers like "102⁴" (from "102&sup4;") -> "10²⁴" and "102³" -> "10²³"
  out = out.replace(/\b10([23])([⁰¹²³⁴⁵⁶⁷⁸⁹])/g, (_m, d1, d2) => `10${toSupUnicode(d1)}${d2}`);

  // Scientific notation powers of 10: "× 1023", "× 1024", "× 10-3", "x 10^-19"
  out = out.replace(/([×x*]\s*10)\^(-?\d{1,3})/g, (_m, prefix, exp) => `${prefix}${toSupUnicode(exp)}`);
  out = out.replace(/([×x*]\s*10)(−?\d{1,2})\b/g, (m, prefix, exp) => {
    const cleanExp = exp.replace("−", "-");
    const num = Number(cleanExp);
    if (cleanExp.startsWith("-") || (Number.isFinite(num) && Math.abs(num) >= 2 && Math.abs(num) <= 30)) {
      return `${prefix}${toSupUnicode(cleanExp)}`;
    }
    return m;
  });
  // Also handle standalone "1023" / "1024" directly before mol^-1 or "atoms/molecules/particles/entities/ions"
  out = out.replace(/\b10(23|24)\b(?=\s*(?:mol|specified|particles|atoms|molecules|ions|entities|units))/gi, (_m, exp) => `10${toSupUnicode(exp)}`);

  // SI units: mol−1, mol-1, dm−3, dm-3, cm3, m3, cm-3, s-1, s−1
  out = out.replace(/\b(mol|dm|cm|kg|g|m|s)(?:[\u2212-])(\d)\b/g, (_m, unit, exp) => `${unit}${toSupUnicode("-" + exp)}`);
  out = out.replace(/\b(cm|dm|m)([23])\b(?=\s*(?:[,.;:)\]/]|of\b|at\b|gas|solution|volume|water|hydrogen|oxygen|nitrogen|hydrochloric|sodium|acid|each|per|$))/gi, (_m, unit, exp) => `${unit}${toSupUnicode(exp)}`);

  // Common chemical formulas, ions, constants & variables
  const knownFormulas: [RegExp, string][] = [
    [/\bH2SO4\b/g, "H₂SO₄"],
    [/\bAl2\(SO4\)3\b/g, "Al₂(SO₄)₃"],
    [/\bCa\(OH\)2\b/g, "Ca(OH)₂"],
    [/\bMg\(OH\)2\b/g, "Mg(OH)₂"],
    [/\bBaSO4\b/g, "BaSO₄"],
    [/\bCaCO3\b/g, "CaCO₃"],
    [/\bNa2CO3\b/g, "Na₂CO₃"],
    [/\bNaHCO3\b/g, "NaHCO₃"],
    [/\bK2SO4\b/g, "K₂SO₄"],
    [/\bKMnO4\b/g, "KMnO₄"],
    [/\bFe2O3\b/g, "Fe₂O₃"],
    [/\bH2O2\b/g, "H₂O₂"],
    [/\bH2O\b/g, "H₂O"],
    [/\bCO3\^?2[−-]/g, "CO₃²⁻"],
    [/\bSO4\^?2[−-]/g, "SO₄²⁻"],
    [/\bNO3\^?[−-]/g, "NO₃⁻"],
    [/\bOH\^?[−-]/g, "OH⁻"],
    [/\bCl\^?[−-]/g, "Cl⁻"],
    [/\bBr\^?[−-]/g, "Br⁻"],
    [/\bNa\+/g, "Na⁺"],
    [/\bK\+/g, "K⁺"],
    [/\bH\+/g, "H⁺"],
    [/\bCO2\b/g, "CO₂"],
    [/\bSO4\b/g, "SO₄"],
    [/\bSO3\b/g, "SO₃"],
    [/\bSO2\b/g, "SO₂"],
    [/\bNO3\b/g, "NO₃"],
    [/\bNO2\b/g, "NO₂"],
    [/\bNH4\+/g, "NH₄⁺"],
    [/\bNH3\b/g, "NH₃"],
    [/\bCH4\b/g, "CH₄"],
    [/\bC6H12O6\b/g, "C₆H₁₂O₆"],
    [/\bC2H5OH\b/g, "C₂H₅OH"],
    [/\bO2\b/g, "O₂"],
    [/\bN2\b/g, "N₂"],
    [/\bH2\b/g, "H₂"],
    [/\bCl2\b/g, "Cl₂"],
    [/\bBr2\b/g, "Br₂"],
    [/\bI2\b/g, "I₂"],
    [/\bMn2\+/g, "Mn²⁺"],
    [/\bFe2\+/g, "Fe²⁺"],
    [/\bFe3\+/g, "Fe³⁺"],
    [/\bCu2\+/g, "Cu²⁺"],
    [/\bCa2\+/g, "Ca²⁺"],
    [/\bMg2\+/g, "Mg²⁺"],
    [/\bN_A\b/g, "Nₐ"],
    [/\bM_r\b/g, "Mᵣ"],
    [/\bA_r\b/g, "Aᵣ"],
  ];
  for (const [re, rep] of knownFormulas) {
    out = out.replace(re, rep);
  }
  // Safe NOx subscript
  out = out.replace(/\bNOx\b/g, "NOₓ");
  // Generic caret notation inside text like x^2 or 10^3
  out = out.replace(/(\b[A-Za-z0-9]+)\^([−-]?\d+)/g, (_m, base, exp) => `${base}${toSupUnicode(exp)}`);
  // Subscript numeric notation for ionic/simple parenthesized subscripts after known prefixes like M(O)2
  out = out.replace(/\b([A-Z][a-z]?)_(\d+)\b/g, (_m, el, num) => `${el}${toSubUnicode(num)}`);

  return out;
}

function stripTagsToPlain(html: string): string {
  // First convert literal and entity-escaped <sup>/<sub> tags to Unicode so dm<sup>3</sup> -> dm³
  const preConverted = convertSubSupTagsToUnicode(
    String(html || "")
      .replace(/&lt;(\/?(?:sup|sub))\b[^&]*&gt;/gi, "<$1>")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<br\s*\/?>/gi, " ")
  );
  return decodeHtmlEntities(preConverted.replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

function isWebOnlyArtifactText(plain: string): boolean {
  const t = plain.trim();
  if (!t) return true;
  if (/^[←<]?\s*Previous Lesson\b/i.test(t)) return true;
  if (/^Next Lesson\b/i.test(t)) return true;
  if (/^Continue to the next sub-?strand\b/i.test(t)) return true;
  if (/^Next,\s*continue your revision\b/i.test(t)) return true;
  if (/^Looking for more resources\??$/i.test(t)) return true;
  if (/^Revision\s*&\s*past papers\s*:/i.test(t)) return true;
  if (/^Career pathways\s*&\s*university/i.test(t)) return true;
  if (/^School management systems/i.test(t)) return true;
  if (/^Compiled for Teacher\.co\.ke\b/i.test(t)) return true;
  if (/^Next\s*:\s*Sub-?strand\b/i.test(t)) return true;
  if (/^\[\[\s*(?:FIGURE|FIG|DIAGRAM|CHART|IMG)[A-Z0-9_.\-: ]*\s*\]\]$/i.test(t)) return true;
  if (/^Download this and other FREE\b/i.test(t)) return true;
  if (/^[\u25A1\s•|]+$/.test(t)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// 2. Theme-aware TextRun & Inline Rich-Text Parser (sub, sup, bold, italic, code, links)
// ---------------------------------------------------------------------------
interface RunStyle {
  font: string;
  size: number; // half-points
  color: string;
  bold?: boolean;
  italics?: boolean;
  underline?: boolean;
  subScript?: boolean;
  superScript?: boolean;
  code?: boolean;
  href?: string;
}

/**
 * Splits Unicode subscript/superscript characters into native Word subScript/superScript
 * TextRuns so Word, Android Word, and LibreOffice render H2O, SO4^2-, 10^23, mol^-1
 * crisply without missing-glyph boxes.
 */
function buildStyledRunsFromText(text: string, style: RunStyle): (TextRun | ExternalHyperlink)[] {
  if (!text) return [];
  const results: (TextRun | ExternalHyperlink)[] = [];

  const pushChunk = (chunk: string, scriptMode?: "sub" | "sup") => {
    if (!chunk) return;
    const isSub = style.subScript || scriptMode === "sub";
    const isSup = style.superScript || scriptMode === "sup";
    const run = new TextRun({
      text: chunk,
      font: style.code ? "Consolas" : style.font,
      size: style.size,
      color: style.color,
      bold: Boolean(style.bold),
      italics: Boolean(style.italics),
      underline: style.underline ? {} : undefined,
      subScript: isSub || undefined,
      superScript: isSup || undefined,
      shading: style.code
        ? { fill: "F1F5F9", type: ShadingType.CLEAR, color: "auto" }
        : undefined,
    });
    results.push(run);
  };

  let buffer = "";
  let currentScript: "normal" | "sub" | "sup" = "normal";

  const flush = () => {
    if (!buffer) return;
    pushChunk(
      buffer,
      currentScript === "sub" ? "sub" : currentScript === "sup" ? "sup" : undefined
    );
    buffer = "";
  };

  for (const ch of text) {
    if (Object.prototype.hasOwnProperty.call(UNICODE_SUB_MAP, ch)) {
      if (currentScript !== "sub") {
        flush();
        currentScript = "sub";
      }
      buffer += UNICODE_SUB_MAP[ch];
    } else if (Object.prototype.hasOwnProperty.call(UNICODE_SUP_MAP, ch)) {
      if (currentScript !== "sup") {
        flush();
        currentScript = "sup";
      }
      buffer += UNICODE_SUP_MAP[ch];
    } else {
      if (currentScript !== "normal") {
        flush();
        currentScript = "normal";
      }
      buffer += ch;
    }
  }
  flush();

  if (style.href && /^https?:\/\//i.test(style.href)) {
    const linkChildren = results.filter((r): r is TextRun => r instanceof TextRun);
    if (linkChildren.length > 0) {
      return [
        new ExternalHyperlink({
          link: style.href,
          children: linkChildren,
        }),
      ];
    }
  }

  return results;
}

function parseInlineHtml(
  html: string,
  baseStyle: RunStyle,
  primaryHex: string
): (TextRun | ExternalHyperlink)[] {
  const runs: (TextRun | ExternalHyperlink)[] = [];
  const stack: RunStyle[] = [{ ...baseStyle }];

  // Tokenize HTML tags vs text nodes (first unescape entity-encoded inline tags like &lt;sup&gt;3&lt;/sup&gt;)
  const normalizedHtml = String(html || "")
    .replace(/&lt;(\/?(?:sup|sub|strong|b|em|i|u|code|br))\b([^&]*)&gt;/gi, "<$1$2>");
  const tokenRegex = /(<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>)/g;
  const parts = normalizedHtml.split(tokenRegex);

  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("<") && part.endsWith(">")) {
      const tagMatch = part.match(/^<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)([\s\S]*?)(\/?)\s*>$/);
      if (!tagMatch) continue;
      const isClose = tagMatch[1] === "/";
      const tag = tagMatch[2].toLowerCase();
      const attrs = tagMatch[3] || "";

      if (tag === "br") {
        runs.push(new TextRun({ break: 1 }));
        continue;
      }

      if (isClose) {
        if (
          ["strong", "b", "em", "i", "u", "sub", "sup", "code", "a", "span"].includes(tag) &&
          stack.length > 1
        ) {
          stack.pop();
        }
        continue;
      }

      if (["strong", "b", "em", "i", "u", "sub", "sup", "code", "a", "span"].includes(tag)) {
        const current = { ...stack[stack.length - 1] };
        if (tag === "strong" || tag === "b") current.bold = true;
        if (tag === "em" || tag === "i") current.italics = true;
        if (tag === "u") current.underline = true;
        if (tag === "sub") {
          current.subScript = true;
          current.superScript = false;
        }
        if (tag === "sup") {
          current.superScript = true;
          current.subScript = false;
        }
        if (tag === "code") current.code = true;
        if (tag === "a") {
          const hrefMatch = attrs.match(/href\s*=\s*["']([^"']+)["']/i);
          current.color = primaryHex;
          current.underline = true;
          if (hrefMatch?.[1]) {
            current.href = decodeHtmlEntities(hrefMatch[1].trim());
          }
        }
        stack.push(current);
      }
      continue;
    }

    const decoded = normalizeScientificText(
      decodeHtmlEntities(part).replace(/\r?\n\s*/g, " ")
    );
    const activeStyle = stack[stack.length - 1];
    runs.push(...buildStyledRunsFromText(decoded, activeStyle));
  }

  return runs;
}

// ---------------------------------------------------------------------------
// 3. Image Fetching & 300 DPI PNG Conversion via Sharp
// ---------------------------------------------------------------------------
interface PreparedPngImage {
  buffer: Buffer;
  width: number; // logical Word px (96 dpi) scaled to fit A4
  height: number;
}

async function preparePngImage(
  rawBuffer: Buffer,
  isSvg: boolean,
  maxLogicalWidth = 560,
  maxLogicalHeight = 400
): Promise<PreparedPngImage | null> {
  try {
    const pngBuffer = isSvg
      ? await renderSvgToPngBuffer(rawBuffer.toString("utf8"), 960)
      : await sharp(rawBuffer)
          .resize({ width: 960, withoutEnlargement: true })
          .flatten({ background: "#FFFFFF" })
          .png({ compressionLevel: 8, palette: true })
          .toBuffer();

    const meta = await sharp(pngBuffer).metadata();
    const natW = meta.width || 800;
    const natH = meta.height || 500;

    // Fit proportionally into A4 content area without stretching
    let targetW = maxLogicalWidth;
    let targetH = Math.round((natH / natW) * targetW);
    if (targetH > maxLogicalHeight) {
      targetH = maxLogicalHeight;
      targetW = Math.round((natW / natH) * targetH);
    }

    return {
      buffer: pngBuffer,
      width: Math.max(120, targetW),
      height: Math.max(80, targetH),
    };
  } catch (err) {
    console.warn("[docxArchiver] Failed converting image to PNG:", err);
    return null;
  }
}

async function loadPngFromSource(src: string): Promise<PreparedPngImage | null> {
  try {
    const trimmed = String(src || "").trim();
    if (!trimmed) return null;

    if (trimmed.startsWith("data:")) {
      const m = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
      if (!m) return null;
      const mime = m[1].toLowerCase();
      const raw = Buffer.from(m[2], "base64");
      return await preparePngImage(raw, mime.includes("svg"));
    }

    if (trimmed.startsWith("/api/notes-media/")) {
      const parts = trimmed.slice("/api/notes-media/".length).split("/").filter(Boolean);
      if (parts.length === 2) {
        const sessionPart = decodeURIComponent(parts[0]);
        const filePart = decodeURIComponent(parts[1]);
        const filePath = resolveSafeMediaPath(sessionPart, filePart);
        if (filePath && fs.existsSync(filePath)) {
          const lower = filePath.toLowerCase();
          // Always prefer re-rendering companion .svg with bundled DejaVu Sans fonts
          // so previously saved PNGs from minimal containers never show tofu boxes in .docx
          if (lower.endsWith(".png")) {
            const companionSvg = filePath.replace(/\.png$/i, ".svg");
            if (fs.existsSync(companionSvg)) {
              const svgText = fs.readFileSync(companionSvg, "utf8");
              if (/<svg\b/i.test(svgText)) {
                const rerendered = await preparePngImage(Buffer.from(svgText, "utf8"), true);
                if (rerendered) return rerendered;
              }
            }
          }
          if (lower.endsWith(".svg")) {
            const svgText = fs.readFileSync(filePath, "utf8");
            if (/<svg\b/i.test(svgText)) {
              const rerendered = await preparePngImage(Buffer.from(svgText, "utf8"), true);
              if (rerendered) return rerendered;
            }
            const companionPng = filePath.replace(/\.svg$/i, ".png");
            if (fs.existsSync(companionPng)) {
              return await preparePngImage(fs.readFileSync(companionPng), false);
            }
          }
          return await preparePngImage(fs.readFileSync(filePath), lower.endsWith(".svg"));
        }
      }
      return null;
    }

    if (/^https?:\/\//i.test(trimmed)) {
      const res = await fetch(trimmed, { timeout: 15000 } as any);
      if (!res.ok) return null;
      const contentType = String(res.headers.get("content-type") || "").toLowerCase();
      const raw = Buffer.from(await res.arrayBuffer());
      const isSvg = contentType.includes("svg") || /\.svg(\?|$)/i.test(trimmed);
      return await preparePngImage(raw, isSvg);
    }

    return null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 4. Block-Level HTML Tokenizer & Word Element Builders
// ---------------------------------------------------------------------------
type HtmlBlock =
  | { type: "heading"; level: 2 | 3 | 4; innerHtml: string }
  | { type: "paragraph"; innerHtml: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; rows: { cells: { html: string; isHeader: boolean; colspan: number }[] }[] }
  | { type: "blockquote"; innerHtml: string }
  | {
      type: "figure";
      imgSrc?: string;
      inlineSvg?: string;
      caption?: string;
      alt?: string;
      mediaId?: string;
      title?: string;
      steps?: string[];
      keyPoint?: string;
    }
  | { type: "callout"; innerHtml: string; className: string };

function findMatchingCloseTag(html: string, tagName: string, openEndIdx: number): number {
  const re = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, "gi");
  re.lastIndex = openEndIdx;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    if (match[0].endsWith("/>")) continue;
    if (match[1] === "/") {
      depth--;
      if (depth === 0) return match.index;
    } else {
      depth++;
    }
  }
  return -1;
}

function parseTableHtml(tableInnerHtml: string): {
  cells: { html: string; isHeader: boolean; colspan: number }[];
}[] {
  const rows: { cells: { html: string; isHeader: boolean; colspan: number }[] }[] = [];
  const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rMatch: RegExpExecArray | null;
  while ((rMatch = rowRegex.exec(tableInnerHtml)) !== null) {
    const rowHtml = rMatch[1];
    const cells: { html: string; isHeader: boolean; colspan: number }[] = [];
    const cellRegex = /<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = cellRegex.exec(rowHtml)) !== null) {
      const isHeader = cMatch[1].toLowerCase() === "th";
      const attrs = cMatch[2] || "";
      const colspanMatch = attrs.match(/colspan\s*=\s*["']?(\d+)/i);
      const colspan = colspanMatch ? Math.max(1, parseInt(colspanMatch[1], 10)) : 1;
      cells.push({
        html: cMatch[3].trim(),
        isHeader,
        colspan,
      });
    }
    if (cells.length > 0) {
      rows.push({ cells });
    }
  }
  return rows;
}

function parseListItems(listInnerHtml: string): string[] {
  const items: string[] = [];
  const liRegex = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  let m: RegExpExecArray | null;
  while ((m = liRegex.exec(listInnerHtml)) !== null) {
    const inner = m[1].trim();
    if (inner) items.push(inner);
  }
  return items;
}

function parseBlocks(htmlInput: string): HtmlBlock[] {
  // Remove scripts, styles, comments, and web-only navigation/author footers
  let html = String(htmlInput || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, "")
    .replace(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi, "")
    .replace(/\[\[\s*(?:FIG\s*:|FIGURE|DIAGRAM|CHART|IMG)[^\]]*\]\]/gi, "")
    .trim();

  const blocks: HtmlBlock[] = [];
  let cursor = 0;

  const openTagRegex = /<(h2|h3|h4|p|ul|ol|table|blockquote|figure|div|section|details)\b([^>]*)>/gi;

  while (cursor < html.length) {
    openTagRegex.lastIndex = cursor;
    const match = openTagRegex.exec(html);
    if (!match) {
      const tail = html.slice(cursor).trim();
      if (tail && stripTagsToPlain(tail)) {
        blocks.push({ type: "paragraph", innerHtml: tail });
      }
      break;
    }

    // Any stray text before this tag
    if (match.index > cursor) {
      const between = html.slice(cursor, match.index).trim();
      if (between && stripTagsToPlain(between)) {
        blocks.push({ type: "paragraph", innerHtml: between });
      }
    }

    const tag = match[1].toLowerCase();
    const attrs = match[2] || "";
    const openEnd = match.index + match[0].length;
    const closeStart = findMatchingCloseTag(html, tag, openEnd);

    if (closeStart === -1) {
      cursor = openEnd;
      continue;
    }

    const innerHtml = html.slice(openEnd, closeStart).trim();
    const fullCloseTag = `</${tag}>`;
    const closeEnd = html.toLowerCase().indexOf(fullCloseTag, closeStart);
    cursor = closeEnd === -1 ? closeStart + fullCloseTag.length : closeEnd + fullCloseTag.length;

    if (tag === "h2" || tag === "h3" || tag === "h4") {
      const plainH = stripTagsToPlain(innerHtml);
      if (plainH && !isWebOnlyArtifactText(plainH)) {
        blocks.push({
          type: "heading",
          level: tag === "h2" ? 2 : tag === "h3" ? 3 : 4,
          innerHtml,
        });
      }
    } else if (tag === "p") {
      // Skip web-only navigation, resource footers, and stray PDF OCR artifacts
      const plain = stripTagsToPlain(innerHtml);
      if (isWebOnlyArtifactText(plain)) {
        continue;
      }
      blocks.push({ type: "paragraph", innerHtml });
    } else if (tag === "ul" || tag === "ol") {
      const items = parseListItems(innerHtml).filter((item) => !isWebOnlyArtifactText(stripTagsToPlain(item)));
      if (items.length > 0) {
        blocks.push({ type: "list", ordered: tag === "ol", items });
      }
    } else if (tag === "table") {
      const rows = parseTableHtml(innerHtml);
      if (rows.length > 0) {
        blocks.push({ type: "table", rows });
      }
    } else if (tag === "blockquote") {
      const plainB = stripTagsToPlain(innerHtml);
      if (plainB && !isWebOnlyArtifactText(plainB)) {
        blocks.push({ type: "blockquote", innerHtml });
      }
    } else if (tag === "figure") {
      const imgMatch = innerHtml.match(/<img\b([^>]*)>/i);
      const svgMatch = innerHtml.match(/<svg\b[\s\S]*?<\/svg>/i);
      const capMatch = innerHtml.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i);
      const strongMatch = capMatch?.[1]?.match(/<strong\b[^>]*>([\s\S]*?)<\/strong>/i);
      const stepsMatch = innerHtml.match(/<ol\b[^>]*diagram-steps[^>]*>([\s\S]*?)<\/ol>/i);
      const kpMatch = innerHtml.match(/<div\b[^>]*diagram-key-point[^>]*>([\s\S]*?)<\/div>/i);
      const mediaIdMatch = attrs.match(/data-media-id\s*=\s*["']([^"']+)["']/i);
      let imgSrc: string | undefined;
      let alt: string | undefined;
      if (imgMatch?.[1]) {
        const srcM = imgMatch[1].match(/src\s*=\s*["']([^"']+)["']/i);
        const altM = imgMatch[1].match(/alt\s*=\s*["']([^"']+)["']/i);
        if (srcM?.[1]) imgSrc = decodeHtmlEntities(srcM[1]);
        if (altM?.[1]) alt = decodeHtmlEntities(altM[1]);
      }
      const steps = stepsMatch?.[1]
        ? parseListItems(stepsMatch[1]).map((s) => stripTagsToPlain(s)).filter(Boolean)
        : undefined;
      const keyPoint = kpMatch?.[1]
        ? stripTagsToPlain(kpMatch[1]).replace(/^Key\s*point\s*:\s*/i, "").trim()
        : undefined;
      blocks.push({
        type: "figure",
        imgSrc,
        inlineSvg: svgMatch?.[0],
        caption: capMatch?.[1] ? stripTagsToPlain(capMatch[1]) : undefined,
        title: strongMatch?.[1] ? stripTagsToPlain(strongMatch[1]) : undefined,
        alt,
        mediaId: mediaIdMatch?.[1],
        steps,
        keyPoint,
      });
    } else if (tag === "details") {
      const classMatch = attrs.match(/class\s*=\s*["']([^"']+)["']/i);
      const className = (classMatch?.[1] || "teacher-lesson-addon").toLowerCase();
      const summaryMatch = innerHtml.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i);
      const summaryTitle = summaryMatch?.[1] ? stripTagsToPlain(summaryMatch[1]) : "";
      const bodyOnly = summaryMatch ? innerHtml.replace(summaryMatch[0], "").trim() : innerHtml;
      const normalizedBody = summaryTitle
        ? `<p><strong>${he.encode(summaryTitle)}</strong></p>\n${bodyOnly}`
        : bodyOnly;
      const plainD = stripTagsToPlain(normalizedBody);
      if (plainD && !isWebOnlyArtifactText(plainD)) {
        blocks.push({ type: "callout", innerHtml: normalizedBody, className });
      }
    } else if (tag === "div" || tag === "section") {
      const classMatch = attrs.match(/class\s*=\s*["']([^"']+)["']/i);
      const className = (classMatch?.[1] || "").toLowerCase();
      // Skip eduauto download grids, navigation, or author footer boxes that are web-only
      if (
        className.includes("eduauto-author") ||
        className.includes("lesson-navigation") ||
        className.includes("eduauto-resources") ||
        className.includes("more-resources")
      ) {
        continue;
      }
      if (
        className.includes("teacher-lesson-addon") ||
        className.includes("diagram-fallback-box")
      ) {
        const plainSpecial = stripTagsToPlain(innerHtml);
        if (plainSpecial && !isWebOnlyArtifactText(plainSpecial)) {
          blocks.push({ type: "callout", innerHtml, className });
        }
        continue;
      }
      // If div contains block-level elements (tables, headings, lists, figures), recurse into it!
      if (/<(h2|h3|h4|table|ul|ol|figure|blockquote|details)\b/i.test(innerHtml)) {
        blocks.push(...parseBlocks(innerHtml));
      } else if (
        className.includes("callout") ||
        className.includes("example") ||
        className.includes("activity") ||
        className.includes("summary") ||
        className.includes("tip") ||
        className.includes("safety")
      ) {
        const plainC = stripTagsToPlain(innerHtml);
        if (plainC && !isWebOnlyArtifactText(plainC)) {
          blocks.push({ type: "callout", innerHtml, className });
        }
      } else if (stripTagsToPlain(innerHtml)) {
        blocks.push(...parseBlocks(innerHtml));
      }
    }
  }

  return blocks;
}

function detectCalloutKind(
  plainText: string,
  explicitClass = ""
): "example" | "safety" | "activity" | "summary" | "teacher" | "diagram_placeholder" | null {
  const cls = explicitClass.toLowerCase();
  if (cls.includes("teacher-lesson-addon")) return "teacher";
  if (cls.includes("diagram-fallback-box")) return "diagram_placeholder";
  if (cls.includes("safety") || cls.includes("warning")) return "safety";
  if (cls.includes("example")) return "example";
  if (cls.includes("activity") || cls.includes("exercise")) return "activity";
  if (cls.includes("summary") || cls.includes("key-point") || cls.includes("callout")) return "summary";

  const trimmed = plainText.trim();
  if (/^teacher\s+lesson\s+add-?on\b/i.test(trimmed)) return "teacher";
  if (/^\[diagram\s+placeholder\]/i.test(trimmed)) return "diagram_placeholder";
  if (/^(safety\s*(note|precaution|warning)?|caution|warning)\s*[:—-]/i.test(trimmed)) return "safety";
  if (/^(worked\s+example|example\s*\d*|example\s+practical\s+plan)\s*[:—-]/i.test(trimmed)) return "example";
  if (/^(activity|practical\s+activity|group\s+activity|exercise|try\s+this|self-?check)\s*[:—-]/i.test(trimmed))
    return "activity";
  if (/^(key\s+(point|takeaway|concept|summary)|remember|revision\s+summary)\s*[:—-]/i.test(trimmed))
    return "summary";
  return null;
}

function buildCalloutBox(params: {
  label?: string;
  innerHtml: string;
  fillHex: string;
  borderLeftHex: string;
  borderOuterHex: string;
  labelColorHex: string;
  font: string;
  sizeHalfPt: number;
  lineTwips: number;
  contentWidthTwips: number;
  primaryHex: string;
  padding?: { top: number; bottom: number; left: number; right: number };
}): Table {
  const cellParagraphs: Paragraph[] = [];
  if (params.label) {
    cellParagraphs.push(
      new Paragraph({
        spacing: { after: 60 },
        children: [
          new TextRun({
            text: params.label.toUpperCase(),
            font: params.font,
            bold: true,
            size: Math.max(16, params.sizeHalfPt - 4),
            color: params.labelColorHex,
          }),
        ],
      })
    );
  }

  // Support multi-paragraph & list items cleanly inside callout boxes
  const normalizedCalloutInner = params.innerHtml
    .replace(/<\/?(?:ul|ol)\b[^>]*>/gi, "")
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, "<p>• $1</p>");
  const subParts = normalizedCalloutInner
    .split(/<\/p>\s*<p[^>]*>/i)
    .map((s) => s.replace(/^<p[^>]*>|<\/p>$/gi, "").trim())
    .filter(Boolean);

  for (let i = 0; i < subParts.length; i++) {
    cellParagraphs.push(
      new Paragraph({
        spacing: { after: i === subParts.length - 1 ? 0 : 80, line: params.lineTwips },
        children: parseInlineHtml(
          subParts[i],
          {
            font: params.font,
            size: params.sizeHalfPt,
            color: "1E293B",
          },
          params.primaryHex
        ),
      })
    );
  }

  return new Table({
    width: { size: params.contentWidthTwips, type: WidthType.DXA },
    columnWidths: [params.contentWidthTwips],
    rows: [
      new TableRow({
        cantSplit: true,
        children: [
          new TableCell({
            width: { size: params.contentWidthTwips, type: WidthType.DXA },
            shading: { fill: params.fillHex, type: ShadingType.CLEAR, color: "auto" },
            margins: params.padding || { top: 120, bottom: 120, left: 200, right: 180 },
            borders: {
              top: { style: BorderStyle.SINGLE, size: 4, color: params.borderOuterHex },
              bottom: { style: BorderStyle.SINGLE, size: 4, color: params.borderOuterHex },
              left: { style: BorderStyle.SINGLE, size: 24, color: params.borderLeftHex },
              right: { style: BorderStyle.SINGLE, size: 4, color: params.borderOuterHex },
            },
            children: cellParagraphs,
          }),
        ],
      }),
    ],
  });
}

function buildStyledWordTable(
  rowsData: { cells: { html: string; isHeader: boolean; colspan: number }[] }[],
  _theme: DesignThemeConfig,
  contentWidthTwips: number,
  font: string,
  bodyHalfPt: number,
  primaryHex: string,
  tintHex: string,
  lineSpacing = 1.2
): Table {
  const maxCols = rowsData.reduce(
    (max, r) => Math.max(max, r.cells.reduce((sum, c) => sum + c.colspan, 0)),
    1
  );
  const colWidth = Math.floor(contentWidthTwips / maxCols);
  const columnWidths = Array.from({ length: maxCols }, () => colWidth);

  const firstRowPlain = (rowsData[0]?.cells || []).map((c) => stripTagsToPlain(c.html)).join(" ");
  const isAccountingTable = /\b(?:dr|cr|debit|credit|particulars|folio|trial\s*balance|cash\s*book|balance\s*sheet|ledger|ksh)\b/i.test(
    firstRowPlain
  );
  const headerTexts = (rowsData[0]?.cells || []).map((c) => stripTagsToPlain(c.html).toLowerCase());
  const midSplitIdx = maxCols >= 4 && isAccountingTable ? Math.floor(maxCols / 2) : -1;

  const tableRows: TableRow[] = rowsData.map((row, rowIdx) => {
    const isHeaderRow =
      rowIdx === 0 || row.cells.every((c) => c.isHeader);
    const fill = isHeaderRow
      ? primaryHex
      : rowIdx % 2 === 0
      ? tintHex
      : "FFFFFF";

    let colCursor = 0;
    const wordCells = row.cells.map((cell) => {
      const startCol = colCursor;
      colCursor += cell.colspan;
      const cellWidth = colWidth * cell.colspan;
      const textColor = isHeaderRow ? "FFFFFF" : "1E293B";
      const cellSize = Math.max(17, bodyHalfPt - 2);
      const cellPlain = stripTagsToPlain(cell.html);
      const colHdr = headerTexts[startCol] || "";
      const isRightNumericCell =
        !isHeaderRow &&
        (isAccountingTable || /\b(?:ksh|amount|dr|cr|debit|credit|balance|bank|cash|discount|total)\b/i.test(colHdr)) &&
        /^[\s(]*(?:KSh\.?\s*)?-?[\d,]+(?:\.\d{1,2})?[\s)]*$/i.test(cellPlain);

      const isTAccountDividerRight = midSplitIdx > 0 && startCol + cell.colspan === midSplitIdx;
      const isTAccountDividerLeft = midSplitIdx > 0 && startCol === midSplitIdx;

      const runs = parseInlineHtml(
        cell.html,
        {
          font,
          size: cellSize,
          color: textColor,
          bold: isHeaderRow || cell.isHeader,
        },
        isHeaderRow ? "FFFFFF" : primaryHex
      );

      return new TableCell({
        width: { size: cellWidth, type: WidthType.DXA },
        columnSpan: cell.colspan > 1 ? cell.colspan : undefined,
        verticalAlign: VerticalAlign.TOP,
        shading: { fill, type: ShadingType.CLEAR, color: "auto" },
        margins: { top: 90, bottom: 90, left: 120, right: 120 },
        borders: {
          top: { style: BorderStyle.SINGLE, size: 4, color: isHeaderRow ? primaryHex : "CBD5E1" },
          bottom: { style: BorderStyle.SINGLE, size: isHeaderRow ? 8 : 4, color: isHeaderRow ? primaryHex : "CBD5E1" },
          left: {
            style: BorderStyle.SINGLE,
            size: isTAccountDividerLeft ? 12 : 4,
            color: isHeaderRow ? primaryHex : isTAccountDividerLeft ? primaryHex : "CBD5E1",
          },
          right: {
            style: BorderStyle.SINGLE,
            size: isTAccountDividerRight ? 12 : 4,
            color: isHeaderRow ? primaryHex : isTAccountDividerRight ? primaryHex : "CBD5E1",
          },
        },
        children: [
          new Paragraph({
            alignment: isRightNumericCell ? AlignmentType.RIGHT : AlignmentType.LEFT,
            spacing: { after: 0, line: Math.round(lineSpacing * 220) },
            children: runs.length > 0 ? runs : [new TextRun({ text: " ", font, size: cellSize })],
          }),
        ],
      });
    });

    return new TableRow({
      tableHeader: isHeaderRow && rowIdx === 0,
      cantSplit: true,
      children: wordCells,
    });
  });

  return new Table({
    width: { size: contentWidthTwips, type: WidthType.DXA },
    columnWidths,
    rows: tableRows,
  });
}

// ---------------------------------------------------------------------------
// 5. Main A4 Themed Word Document Builder
// ---------------------------------------------------------------------------
function stripStrayMonthNames(text: string): string {
  return String(text || "")
    .replace(/\b(?:January|February|March|April|June|July|August|September|October|November|December)\b/gi, "")
    .replace(/(?:[\s\-–—_/,]+)\bMay\b(?=\s*(?:\d{4}|[-–—_/,|:]|$))/g, "")
    .replace(/\s*\(\s*\)\s*/g, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([|:,\-–—])/g, "$1")
    .replace(/([\-–—_/,])\s*$/g, "")
    .trim();
}

export async function generateNotesDocxBuffer(params: DocxArchiverParams): Promise<Buffer> {
  const { unit, hierarchy, siteName } = params;
  const grade = stripStrayMonthNames(hierarchy.grade || "Senior School") || "Senior School";
  const subject = stripStrayMonthNames(hierarchy.subject || "Curriculum Notes") || "Curriculum Notes";
  let strandTitle = stripStrayMonthNames(
    stripDuplicateNumberingPrefix(
      normalizeScientificText(
        decodeHtmlEntities(unit.canonicalStrandTitle || unit.strandTitle || "Core Curriculum")
      )
    )
  );
  let title = stripStrayMonthNames(
    dedupeLeadGradeSubjectTitle(
      grade,
      subject,
      stripDuplicateNumberingPrefix(
        normalizeScientificText(decodeHtmlEntities(unit.title || "Study Notes"))
      )
    )
  );

  // Resolve theme respecting explicit override (default "auto" -> grade + subject auto-match)
  // Never overwrite document's grade/subject metadata from stale UI state.
  const requestedThemeOverride = params.selectedThemeOverride ?? params.designTheme ?? "auto";
  const {
    selectedThemeOverride,
    resolvedThemeId,
    theme,
    secondaryHex,
    fontPt,
    lineSpacing,
    levelTier,
  } = resolveExportTheme(requestedThemeOverride, grade, subject);

  console.log("EduAuto DOCX Export:", {
    selectedThemeOverride,
    resolvedThemeId,
    secondaryHex,
    grade,
    subject,
    fontPt,
    lineSpacing,
  });

  const primaryHex = stripHash(theme.colors.primary, "0F4C5C");
  const accentHex = stripHash(theme.colors.accent, "F59E0B");
  const tintHex = stripHash(theme.colors.tint, "F0F9FA");
  const isSavanna = resolvedThemeId === "savanna_spark";
  const activityPadding =
    levelTier === "early_primary"
      ? { top: 180, bottom: 180, left: 240, right: 220 }
      : { top: 120, bottom: 120, left: 200, right: 180 };
  const markingPadding =
    levelTier === "senior_college"
      ? { top: 80, bottom: 80, left: 160, right: 160 }
      : { top: 110, bottom: 110, left: 180, right: 180 };

  const font = theme.fonts.body || "Calibri";
  const bodyHalfPt = Math.round(fontPt * 2);
  const lineTwips = Math.round(lineSpacing * 240);

  // True A4 page dimensions (210mm x 297mm) & clean 1-inch (25.4mm) margins
  const pageWidthTwips = convertMillimetersToTwip(210);
  const pageHeightTwips = convertMillimetersToTwip(297);
  const marginTopTwips = convertMillimetersToTwip(25.4);
  const marginBottomTwips = convertMillimetersToTwip(25.4);
  const marginLeftTwips = convertMillimetersToTwip(25.4);
  const marginRightTwips = convertMillimetersToTwip(25.4);
  const contentWidthTwips = pageWidthTwips - marginLeftTwips - marginRightTwips;

  // Run Phase 4 QA hygiene gate (spacing, LaTeX/escape repair, uniform KSh, figure verification, single footer)
  const qaPass = runAutomatedQaGate(verifyAndRepairFigurePlacementHtml(unit.contentHtml || "").html);
  const rawBlocks = parseBlocks(qaPass.cleanedHtml);
  const blocks: HtmlBlock[] = [];
  let skipResourcesTail = false;
  for (const b of rawBlocks) {
    if (b.type === "heading") {
      const hPlain = stripTagsToPlain(b.innerHtml);
      if (/^Looking for more resources\??$/i.test(hPlain)) {
        skipResourcesTail = true;
        continue;
      }
      skipResourcesTail = false;
    }
    if (skipResourcesTail) continue;
    blocks.push(b);
  }

  // Dynamic safety check: align strandTitle / intro numbering with the dominant child strand code in blocks
  const majorCounts = new Map<string, number>();
  for (const b of blocks) {
    if (b.type !== "heading") continue;
    const hPlain = stripTagsToPlain(b.innerHtml);
    const childCodeM = hPlain.match(/^\s*(\d+)\.([1-9]\d*)(?:\.\d+)?\b/);
    if (childCodeM) {
      const m = childCodeM[1];
      majorCounts.set(m, (majorCounts.get(m) || 0) + 1);
    }
  }
  let dominantMajor = "";
  let dominantCount = 0;
  for (const [m, count] of majorCounts.entries()) {
    if (count > dominantCount) {
      dominantCount = count;
      dominantMajor = m;
    }
  }
  if (dominantMajor && dominantMajor !== "0") {
    if (/^\s*1\.0\b/.test(strandTitle) && dominantMajor !== "1") {
      strandTitle = strandTitle.replace(/^\s*1\.0\b/, `${dominantMajor}.0`);
    } else if (/^\s*10\.0\b/.test(strandTitle) && dominantMajor === "1") {
      strandTitle = strandTitle.replace(/^\s*10\.0\b/, "1.0");
    } else if (/^\s*20\.0\b/.test(strandTitle) && dominantMajor === "2") {
      strandTitle = strandTitle.replace(/^\s*20\.0\b/, "2.0");
    }
    if (dominantMajor !== "1") {
      strandTitle = strandTitle.replace(/^\s*1\.0\b/, `${dominantMajor}.0`);
      title = title.replace(/\b(Strand\s+)1\.0\b/gi, `$1${dominantMajor}.0`);
      for (const b of blocks) {
        if (b.type === "heading") {
          b.innerHtml = b.innerHtml.replace(
            /^(\s*(?:<[^>]+>\s*)*)1\.0\.0(\s+)/,
            `$1${dominantMajor}.0.0$2`
          );
        }
      }
    }
  }
  // Defensively strip any leaked internal THEME: label from title or strandTitle
  title = title.replace(/\bTHEME\s*:\s*[^|\n]*/gi, "").replace(/\s{2,}/g, " ").trim();
  strandTitle = strandTitle.replace(/\bTHEME\s*:\s*[^|\n]*/gi, "").replace(/\s{2,}/g, " ").trim();

  // Pre-track inline figures and anchor unplaced diagrams inside matching sub-sections
  // Track already-inline media so we anchor leftover diagrams inside matching sub-sections
  const inlineMediaKeys = new Set<string>();
  for (const b of blocks) {
    if (b.type === "figure") {
      if (b.mediaId) inlineMediaKeys.add(b.mediaId);
      if (b.imgSrc) inlineMediaKeys.add(b.imgSrc);
    }
  }

  const unplacedMedia = (unit.mediaPlacements || []).filter((mp) => {
    const url = mp.pngUrl || mp.wpMediaUrl || mp.url || mp.svgUrl;
    if (!url) return false;
    if (mp.mediaId && inlineMediaKeys.has(mp.mediaId)) return false;
    if (mp.url && inlineMediaKeys.has(mp.url)) return false;
    if (mp.pngUrl && inlineMediaKeys.has(mp.pngUrl)) return false;
    if (mp.wpMediaUrl && inlineMediaKeys.has(mp.wpMediaUrl)) return false;
    return true;
  });

  // Anchor unplaced diagrams directly inside their matching sub-section heading
  const STOPWORDS = new Set([
    "the", "and", "for", "with", "that", "from", "this", "into", "diagram",
    "figure", "illustration", "showing", "overview", "grade", "notes", "lesson",
    "prior", "knowledge", "introduction", "curriculum", "visual", "summary",
  ]);
  const tokenize = (s: string) =>
    stripTagsToPlain(s)
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, " ")
      .split(" ")
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  const isIntroHeading = (plain: string) =>
    /^\s*\d+\.0\.0\b/i.test(plain) || /\bintroduction\s*&?\s*prior\s*knowledge\b/i.test(plain);

  for (const mp of unplacedMedia) {
    const primaryMeta = `${mp.targetSection || ""} ${mp.anchorId || ""} ${mp.title || ""}`;
    const fullMeta = `${primaryMeta} ${mp.caption || ""} ${mp.altText || ""} ${mp.seoFileName || ""} ${(mp.steps || []).join(" ")}`;
    const codeCandidates = Array.from(fullMeta.matchAll(/\b(\d+\.\d+(?:\.\d+)?)\b/g))
      .map((m) => m[1])
      .filter((c) => !/^\d+\.0\.0$/.test(c));
    const targetCode =
      (mp.targetSection && mp.targetSection.match(/\b(\d+\.\d+(?:\.\d+)?)\b/)?.[1]) ||
      codeCandidates[0] ||
      "";
    const metaTokens = new Set(tokenize(fullMeta));
    const targetTitleClean = stripTagsToPlain(mp.targetSection || mp.title || "").toLowerCase();

    let bestHeadingIdx = -1;
    let bestScore = 0;

    for (let i = 0; i < blocks.length; i++) {
      const blk = blocks[i];
      if (blk.type !== "heading") continue;
      const hPlain = stripTagsToPlain(blk.innerHtml);
      const hLower = hPlain.toLowerCase();
      if (/^(?:frequently asked|faqs?\b|glossary|revision\s+checklist)/i.test(hLower)) continue;

      let score = 0;
      if (targetCode && new RegExp(`\\b${targetCode.replace(/\./g, "\\.")}\\b`).test(hPlain)) {
        score += 80;
      }
      if (targetTitleClean && hLower.length >= 6 && (targetTitleClean.includes(hLower) || hLower.includes(targetTitleClean))) {
        score += 35;
      }
      const hTokens = tokenize(hPlain);
      for (const tok of hTokens) {
        if (metaTokens.has(tok)) score += 5;
      }
      // Also peek next paragraph for topical relevance
      const nextBlk = blocks[i + 1];
      if (nextBlk && nextBlk.type === "paragraph") {
        const pTokens = tokenize(nextBlk.innerHtml);
        for (const tok of pTokens) {
          if (metaTokens.has(tok)) score += 1;
        }
      }
      // Strongly penalize dumping specific diagrams into 1.0.0 Introduction & Prior Knowledge
      if (isIntroHeading(hPlain) && !/\b\d+\.0\.0\b|introduction/i.test(primaryMeta)) {
        score = Math.max(0, score - 60);
      }
      if (score > bestScore) {
        bestScore = score;
        bestHeadingIdx = i;
      }
    }

    const figureBlock: HtmlBlock = {
      type: "figure",
      imgSrc: mp.pngUrl || mp.wpMediaUrl || mp.url || mp.svgUrl,
      caption: mp.caption || mp.altText || "Curriculum Diagram",
      alt: mp.altText,
      mediaId: mp.mediaId,
      title: mp.title,
      steps: mp.steps && mp.steps.length > 0 ? mp.steps : undefined,
      keyPoint: mp.keyPoint,
    };

    if (bestHeadingIdx !== -1 && bestScore > 0) {
      // Insert right after the matching heading's first paragraph (or right after heading)
      let insertAt = bestHeadingIdx + 1;
      if (blocks[insertAt]?.type === "paragraph") insertAt++;
      blocks.splice(insertAt, 0, figureBlock);
    } else {
      // Anchor after the first substantive non-intro content heading rather than dumping at 1.0.0 or the end
      const firstContentHeadingIdx = blocks.findIndex((b) => {
        if (b.type !== "heading") return false;
        const hp = stripTagsToPlain(b.innerHtml);
        return (
          !isIntroHeading(hp) &&
          !/assessment|self-?check|faq|frequently asked|glossary|revision\s+checklist/i.test(hp)
        );
      });
      if (firstContentHeadingIdx !== -1) {
        let insertAt = firstContentHeadingIdx + 1;
        if (blocks[insertAt]?.type === "paragraph") insertAt++;
        blocks.splice(insertAt, 0, figureBlock);
      } else {
        blocks.push(figureBlock);
      }
    }
  }

  const h2Headings = blocks
    .filter((b): b is { type: "heading"; level: 2 | 3 | 4; innerHtml: string } => b.type === "heading" && b.level === 2)
    .map((b) => stripTagsToPlain(b.innerHtml).replace(/^(?:Rev\s+)+/i, "").trim())
    .filter(Boolean);

  // Collect normalized body question stems so FAQs never duplicate Assessment Questions verbatim
  const bodyQuestionStems = new Set<string>();
  for (const b of blocks) {
    const plain = b.type === "paragraph" ? stripTagsToPlain(b.innerHtml) : b.type === "list" ? b.items.map(stripTagsToPlain).join(" ") : "";
    if (!plain) continue;
    const matches = plain.match(/(?:Q\d+|Question\s*\d+)\s*[:.]\s*([^?]+\?)/gi) || [];
    for (const qm of matches) {
      bodyQuestionStems.add(qm.replace(/^(?:Q\d+|Question\s*\d+)\s*[:.]\s*/i, "").toLowerCase().replace(/[^a-z0-9]/g, ""));
    }
    if (b.type === "heading" && /\?$/.test(stripTagsToPlain(b.innerHtml))) {
      bodyQuestionStems.add(stripTagsToPlain(b.innerHtml).toLowerCase().replace(/[^a-z0-9]/g, ""));
    }
  }

  const bodyChildren: (Paragraph | Table)[] = [];

  // Track rendered figures, tables, strand page breaks, and Marking Scheme page breaks
  const placedKeys = new Set<string>();
  const recordedFigures: { label: string; title: string }[] = [];
  const recordedTables: { label: string; title: string }[] = [];
  let activeStrandNum =
    dominantMajor && dominantMajor !== "0"
      ? dominantMajor
      : strandTitle.match(/^(\d+)\.0\b/)?.[1] || "1";
  let seenFirstStrandHeading = false;
  let strandFigureCounter = 0;
  let strandTableCounter = 0;
  let lastSubStrandContext = "";
  let lastRenderedParagraphPlain = "";
  let inRevisionQuestionsBlock = false;
  let insertedAnswerBreakForCurrentRevision = false;

  // Preload & scale all figure images concurrently (6 workers) so multi-diagram DOCX builds finish in ~1–2s
  const figureBlocks = blocks.filter((b): b is Extract<(typeof blocks)[number], { type: "figure" }> => b.type === "figure");
  const preloadedFigures = new Map<string, PreparedPngImage>();
  await runWithConcurrency(
    figureBlocks,
    async (figBlk) => {
      const cacheKey = figBlk.inlineSvg ? `svg:${figBlk.inlineSvg.slice(0, 120)}:${figBlk.inlineSvg.length}` : figBlk.imgSrc || "";
      if (!cacheKey || preloadedFigures.has(cacheKey)) return;
      const loaded = figBlk.inlineSvg
        ? await preparePngImage(Buffer.from(figBlk.inlineSvg, "utf8"), true)
        : figBlk.imgSrc
        ? await loadPngFromSource(figBlk.imgSrc)
        : null;
      if (loaded) {
        preloadedFigures.set(cacheKey, loaded);
      }
    },
    6
  );

  // Render Parsed HTML Blocks in True Order
  for (let blockIdx = 0; blockIdx < blocks.length; blockIdx++) {
    const block = blocks[blockIdx];
    if (block.type === "heading") {
      // Clean duplicate numbering prefixes such as "1. 1.1 THE MOLE" -> "1.1 THE MOLE" and stray "Rev " prefixes
      const cleanedHeadingHtml = block.innerHtml
        .replace(/&lt;(\/?(?:sup|sub))\b[^&]*&gt;/gi, "<$1>")
        .replace(/^(\s*(?:<[^>]+>\s*)*)Rev\s+/i, "$1")
        .replace(/^(\s*<[^>]+>)*\s*\d+(?:\.\d+)*\.?\s+(?=\d+\.\d+)/, "$1")
        .replace(/^(\s*)(\d+\.\d+(?:\.\d+)*)\.?\s+\2\.?\s+/, "$1$2 ")
        .replace(/\bTHEME\s*:\s*[^<\n]*/gi, "")
        .trim();

      const plainH = stripTagsToPlain(cleanedHeadingHtml);

      // Update active strand tracking & per-strand counters
      const strandHeaderMatch =
        plainH.match(/^\s*(?:STRAND\s+)?(\d+)\.0(?:\s+|:|$)/i) ||
        plainH.match(/^\s*(\d+)\.\d+(?:\.\d+)?\b/);
      let shouldPageBreakBefore = false;
      const isStrandBannerHeading =
        block.level === 2 &&
        (/^\s*STRAND\s+\d+(?:\.0)?\b/i.test(plainH) || /^\s*\d+\.0(?:\s|:|$)/i.test(plainH)) &&
        !/^\s*\d+\.0\.\d+\b/.test(plainH);
      const isLeafSubsectionCode = block.level === 2 && /^\s*\d+\.\d+\.\d+\b/.test(plainH);

      if (block.level === 2) {
        const isExplicitStrandStart =
          isStrandBannerHeading || /^\s*\d+\.0\.0\b/i.test(plainH);
        const headingMajor = strandHeaderMatch?.[1];
        if (headingMajor && headingMajor !== "0" && headingMajor !== activeStrandNum) {
          activeStrandNum = headingMajor;
          strandFigureCounter = 0;
          strandTableCounter = 0;
          if (seenFirstStrandHeading && bodyChildren.length > 0) {
            shouldPageBreakBefore = true;
          }
        } else if (isExplicitStrandStart && seenFirstStrandHeading && bodyChildren.length > 0) {
          shouldPageBreakBefore = true;
        }
        if (isExplicitStrandStart || headingMajor) {
          seenFirstStrandHeading = true;
        }
      }

      // Detect entering End-of-Strand Revision Questions / Mixed Exam vs Marking Scheme
      const isRevisionHeading =
        /\b(?:end-of-strand\s+revision|revision\s+questions|mixed\s+exam\s+questions|competency-based\s+assessment|end-of-strand\s+assessment|end-of-book\s+complete\s+revision)\b/i.test(
          plainH
        );
      const isMarkingHeading =
        /\b(?:marking\s+scheme|answer\s+key|suggested\s+answers|complete\s+marking\s+scheme|answers\s+to\s+revision)\b/i.test(
          plainH
        );

      if (isRevisionHeading) {
        inRevisionQuestionsBlock = true;
        insertedAnswerBreakForCurrentRevision = false;
      } else if (block.level === 2 && !isMarkingHeading) {
        inRevisionQuestionsBlock = false;
        insertedAnswerBreakForCurrentRevision = false;
      }

      if (isMarkingHeading && !insertedAnswerBreakForCurrentRevision && bodyChildren.length > 0) {
        bodyChildren.push(new Paragraph({ children: [new PageBreak()] }));
        insertedAnswerBreakForCurrentRevision = true;
        inRevisionQuestionsBlock = false;
      }

      // Track last heading for Table titles
      if (/^\d+\.\d+/.test(plainH)) {
        lastSubStrandContext = plainH;
      }

      // Strict Word TOC Hierarchy: Heading 1 (Strand) -> Heading 2 (Sub-Strand X.Y) -> Heading 3 (X.Y.Z / <h3>)
      if (isStrandBannerHeading) {
        bodyChildren.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            keepNext: true,
            pageBreakBefore: bodyChildren.length === 0 ? false : shouldPageBreakBefore,
            spacing: { before: bodyChildren.length === 0 ? 120 : 320, after: 140 },
            border: {
              bottom: { style: BorderStyle.SINGLE, size: 18, color: accentHex, space: 6 },
            },
            shading: { fill: tintHex, type: ShadingType.CLEAR, color: "auto" },
            children: parseInlineHtml(
              cleanedHeadingHtml,
              {
                font,
                size: Math.min(34, bodyHalfPt + 10),
                color: primaryHex,
                bold: true,
              },
              primaryHex
            ),
          })
        );
      } else if (block.level === 2 && !isLeafSubsectionCode) {
        bodyChildren.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            keepNext: true,
            pageBreakBefore: shouldPageBreakBefore,
            spacing: { before: 280, after: 110 },
            border: {
              bottom: { style: BorderStyle.SINGLE, size: 12, color: accentHex, space: 4 },
            },
            children: parseInlineHtml(
              cleanedHeadingHtml,
              {
                font,
                size: Math.min(30, bodyHalfPt + 6),
                color: primaryHex,
                bold: true,
              },
              primaryHex
            ),
          })
        );
      } else if (block.level === 3 || isLeafSubsectionCode) {
        bodyChildren.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_3,
            keepNext: true,
            spacing: { before: 200, after: 80 },
            border: {
              left: { style: BorderStyle.SINGLE, size: 18, color: isSavanna ? secondaryHex : primaryHex, space: 6 },
            },
            indent: { left: 80 },
            children: parseInlineHtml(
              cleanedHeadingHtml,
              {
                font,
                size: Math.min(25, bodyHalfPt + 3),
                color: primaryHex,
                bold: true,
              },
              primaryHex
            ),
          })
        );
      } else {
        bodyChildren.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_4,
            keepNext: true,
            spacing: { before: 150, after: 60 },
            children: parseInlineHtml(
              cleanedHeadingHtml,
              {
                font,
                size: bodyHalfPt + 1,
                color: "0F172A",
                bold: true,
              },
              primaryHex
            ),
          })
        );
      }
      continue;
    }

    if (block.type === "paragraph") {
      const plain = stripTagsToPlain(block.innerHtml);
      if (!plain) continue;

      if (
        inRevisionQuestionsBlock &&
        !insertedAnswerBreakForCurrentRevision &&
        /^\s*(?:marking\s+scheme|answers?\s*(?:key|&|to\s+questions)|suggested\s+answers?)\b/i.test(plain)
      ) {
        bodyChildren.push(new Paragraph({ children: [new PageBreak()] }));
        insertedAnswerBreakForCurrentRevision = true;
        inRevisionQuestionsBlock = false;
      }

      const calloutKind = detectCalloutKind(plain);
      if (calloutKind === "example") {
        bodyChildren.push(
          buildCalloutBox({
            label: "Worked Example & Practical Application",
            innerHtml: block.innerHtml,
            fillHex: "FFFBEB",
            borderLeftHex: "D97706",
            borderOuterHex: "FDE68A",
            labelColorHex: "92400E",
            font,
            sizeHalfPt: bodyHalfPt,
            lineTwips,
            contentWidthTwips,
            primaryHex,
          }),
          new Paragraph({ spacing: { after: 120 } })
        );
      } else if (calloutKind === "safety") {
        bodyChildren.push(
          buildCalloutBox({
            label: "Safety & Precaution",
            innerHtml: block.innerHtml,
            fillHex: "FEF2F2",
            borderLeftHex: "DC2626",
            borderOuterHex: "FECACA",
            labelColorHex: "991B1B",
            font,
            sizeHalfPt: bodyHalfPt,
            lineTwips,
            contentWidthTwips,
            primaryHex,
          }),
          new Paragraph({ spacing: { after: 120 } })
        );
      } else if (calloutKind === "activity") {
        bodyChildren.push(
          buildCalloutBox({
            label: levelTier === "early_primary" ? "Fun Learning Activity!" : "Learning Activity / Practice",
            innerHtml: block.innerHtml,
            fillHex: isSavanna ? tintHex : "ECFDF5",
            borderLeftHex: isSavanna ? secondaryHex : "059669",
            borderOuterHex: isSavanna ? "CBD5E1" : "A7F3D0",
            labelColorHex: isSavanna ? primaryHex : "065F46",
            font,
            sizeHalfPt: levelTier === "early_primary" ? bodyHalfPt + 1 : bodyHalfPt,
            lineTwips,
            contentWidthTwips,
            primaryHex,
            padding: activityPadding,
          }),
          new Paragraph({ spacing: { after: 120 } })
        );
      } else if (calloutKind === "summary") {
        bodyChildren.push(
          buildCalloutBox({
            label: "Key Point to Remember",
            innerHtml: block.innerHtml,
            fillHex: tintHex,
            borderLeftHex: primaryHex,
            borderOuterHex: "CBD5E1",
            labelColorHex: primaryHex,
            font,
            sizeHalfPt: bodyHalfPt,
            lineTwips,
            contentWidthTwips,
            primaryHex,
          }),
          new Paragraph({ spacing: { after: 120 } })
        );
      } else {
        lastRenderedParagraphPlain = stripTagsToPlain(block.innerHtml);
        bodyChildren.push(
          new Paragraph({
            keepNext: inRevisionQuestionsBlock && !insertedAnswerBreakForCurrentRevision,
            spacing: { after: 110, line: lineTwips },
            children: parseInlineHtml(
              block.innerHtml,
              {
                font,
                size: bodyHalfPt,
                color: "1E293B",
              },
              primaryHex
            ),
          })
        );
      }
      continue;
    }

    if (block.type === "list") {
      block.items.forEach((itemHtml, idx) => {
        const plainItem = stripTagsToPlain(itemHtml);
        if (
          inRevisionQuestionsBlock &&
          !insertedAnswerBreakForCurrentRevision &&
          /^\s*(?:marking\s+scheme|answer\s+key)\b/i.test(plainItem)
        ) {
          bodyChildren.push(new Paragraph({ children: [new PageBreak()] }));
          insertedAnswerBreakForCurrentRevision = true;
          inRevisionQuestionsBlock = false;
        }
        const marker = block.ordered ? `${idx + 1}. ` : "•  ";
        bodyChildren.push(
          new Paragraph({
            keepNext:
              inRevisionQuestionsBlock &&
              !insertedAnswerBreakForCurrentRevision &&
              idx < block.items.length - 1,
            indent: { left: 420, hanging: 220 },
            spacing: { after: idx === block.items.length - 1 ? 130 : 60, line: lineTwips },
            children: [
              new TextRun({
                text: marker,
                font,
                bold: true,
                size: bodyHalfPt,
                color: primaryHex,
              }),
              ...parseInlineHtml(
                itemHtml,
                { font, size: bodyHalfPt, color: "1E293B" },
                primaryHex
              ),
            ],
          })
        );
      });
      continue;
    }

    if (block.type === "table") {
      strandTableCounter++;
      const tableNumLabel = `Table ${activeStrandNum}.${strandTableCounter}`;
      const headerSummary = (block.rows[0]?.cells || [])
        .map((c) => stripTagsToPlain(c.html))
        .filter(Boolean)
        .slice(0, 3)
        .join(" / ");
      const tableTitle = lastSubStrandContext
        ? `${lastSubStrandContext}${headerSummary ? ` — ${headerSummary}` : ""}`
        : headerSummary || `Structured Reference Table (${strandTitle})`;
      recordedTables.push({ label: tableNumLabel, title: tableTitle.slice(0, 95) });

      bodyChildren.push(
        buildStyledWordTable(
          block.rows,
          theme,
          contentWidthTwips,
          font,
          bodyHalfPt,
          primaryHex,
          tintHex,
          lineSpacing
        ),
        new Paragraph({ spacing: { after: 150 } })
      );
      continue;
    }

    if (block.type === "blockquote" || block.type === "callout") {
      const plain = stripTagsToPlain(block.innerHtml);
      if (
        inRevisionQuestionsBlock &&
        !insertedAnswerBreakForCurrentRevision &&
        /^\s*(?:marking\s+scheme|answer\s+key|suggested\s+answers)/i.test(plain)
      ) {
        bodyChildren.push(new Paragraph({ children: [new PageBreak()] }));
        insertedAnswerBreakForCurrentRevision = true;
        inRevisionQuestionsBlock = false;
      }
      const kind = detectCalloutKind(
        plain,
        block.type === "callout" ? block.className : ""
      );
      const palette =
        kind === "teacher"
          ? { fill: "EEF2FF", left: "4F46E5", outer: "C7D2FE", label: "Teacher Lesson Add-On (KICD Competency Alignment)", labelColor: "3730A3" }
          : kind === "diagram_placeholder"
          ? { fill: "F8FAFC", left: "64748B", outer: "CBD5E1", label: "Diagram Placeholder", labelColor: "334155" }
          : kind === "safety"
          ? { fill: "FEF2F2", left: "DC2626", outer: "FECACA", label: "Safety Note", labelColor: "991B1B" }
          : kind === "example"
          ? { fill: isSavanna ? tintHex : "FFFBEB", left: isSavanna ? accentHex : "D97706", outer: isSavanna ? "CBD5E1" : "FDE68A", label: "Worked Example", labelColor: isSavanna ? primaryHex : "92400E" }
          : kind === "activity"
          ? { fill: isSavanna ? tintHex : "ECFDF5", left: isSavanna ? secondaryHex : "059669", outer: isSavanna ? "CBD5E1" : "A7F3D0", label: levelTier === "early_primary" ? "Fun Activity!" : "Activity", labelColor: isSavanna ? primaryHex : "065F46" }
          : { fill: tintHex, left: accentHex, outer: "CBD5E1", label: "Key Note", labelColor: primaryHex };

      bodyChildren.push(
        buildCalloutBox({
          label: palette.label,
          innerHtml: block.innerHtml,
          fillHex: palette.fill,
          borderLeftHex: palette.left,
          borderOuterHex: palette.outer,
          labelColorHex: palette.labelColor,
          font,
          sizeHalfPt: kind === "activity" && levelTier === "early_primary" ? bodyHalfPt + 1 : bodyHalfPt,
          lineTwips,
          contentWidthTwips,
          primaryHex,
          padding: kind === "activity" ? activityPadding : undefined,
        }),
        new Paragraph({ spacing: { after: 130 } })
      );
      continue;
    }

    if (block.type === "figure") {
      // Skip duplicate images if same key already rendered
      if ((block.imgSrc && placedKeys.has(block.imgSrc)) || (block.mediaId && placedKeys.has(block.mediaId))) {
        continue;
      }

      const figCacheKey = block.inlineSvg
        ? `svg:${block.inlineSvg.slice(0, 120)}:${block.inlineSvg.length}`
        : block.imgSrc || "";
      let prepared: PreparedPngImage | null = (figCacheKey && preloadedFigures.get(figCacheKey)) || null;
      if (!prepared) {
        if (block.inlineSvg) {
          prepared = await preparePngImage(Buffer.from(block.inlineSvg, "utf8"), true);
        } else if (block.imgSrc) {
          prepared = await loadPngFromSource(block.imgSrc);
        }
      }
      if (block.imgSrc) placedKeys.add(block.imgSrc);
      if (block.mediaId) placedKeys.add(block.mediaId);

      // Enrich figure metadata from unit.mediaPlacements when available
      const matchedPlacement = (unit.mediaPlacements || []).find(
        (mp) =>
          (block.mediaId && mp.mediaId === block.mediaId) ||
          (block.imgSrc && (mp.pngUrl === block.imgSrc || mp.url === block.imgSrc || mp.wpMediaUrl === block.imgSrc))
      );
      const resolvedSteps =
        block.steps && block.steps.length > 0
          ? block.steps
          : matchedPlacement?.steps && matchedPlacement.steps.length > 0
          ? matchedPlacement.steps
          : [];
      const rawResolvedKeyPoint = (block.keyPoint || matchedPlacement?.keyPoint || "").trim();
      const resolvedKeyPoint = /(?:Ensure\s+arrow\s+directions\s+match|DIAGRAM_SPEC:|REQUIRED_FIXES:|replace\s+this\s+yellow\s+prompt)/i.test(
        rawResolvedKeyPoint
      )
        ? ""
        : rawResolvedKeyPoint;

      if (prepared) {
        strandFigureCounter++;
        const figLabel = `Figure ${activeStrandNum}.${strandFigureCounter}`;
        const authoritativeNum = `${activeStrandNum}.${strandFigureCounter}`;
        const rawCaption = normalizeScientificText(
          decodeHtmlEntities(block.caption || matchedPlacement?.caption || block.alt || "Curriculum Diagram")
        )
          .replace(/^(?:Figure|Fig\.?)\s+\d+(?:\.\d+)*\s*[:\-–—.]?\s*/i, "")
          .replace(
            /\s*\(?\b(?:see\s+)?(?:Figure|Fig\.?)\s+(\d+(?:\.\d+)*)\s*\)?[:\-–—.]?/gi,
            (full, refNum: string) => (refNum === authoritativeNum ? full : "")
          )
          .replace(/\(\s*\)/g, "")
          .replace(/\s{2,}/g, " ")
          .replace(/^[\s:,\-–—]+|[\s,\-–—]+$/g, "")
          .trim();

        const listCaptionTitle =
          rawCaption.length > 140
            ? `${rawCaption.slice(0, 140).replace(/\s+\S*$/, "").trim()}…`
            : rawCaption || "Curriculum Visual";

        recordedFigures.push({
          label: figLabel,
          title: listCaptionTitle,
        });

        const captionRuns: TextRun[] = [
          new TextRun({
            text: `${figLabel}: `,
            font,
            bold: true,
            size: 18,
            color: primaryHex,
          }),
          new TextRun({
            text: rawCaption || "Curriculum Visual",
            font,
            italics: true,
            size: 17,
            color: "334155",
          }),
        ];

        // Never render scraped <ol> surrounding body sentences below embedded figure captions
        // (prevents Worked Examples / Teacher Lesson Notes from being pulled out of body order).
        const normPrevP = lastRenderedParagraphPlain
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const normKp = resolvedKeyPoint
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        let isDuplicateOfPrevParagraph = false;
        if (normPrevP && normKp) {
          if (normPrevP.includes(normKp) || normKp.includes(normPrevP)) {
            isDuplicateOfPrevParagraph = true;
          } else {
            const kpTokens = new Set(normKp.split(" ").filter((w) => w.length >= 4));
            const prevTokens = new Set(normPrevP.split(" ").filter((w) => w.length >= 4));
            if (kpTokens.size >= 3) {
              let overlap = 0;
              for (const t of kpTokens) {
                if (prevTokens.has(t)) overlap++;
              }
              if (overlap / kpTokens.size >= 0.65) {
                isDuplicateOfPrevParagraph = true;
              }
            }
          }
        }
        const shouldRenderKeyPoint = Boolean(resolvedKeyPoint) && !isDuplicateOfPrevParagraph;

        bodyChildren.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            keepNext: true,
            spacing: { before: 160, after: 70 },
            children: [
              new ImageRun({
                type: "png",
                data: prepared.buffer,
                transformation: {
                  width: prepared.width,
                  height: prepared.height,
                },
              }),
            ],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            keepNext: shouldRenderKeyPoint,
            spacing: { after: shouldRenderKeyPoint ? 80 : 180 },
            children: captionRuns,
          })
        );

        // Editable light-yellow "Key point:" box ONLY for distinct, genuine student-facing takeaways
        if (shouldRenderKeyPoint) {
          const cleanKp = normalizeScientificText(decodeHtmlEntities(resolvedKeyPoint));
          bodyChildren.push(
            buildCalloutBox({
              label: "Key Point",
              innerHtml: cleanKp,
              fillHex: "FEF9C3",
              borderLeftHex: "F59E0B",
              borderOuterHex: "FDE68A",
              labelColorHex: "92400E",
              font,
              sizeHalfPt: Math.max(18, bodyHalfPt - 2),
              lineTwips,
              contentWidthTwips,
              primaryHex,
            }),
            new Paragraph({ spacing: { after: 160 } })
          );
        }
      }
    }
  }

  // ---- Frequently Asked Questions (FAQs) — strictly deduplicated ----
  const bodyAssessmentWords = Array.from(bodyQuestionStems).map((s) => s);
  const uniqueFaqs = (Array.isArray(unit.faqs) ? unit.faqs : []).filter((faq) => {
    const qPlain = stripTagsToPlain(faq.question || "").toLowerCase();
    const stem = qPlain.replace(/[^a-z0-9]/g, "");
    if (!stem) return false;
    if (bodyQuestionStems.has(stem)) return false;
    const qTokens = new Set(qPlain.replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length >= 4));
    if (qTokens.size >= 3) {
      for (const existingBlock of blocks) {
        if (existingBlock.type !== "paragraph" && existingBlock.type !== "list") continue;
        const bText =
          existingBlock.type === "paragraph"
            ? stripTagsToPlain(existingBlock.innerHtml).toLowerCase()
            : existingBlock.items.map(stripTagsToPlain).join(" ").toLowerCase();
        if (!bText.includes("?")) continue;
        const bTokens = new Set(bText.replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length >= 4));
        let overlap = 0;
        for (const t of qTokens) {
          if (bTokens.has(t)) overlap++;
        }
        if (overlap / qTokens.size >= 0.72) return false;
      }
    }
    return !bodyAssessmentWords.some((s) => s && (stem.includes(s) || s.includes(stem)));
  });

  if (uniqueFaqs.length > 0) {
    const faqSectionTitle = "Frequently Asked Questions (FAQs)";
    bodyChildren.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        keepNext: true,
        spacing: { before: 280, after: 120 },
        border: {
          bottom: { style: BorderStyle.SINGLE, size: 12, color: accentHex, space: 4 },
        },
        children: [
          new TextRun({
            text: faqSectionTitle,
            font,
            bold: true,
            size: Math.min(30, bodyHalfPt + 6),
            color: primaryHex,
          }),
        ],
      })
    );

    for (let i = 0; i < uniqueFaqs.length; i++) {
      const faq = uniqueFaqs[i];
      bodyChildren.push(
        new Table({
          width: { size: contentWidthTwips, type: WidthType.DXA },
          columnWidths: [contentWidthTwips],
          rows: [
            new TableRow({
              cantSplit: true,
              children: [
                new TableCell({
                  width: { size: contentWidthTwips, type: WidthType.DXA },
                  shading: { fill: tintHex, type: ShadingType.CLEAR, color: "auto" },
                  margins: markingPadding,
                  borders: {
                    top: { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1" },
                    bottom: { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1" },
                    left: { style: BorderStyle.SINGLE, size: 24, color: isSavanna ? secondaryHex : primaryHex },
                    right: { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1" },
                  },
                  children: [
                    new Paragraph({
                      spacing: { after: levelTier === "senior_college" ? 45 : 70, line: lineTwips },
                      children: [
                        new TextRun({
                          text: `Q${i + 1}: `,
                          font,
                          bold: true,
                          size: bodyHalfPt,
                          color: primaryHex,
                        }),
                        ...parseInlineHtml(
                          faq.question,
                          { font, size: bodyHalfPt, color: "0F172A", bold: true },
                          primaryHex
                        ),
                      ],
                    }),
                    new Paragraph({
                      spacing: { after: 0, line: lineTwips },
                      children: [
                        new TextRun({
                          text: "Answer / Marking Points: ",
                          font,
                          bold: true,
                          size: Math.max(18, bodyHalfPt - 2),
                          color: isSavanna ? secondaryHex : "15803D",
                        }),
                        ...parseInlineHtml(
                          faq.answer,
                          { font, size: Math.max(18, bodyHalfPt - 2), color: "334155" },
                          primaryHex
                        ),
                      ],
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
        new Paragraph({ spacing: { after: levelTier === "senior_college" ? 70 : 100 } })
      );
    }
  }

  // ---- Build Preliminary Pages (Cover -> Copyright Imprint -> Preface & How to Use -> TOC -> Abbreviations -> List of Figures & Tables) ----
  const frontMatterChildren = buildPreliminaryFrontMatter({
    title,
    grade,
    subject,
    schoolLevel: hierarchy.schoolLevel || "",
    strandTitle,
    siteName,
    metaDescription: unit.metaDescription,
    h2Headings,
    plainBodyText: stripTagsToPlain(qaPass.cleanedHtml),
    recordedFigures,
    recordedTables,
    font,
    bodyHalfPt,
    lineTwips,
    contentWidthTwips,
    primaryHex,
    accentHex,
    secondaryHex,
    tintHex,
    isSavanna,
  });

  // ---- Build A4 Document: Section 1 Front Matter (Roman Numerals, Cover Page suppressed) + Section 2 Body (Arabic Numerals starting at 1) ----
  const doc = new Document({
    features: {
      updateFields: true,
    },
    styles: {
      default: {
        document: {
          run: {
            font,
            size: bodyHalfPt,
            color: "1E293B",
          },
        },
      },
    },
    sections: [
      {
        properties: {
          titlePage: true,
          page: {
            size: {
              width: pageWidthTwips,
              height: pageHeightTwips,
            },
            margin: {
              top: marginTopTwips,
              bottom: marginBottomTwips,
              left: marginLeftTwips,
              right: marginRightTwips,
              header: convertMillimetersToTwip(9),
              footer: convertMillimetersToTwip(9),
            },
            pageNumbers: {
              start: 1,
              formatType: NumberFormat.LOWER_ROMAN,
            },
          },
        },
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({
                    text: `${grade} ${subject}  •  Preliminary Pages`,
                    font,
                    italics: true,
                    size: 15,
                    color: "64748B",
                  }),
                ],
              }),
            ],
          }),
          first: new Header({ children: [new Paragraph({ children: [] })] }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                border: {
                  top: { style: BorderStyle.SINGLE, size: 4, color: "D9E2EC", space: 3 },
                },
                children: [
                  new TextRun({
                    text: `© Fred ArapToo • Teacher.co.ke • Teacher E-Solutions   |   `,
                    font,
                    size: 14,
                    color: "64748B",
                  }),
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    font,
                    bold: true,
                    size: 15,
                    color: primaryHex,
                  }),
                ],
              }),
            ],
          }),
          // Cover page MUST suppress page numbers completely
          first: new Footer({ children: [] }),
        },
        children: frontMatterChildren,
      },
      {
        properties: {
          type: SectionType.NEXT_PAGE,
          page: {
            size: {
              width: pageWidthTwips,
              height: pageHeightTwips,
            },
            margin: {
              top: marginTopTwips,
              bottom: marginBottomTwips,
              left: marginLeftTwips,
              right: marginRightTwips,
              header: convertMillimetersToTwip(9),
              footer: convertMillimetersToTwip(9),
            },
            pageNumbers: {
              start: 1,
              formatType: NumberFormat.DECIMAL,
            },
          },
        },
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                spacing: { after: 60 },
                border: {
                  bottom: { style: BorderStyle.SINGLE, size: 6, color: accentHex, space: 3 },
                },
                children: [
                  new TextRun({
                    text: `${siteName.toUpperCase()}  |  `,
                    font,
                    bold: true,
                    size: 16,
                    color: primaryHex,
                  }),
                  new TextRun({
                    text: `${grade} ${subject}  •  ${strandTitle}`,
                    font,
                    size: 16,
                    color: "64748B",
                  }),
                ],
              }),
            ],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                border: {
                  top: { style: BorderStyle.SINGLE, size: 4, color: "D9E2EC", space: 3 },
                },
                children: [
                  new TextRun({
                    text: `© Fred ArapToo • Teacher.co.ke • Teacher E-Solutions  |  Page `,
                    font,
                    size: 15,
                    color: "64748B",
                  }),
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    font,
                    bold: true,
                    size: 15,
                    color: primaryHex,
                  }),
                ],
              }),
            ],
          }),
        },
        children: bodyChildren,
      },
    ],
  });

  const rawBuffer = await Packer.toBuffer(doc);
  const tocBuffer = await markTocFieldDirtyInDocx(rawBuffer);
  const audited = await verifyAndRepairFinalDocx(tocBuffer);
  return audited.buffer;
}

/**
 * Ensures the generated Word document explicitly sets w:dirty="true" on TOC begin fields
 * and <w:updateFields w:val="true"/> in word/settings.xml so Microsoft Word / LibreOffice
 * refresh the Table of Contents and page numbers automatically on open.
 */
async function markTocFieldDirtyInDocx(buffer: Buffer): Promise<Buffer> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    let modified = false;

    const docXmlFile = zip.file("word/document.xml");
    if (docXmlFile) {
      const xml = await docXmlFile.async("string");
      // Mark begin fldChar immediately preceding a TOC instrText as w:dirty="true"
      const updatedXml = xml.replace(
        /<w:fldChar\b([^>]*\bw:fldCharType="begin"[^>]*?)\s*\/>(\s*<\/w:r>\s*<w:r\b[^>]*>[\s\S]{0,200}?<w:instrText\b[^>]*>[^<]*\bTOC\b)/gi,
        (_full, attrs: string, tail: string) => {
          modified = true;
          if (/w:dirty="/i.test(attrs)) {
            return `<w:fldChar${attrs.replace(/w:dirty="[^"]*"/i, 'w:dirty="true"')}/>${tail}`;
          }
          return `<w:fldChar${attrs} w:dirty="true"/>${tail}`;
        }
      );
      if (updatedXml !== xml) {
        zip.file("word/document.xml", updatedXml);
      }
    }

    const settingsFile = zip.file("word/settings.xml");
    if (settingsFile) {
      const sXml = await settingsFile.async("string");
      if (!/<w:updateFields\b/i.test(sXml)) {
        const updatedSettings = sXml.replace(/<\/w:settings>/i, '<w:updateFields w:val="true"/></w:settings>');
        if (updatedSettings !== sXml) {
          zip.file("word/settings.xml", updatedSettings);
          modified = true;
        }
      }
    }

    if (!modified) return buffer;
    return await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  } catch {
    return buffer;
  }
}

export interface DocxSelfAuditReport {
  passed: boolean;
  autoFixesApplied: string[];
  warnings: string[];
}

/**
 * Deterministic post-DOCX self-verify & auto-correct gate (Layer 1 — zero AI tokens).
 * Inspects word/document.xml inside the packaged .docx buffer, safely removes leaked QA
 * prompts, stray blank-page breaks before section breaks, and duplicate author bios,
 * then records non-fatal audit warnings for any remaining quality anomalies.
 */
export async function verifyAndRepairFinalDocx(buffer: Buffer): Promise<{
  buffer: Buffer;
  report: DocxSelfAuditReport;
}> {
  const autoFixesApplied: string[] = [];
  const warnings: string[] = [];

  try {
    const zip = await JSZip.loadAsync(buffer);
    const docXmlFile = zip.file("word/document.xml");
    if (!docXmlFile) {
      return {
        buffer,
        report: { passed: true, autoFixesApplied, warnings: ["word/document.xml not found in archive."] },
      };
    }

    let xml = await docXmlFile.async("string");
    let modified = false;

    const stripXmlTags = (s: string) =>
      s
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/\s+/g, " ")
        .trim();

    // 1. Auto-repair: Strip leaked internal prompt / QA paragraphs
    const leakedPatterns: Array<{ label: string; rx: RegExp }> = [
      { label: "Vision QA arrow instruction", rx: /Ensure\s+arrow\s+directions\s+match\s+real\s+process\/science\s+logic/i },
      { label: "DIAGRAM_SPEC leak", rx: /DIAGRAM_SPEC:/i },
      { label: "REQUIRED_FIXES leak", rx: /REQUIRED_FIXES:/i },
      { label: "Template prompt leak", rx: /replace\s+this\s+yellow\s+prompt/i },
      { label: "Unresolved [TODO] marker", rx: /\[TODO\]/i },
    ];
    xml = xml.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/gi, (pXml) => {
      const plain = stripXmlTags(pXml);
      if (!plain) return pXml;
      for (const lp of leakedPatterns) {
        if (lp.rx.test(plain)) {
          autoFixesApplied.push(`Stripped leaked paragraph (${lp.label}): "${plain.slice(0, 70)}"`);
          modified = true;
          return "";
        }
      }
      return pXml;
    });

    // 2. Auto-repair: Collapse consecutive or trailing page-break-only paragraphs immediately before <w:sectPr>
    //    and strip redundant <w:pageBreakBefore/> on the very first paragraph right after <w:sectPr>.
    const beforeBreakFix = xml;
    xml = xml.replace(
      /(?:<w:p\b[^>]*>(?:\s*<w:pPr>[\s\S]*?<\/w:pPr>)?\s*<w:r\b[^>]*>\s*<w:br\b[^>]*w:type="page"[^>]*\/>\s*<\/w:r>\s*<\/w:p>\s*)+(?=<w:p\b[^>]*>\s*<w:pPr>\s*<w:sectPr\b)/gi,
      () => {
        autoFixesApplied.push("Removed stray trailing page break immediately before section break.");
        modified = true;
        return "";
      }
    );
    xml = xml.replace(
      /(<\/w:sectPr>\s*<\/w:pPr>\s*<\/w:p>\s*<w:p\b[^>]*>\s*<w:pPr>[\s\S]*?)<w:pageBreakBefore(?:\s+w:val="true")?\s*\/>/gi,
      (_m, prefix: string) => {
        autoFixesApplied.push("Removed redundant pageBreakBefore immediately after section break.");
        modified = true;
        return prefix;
      }
    );
    xml = xml.replace(
      /(?:<w:p\b[^>]*>(?:\s*<w:pPr>[\s\S]*?<\/w:pPr>)?\s*<w:r\b[^>]*>\s*<w:br\b[^>]*w:type="page"[^>]*\/>\s*<\/w:r>\s*<\/w:p>\s*){2,}/gi,
      (match) => {
        const firstP = match.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/i)?.[0] || "";
        autoFixesApplied.push("Collapsed consecutive blank page-break paragraphs.");
        modified = true;
        return firstP;
      }
    );
    if (xml !== beforeBreakFix) modified = true;

    // 3. Auto-repair: Ensure author bio appears at most once (keep final occurrence)
    const bioMatches = Array.from(xml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/gi)).filter((m) =>
      /Compiled and reviewed for\s+Teacher\.co\.ke\s+by\s+Fred\s+ArapToo/i.test(stripXmlTags(m[0]))
    );
    if (bioMatches.length > 1) {
      let removedCount = 0;
      for (let i = 0; i < bioMatches.length - 1; i++) {
        xml = xml.replace(bioMatches[i][0], "");
        removedCount++;
      }
      if (removedCount > 0) {
        autoFixesApplied.push(`Removed ${removedCount} duplicate author bio paragraph(s); kept final occurrence.`);
        modified = true;
      }
    }

    // 4. Auto-repair: Deduplicate repeated identical body paragraphs (> 80 normalized chars)
    //    across word/document.xml, skipping tables (to keep OpenXML <w:tc> valid), headings,
    //    TOC entries, image paragraphs, and section-break paragraphs.
    const seenLongBodyParas = new Set<string>();
    let dedupedBodyCount = 0;
    const tblChunks = xml.split(/(<w:tbl\b[\s\S]*?<\/w:tbl>)/gi);
    xml = tblChunks
      .map((chunk) => {
        if (/^<w:tbl\b/i.test(chunk)) return chunk;
        return chunk.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/gi, (pXml) => {
          if (/<w:sectPr\b/i.test(pXml)) return pXml;
          if (/<w:pStyle\b[^>]*w:val="(?:Heading|TOC)/i.test(pXml)) return pXml;
          if (/<w:instrText\b[^>]*>[\s\S]*?(?:\bTOC\b|\bPAGEREF\b)/i.test(pXml)) return pXml;
          if (/<w:drawing\b|<w:pict\b|<a:blip\b/i.test(pXml)) return pXml;
          const plain = stripXmlTags(pXml);
          const norm = plain.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
          if (norm.length <= 80) return pXml;
          if (seenLongBodyParas.has(norm)) {
            dedupedBodyCount++;
            modified = true;
            return "";
          }
          seenLongBodyParas.add(norm);
          return pXml;
        });
      })
      .join("");
    if (dedupedBodyCount > 0) {
      autoFixesApplied.push(`Removed ${dedupedBodyCount} duplicate long body paragraph(s) (>80 chars).`);
    }

    // 5. Auto-repair: Ensure word/settings.xml explicitly includes <w:updateFields w:val="true"/>
    let settingsModified = false;
    const settingsFile = zip.file("word/settings.xml");
    if (settingsFile) {
      let settingsXml = await settingsFile.async("string");
      if (/<w:updateFields\b[^>]*\/?>/i.test(settingsXml)) {
        if (!/<w:updateFields\b[^>]*w:val="true"[^>]*\/?>/i.test(settingsXml)) {
          settingsXml = settingsXml.replace(
            /<w:updateFields\b[^>]*\/?>/i,
            `<w:updateFields w:val="true"/>`
          );
          zip.file("word/settings.xml", settingsXml);
          settingsModified = true;
          autoFixesApplied.push(`Set <w:updateFields w:val="true"/> in word/settings.xml.`);
        }
      } else if (/<\/w:settings>/i.test(settingsXml)) {
        settingsXml = settingsXml.replace(
          /<\/w:settings>/i,
          `<w:updateFields w:val="true"/></w:settings>`
        );
        zip.file("word/settings.xml", settingsXml);
        settingsModified = true;
        autoFixesApplied.push(`Inserted <w:updateFields w:val="true"/> into word/settings.xml.`);
      }
    } else {
      zip.file(
        "word/settings.xml",
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:updateFields w:val="true"/></w:settings>`
      );
      settingsModified = true;
      autoFixesApplied.push(`Created word/settings.xml with <w:updateFields w:val="true"/>.`);
    }

    // ---- Verification warnings (non-fatal) ----
    const allParasPlain = Array.from(xml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/gi)).map((m) => ({
      xml: m[0],
      plain: stripXmlTags(m[0]),
    }));

    // Warning 1a: Duplicate non-generic Heading2 / Heading3 titles
    const seenH = new Set<string>();
    const dupHeadings: string[] = [];
    for (const p of allParasPlain) {
      const hStyle = p.xml.match(/<w:pStyle\b[^>]*w:val="Heading([23])"/i);
      if (!hStyle || !p.plain) continue;
      const norm = p.plain.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const isGeneric = GENERIC_HEADING_RX.test(p.plain.replace(/^\d+(?:\.\d+)*\s*/, "").trim());
      if (!isGeneric && norm.length >= 6) {
        if (seenH.has(norm)) dupHeadings.push(p.plain.slice(0, 60));
        seenH.add(norm);
      }
    }
    if (dupHeadings.length > 0) {
      warnings.push(`Duplicate Heading2/Heading3 detected (${dupHeadings.length}): ${dupHeadings.slice(0, 3).join("; ")}`);
    }

    // Warning 1b: Embedded Figure X.Y double-prefix mismatch
    const figMismatch = allParasPlain.filter((p) => /Figure\s+\d+\.\d+\s*[:\-–—]?\s*Figure\s+\d+\.\d+/i.test(p.plain));
    if (figMismatch.length > 0) {
      warnings.push(`Detected ${figMismatch.length} double-numbered Figure caption(s).`);
    }

    // Warning 2: End-of-Book Exam question missing (N marks) or containing "Answer:" in stem
    let inExamQuestions = false;
    for (const p of allParasPlain) {
      if (/End-of-Book Complete Revision Examination/i.test(p.plain)) {
        inExamQuestions = true;
        continue;
      }
      if (inExamQuestions && /Complete Marking Scheme/i.test(p.plain)) {
        inExamQuestions = false;
        continue;
      }
      if (inExamQuestions && /^\d+\.\s+Q\d+\s*\[/i.test(p.plain)) {
        if (!/\(\s*\d+\s*marks?\s*\)/i.test(p.plain)) {
          warnings.push(`Exam question missing marks tag: "${p.plain.slice(0, 65)}"`);
        }
        if (/\bAnswer\s*:/i.test(p.plain)) {
          warnings.push(`Exam question stem contains "Answer:": "${p.plain.slice(0, 65)}"`);
        }
      }
    }

    // Warning 3: Raw placeholders or raw underscore formula tokens
    const rawPlaceholders = allParasPlain.filter((p) => /\[Insert\b|\bTODO\b|\bTBD\b/i.test(p.plain));
    if (rawPlaceholders.length > 0) {
      warnings.push(`Detected ${rawPlaceholders.length} raw placeholder marker(s) ([Insert/TODO/TBD).`);
    }
    const underscoreTokens = allParasPlain
      .map((p) => p.plain.match(/\b(?:P_available|F_net|V_max|V_min|E_k|E_p|I_rms|V_rms)\b/g) || [])
      .flat();
    if (underscoreTokens.length > 0) {
      warnings.push(`Detected ${underscoreTokens.length} raw underscore formula token(s): ${Array.from(new Set(underscoreTokens)).slice(0, 5).join(", ")}`);
    }

    let outBuffer = buffer;
    if (modified) {
      zip.file("word/document.xml", xml);
    }
    if (modified || settingsModified) {
      outBuffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    }

    const passed = warnings.length === 0;
    console.log(`[DocxSelfAudit] passed=${passed} fixes=${autoFixesApplied.length} warnings=${warnings.length}`);
    if (warnings.length > 0) {
      console.warn(`[DocxSelfAudit] Warnings:`, warnings);
    }

    return {
      buffer: outBuffer,
      report: { passed, autoFixesApplied, warnings },
    };
  } catch (err: any) {
    console.warn("[DocxSelfAudit] Audit skipped:", err?.message || err);
    return {
      buffer,
      report: { passed: true, autoFixesApplied, warnings: ["Self-audit encountered a non-fatal error."] },
    };
  }
}

const ABBREVIATION_DICTIONARY: Record<string, string> = {
  KICD: "Kenya Institute of Curriculum Development",
  KNEC: "Kenya National Examinations Council",
  CBC: "Competency-Based Curriculum",
  CBE: "Competency-Based Education",
  CBK: "Central Bank of Kenya",
  CMA: "Capital Markets Authority",
  NSE: "Nairobi Securities Exchange",
  CDSC: "Central Depository and Settlement Corporation",
  KEBS: "Kenya Bureau of Standards",
  CAK: "Competition Authority of Kenya",
  COFEK: "Consumer Federation of Kenya",
  NEMA: "National Environment Management Authority",
  SASRA: "Sacco Societies Regulatory Authority",
  KRA: "Kenya Revenue Authority",
  VAT: "Value Added Tax",
  PAYE: "Pay As You Earn",
  NSSF: "National Social Security Fund",
  SHA: "Social Health Authority",
  GDP: "Gross Domestic Product",
  GNP: "Gross National Product",
  CPI: "Consumer Price Index",
  SACCO: "Savings and Credit Co-operative Organisation",
  SME: "Small and Medium-Sized Enterprise",
  ICT: "Information and Communication Technology",
  STP: "Standard Temperature and Pressure",
  NTP: "Normal Temperature and Pressure",
  IUPAC: "International Union of Pure and Applied Chemistry",
  SI: "International System of Units (Système International)",
  ATP: "Adenosine Triphosphate",
  DNA: "Deoxyribonucleic Acid",
  RNA: "Ribonucleic Acid",
  SLO: "Specific Learning Outcome",
  KIQ: "Key Inquiry Question",
  EFT: "Electronic Funds Transfer",
  RTGS: "Real-Time Gross Settlement",
};

function extractAbbreviationsList(plainText: string, subject: string): { abbr: string; meaning: string }[] {
  const profile = getPathwayProfile(subject);
  const found: { abbr: string; meaning: string }[] = [];
  const upperText = ` ${plainText} `;

  const scienceAcronyms = new Set(["SI", "ATP", "DNA", "RNA", "IUPAC", "STP", "NTP"]);
  const businessAcronyms = new Set(["CBK", "CMA", "NSE", "VAT", "PAYE"]);
  const kebsKra = new Set(["KEBS", "KRA"]);

  for (const [abbr, meaning] of Object.entries(ABBREVIATION_DICTIONARY)) {
    if (abbr === "SI" && profile.pathway !== "STEM") continue;
    if (scienceAcronyms.has(abbr) && profile.pathway !== "STEM") continue;
    if (businessAcronyms.has(abbr) && profile.pathway !== "BUSINESS") continue;
    if (kebsKra.has(abbr) && profile.pathway !== "BUSINESS" && profile.pathway !== "STEM") continue;
    const rx = new RegExp(`\\b${abbr}\\b`);
    if (rx.test(upperText)) {
      found.push({ abbr, meaning });
    }
  }

  if (!found.some((f) => f.abbr === "KICD")) {
    found.unshift({ abbr: "KICD", meaning: ABBREVIATION_DICTIONARY.KICD });
  }
  if (!found.some((f) => f.abbr === "CBC")) {
    found.push({ abbr: "CBC", meaning: ABBREVIATION_DICTIONARY.CBC });
  }
  if (profile.pathway === "STEM" && !found.some((f) => f.abbr === "SI")) {
    found.push({ abbr: "SI", meaning: ABBREVIATION_DICTIONARY.SI });
  }
  return found.slice(0, 28);
}

function buildPreliminaryFrontMatter(params: {
  title: string;
  grade: string;
  subject: string;
  schoolLevel: string;
  strandTitle: string;
  siteName: string;
  metaDescription?: string;
  h2Headings: string[];
  plainBodyText: string;
  recordedFigures: { label: string; title: string }[];
  recordedTables: { label: string; title: string }[];
  font: string;
  bodyHalfPt: number;
  lineTwips: number;
  contentWidthTwips: number;
  primaryHex: string;
  accentHex: string;
  secondaryHex: string;
  tintHex: string;
  isSavanna: boolean;
}): (Paragraph | Table | TableOfContents)[] {
  const {
    title,
    grade,
    subject,
    schoolLevel,
    strandTitle,
    siteName,
    metaDescription,
    h2Headings,
    plainBodyText,
    recordedFigures,
    recordedTables,
    font,
    bodyHalfPt,
    lineTwips,
    contentWidthTwips,
    primaryHex,
    accentHex,
    tintHex,
    isSavanna,
  } = params;

  const front: (Paragraph | Table | TableOfContents)[] = [];
  const currentYear = new Date().getFullYear();

  // ---- Page 1: Full A4 Cover Page ----
  front.push(
    new Paragraph({ spacing: { before: 700, after: 180 } }),
    new Table({
      width: { size: contentWidthTwips, type: WidthType.DXA },
      columnWidths: [contentWidthTwips],
      rows: [
        new TableRow({
          cantSplit: true,
          children: [
            new TableCell({
              width: { size: contentWidthTwips, type: WidthType.DXA },
              shading: { fill: primaryHex, type: ShadingType.CLEAR, color: "auto" },
              margins: { top: 420, bottom: 420, left: 320, right: 320 },
              borders: {
                top: { style: BorderStyle.SINGLE, size: 18, color: accentHex },
                bottom: { style: BorderStyle.SINGLE, size: 30, color: accentHex },
                left: { style: BorderStyle.SINGLE, size: 12, color: primaryHex },
                right: { style: BorderStyle.SINGLE, size: 12, color: primaryHex },
              },
              children: [
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  spacing: { after: 120 },
                  children: [
                    new TextRun({
                      text: `${siteName.toUpperCase()}  •  KENYAN CBC / CBE COMPREHENSIVE STUDY TEXTBOOK`,
                      font,
                      bold: true,
                      size: 19,
                      color: "E2E8F0",
                    }),
                  ],
                }),
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  spacing: { after: 160 },
                  children: [
                    new TextRun({
                      text: title,
                      font,
                      bold: true,
                      size: Math.min(48, bodyHalfPt + 24),
                      color: "FFFFFF",
                    }),
                  ],
                }),
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  spacing: { after: 80 },
                  children: [
                    new TextRun({
                      text: `${grade}  |  ${subject}  |  ${strandTitle}`,
                      font,
                      bold: true,
                      size: 22,
                      color: "FDE68A",
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      ],
    }),
    new Paragraph({ spacing: { after: 320 } }),
    new Table({
      width: { size: contentWidthTwips, type: WidthType.DXA },
      columnWidths: [
        Math.floor(contentWidthTwips / 3),
        Math.floor(contentWidthTwips / 3),
        contentWidthTwips - 2 * Math.floor(contentWidthTwips / 3),
      ],
      rows: [
        new TableRow({
          cantSplit: true,
          children: [
            { label: "LEVEL", val: grade },
            { label: "LEARNING AREA", val: subject },
            { label: "CURRICULUM", val: schoolLevel ? `${schoolLevel} KICD CBC/CBE` : "Kenyan KICD CBC/CBE" },
          ].map(
            (meta) =>
              new TableCell({
                shading: { fill: tintHex, type: ShadingType.CLEAR, color: "auto" },
                margins: { top: 110, bottom: 110, left: 120, right: 120 },
                borders: {
                  top: { style: BorderStyle.SINGLE, size: 6, color: "CBD5E1" },
                  bottom: { style: BorderStyle.SINGLE, size: 6, color: "CBD5E1" },
                  left: { style: BorderStyle.SINGLE, size: 6, color: "CBD5E1" },
                  right: { style: BorderStyle.SINGLE, size: 6, color: "CBD5E1" },
                },
                children: [
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    spacing: { after: 0 },
                    children: [
                      new TextRun({ text: `${meta.label}: `, font, bold: true, size: 16, color: primaryHex }),
                      new TextRun({ text: meta.val, font, size: 17, color: "1E293B" }),
                    ],
                  }),
                ],
              })
          ),
        }),
      ],
    }),
    new Paragraph({ spacing: { before: 1200, after: 120 }, alignment: AlignmentType.CENTER, children: [
      new TextRun({ text: `Compiled & Published by Fred ArapToo`, font, bold: true, size: 22, color: primaryHex }),
    ]}),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 60 }, children: [
      new TextRun({ text: `Teacher.co.ke  •  Teacher E-Solutions  •  ${currentYear} Edition`, font, size: 18, color: "475569" }),
    ]}),
    new Paragraph({ children: [new PageBreak()] })
  );

  // ---- Page 2: Copyright & Ownership Imprint Notice (Rule 5) ----
  const profile = getPathwayProfile(subject);
  front.push(
    new Paragraph({
      spacing: { before: 160, after: 120 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: accentHex, space: 4 } },
      children: [
        new TextRun({
          text: "Copyright & Ownership Notice",
          font,
          bold: true,
          size: 28,
          color: primaryHex,
        }),
      ],
    }),
    buildCalloutBox({
      label: "Publication Imprint & Intellectual Property Protection",
      innerHtml: `<p><strong>Title:</strong> ${title}<br/><strong>Curriculum Alignment:</strong> Republic of Kenya KICD Competency-Based Curriculum (${grade} ${subject})<br/><strong>Author / Lead Curriculum Editor:</strong> Fred ArapToo<br/><strong>Publishing Platform &amp; Imprint:</strong> Teacher.co.ke &amp; Teacher E-Solutions</p><p><strong>Copyright © ${currentYear} Fred ArapToo, Teacher.co.ke, and Teacher E-Solutions. All rights reserved.</strong></p><p>No part of this publication—including text explanations, worked examples, ${profile.copyrightItemsLabel}—may be reproduced, resold, republished commercially, or redistributed in any digital or printed form without prior written permission from the copyright holders. Licensed for bona fide classroom teaching, personal learner revision, and institutional academic use through Teacher.co.ke.</p><p>Official Portal: <a href="https://teacher.co.ke/">https://teacher.co.ke/</a></p>`,
      fillHex: tintHex,
      borderLeftHex: primaryHex,
      borderOuterHex: "CBD5E1",
      labelColorHex: primaryHex,
      font,
      sizeHalfPt: bodyHalfPt,
      lineTwips,
      contentWidthTwips,
      primaryHex,
    }),
    new Paragraph({ children: [new PageBreak()] })
  );

  const step2Text =
    profile.pathway === "STEM"
      ? "2. Progressive Worked Examples ([Easy] → [Moderate] → [Challenging]): Study each step-by-step calculation and laboratory procedure along with 'Key Points / Common Pitfalls' warnings."
      : profile.pathway === "BUSINESS"
      ? "2. Progressive Worked Examples ([Easy] → [Moderate] → [Challenging]): Study each step-by-step calculation, ledger posting, and financial schedule along with 'Key Points / Common Pitfalls' warnings."
      : profile.pathway === "LANGUAGES"
      ? "2. Progressive Worked Examples ([Easy] → [Moderate] → [Challenging]): Study each grammatical exemplar, discourse structure, and communicative task along with 'Key Points / Common Pitfalls' warnings."
      : profile.pathway === "SOCIAL_SCIENCES"
      ? "2. Progressive Worked Examples ([Easy] → [Moderate] → [Challenging]): Study each historical analysis, case study, and civic evaluation along with 'Key Points / Common Pitfalls' warnings."
      : "2. Progressive Worked Examples ([Easy] → [Moderate] → [Challenging]): Study each compositional drill, tactical breakdown, and portfolio workflow along with 'Key Points / Common Pitfalls' warnings.";

  const step3Text =
    profile.pathway === "STEM"
      ? "3. Visuals & Structured Tables: Examine every labeled apparatus figure alongside comparison tables and experimental data summaries."
      : profile.pathway === "BUSINESS"
      ? "3. Visuals & Structured Tables: Examine every financial schedule figure alongside ledger tables and balance sheet summaries."
      : profile.pathway === "LANGUAGES"
      ? "3. Visuals & Structured Tables: Examine every linguistic structure figure alongside discourse comparison tables and vocabulary matrices."
      : profile.pathway === "SOCIAL_SCIENCES"
      ? "3. Visuals & Structured Tables: Examine every geographical/historical figure alongside source comparison tables and timeline summaries."
      : "3. Visuals & Structured Tables: Examine every performance drill figure alongside tactical comparison tables and training matrices.";

  // ---- Preliminary Page: Preface, Acknowledgements & How to Use This Book ----
  front.push(
    new Paragraph({
      spacing: { before: 120, after: 100 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: accentHex, space: 4 } },
      children: [new TextRun({ text: "Preface & Acknowledgements", font, bold: true, size: 28, color: primaryHex })],
    }),
    new Paragraph({
      spacing: { after: 120, line: lineTwips },
      children: [
        new TextRun({
          text: metaDescription
            ? `${metaDescription} `
            : `This study guide provides comprehensive, exam-ready coverage of ${grade} ${subject} (${strandTitle}), structured faithfully to the KICD Competency-Based Curriculum and KNEC assessment standards. `,
          font,
          size: bodyHalfPt,
          color: "1E293B",
        }),
        new TextRun({
          text: `Special acknowledgement to classroom educators, subject panelists, and contributors across Teacher.co.ke and Teacher E-Solutions under the editorial leadership of Fred ArapToo for verifying authentic Kenyan case studies, formulas, and marking schemes.`,
          font,
          size: bodyHalfPt,
          color: "1E293B",
        }),
      ],
    }),
    new Paragraph({
      spacing: { before: 180, after: 100 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: accentHex, space: 4 } },
      children: [new TextRun({ text: "How to Use This Book", font, bold: true, size: 28, color: primaryHex })],
    }),
    ...[
      "1. Prior Knowledge & Sub-Strand Roadmaps: Begin each strand with the Introduction & Prior Knowledge link to connect foundational concepts before tackling detailed sub-sections.",
      step2Text,
      step3Text,
      "4. End-of-Strand & End-of-Book Revision Exams: Attempt all questions independently under timed exam conditions before turning the page to consult the separate Marking Scheme.",
    ].map(
      (tip) =>
        new Paragraph({
          indent: { left: 320, hanging: 180 },
          spacing: { after: 80, line: lineTwips },
          children: [new TextRun({ text: tip, font, size: bodyHalfPt, color: "1E293B" })],
        })
    ),
    new Paragraph({ children: [new PageBreak()] })
  );

  // ---- Formal Word Table of Contents + Static Outline Summary ----
  front.push(
    new Paragraph({
      spacing: { before: 120, after: 120 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: accentHex, space: 4 } },
      children: [new TextRun({ text: "Table of Contents", font, bold: true, size: 28, color: primaryHex })],
    }),
    new TableOfContents("Table of Contents", {
      hyperlink: true,
      headingStyleRange: "1-3",
    })
  );

  if (h2Headings.length > 0) {
    const cleanItems = h2Headings.slice(0, 48).map((h) => normalizeScientificText(h).replace(/^(?:Rev\s+)+/i, "").trim());
    front.push(
      new Paragraph({ spacing: { before: 140, after: 60 }, children: [
        new TextRun({ text: "Quick Curriculum Navigation", font, bold: true, size: 20, color: primaryHex }),
      ]}),
      buildCalloutBox({
        label: "Strands & Sections Included",
        innerHtml: cleanItems.join("   •   "),
        fillHex: isSavanna ? tintHex : "FFFFFF",
        borderLeftHex: accentHex,
        borderOuterHex: "D9E2EC",
        labelColorHex: primaryHex,
        font,
        sizeHalfPt: Math.max(16, bodyHalfPt - 3),
        lineTwips: Math.round(lineTwips * 0.92),
        contentWidthTwips,
        primaryHex,
      })
    );
  }
  front.push(new Paragraph({ children: [new PageBreak()] }));

  // ---- List of Abbreviations, List of Figures, List of Tables ----
  const abbrs = extractAbbreviationsList(plainBodyText, subject);
  front.push(
    new Paragraph({
      spacing: { before: 80, after: 100 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: accentHex, space: 4 } },
      children: [new TextRun({ text: "List of Abbreviations & Acronyms", font, bold: true, size: 26, color: primaryHex })],
    })
  );
  for (const item of abbrs) {
    front.push(
      new Paragraph({
        spacing: { after: 45, line: lineTwips },
        children: [
          new TextRun({ text: `${item.abbr} — `, font, bold: true, size: Math.max(18, bodyHalfPt - 1), color: primaryHex }),
          new TextRun({ text: item.meaning, font, size: Math.max(18, bodyHalfPt - 1), color: "334155" }),
        ],
      })
    );
  }

  if (recordedFigures.length > 0) {
    front.push(
      new Paragraph({
        spacing: { before: 180, after: 90 },
        border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: accentHex, space: 4 } },
        children: [new TextRun({ text: "List of Figures", font, bold: true, size: 26, color: primaryHex })],
      })
    );
    for (const fig of recordedFigures) {
      front.push(
        new Paragraph({
          spacing: { after: 45, line: lineTwips },
          children: [
            new TextRun({ text: `${fig.label}: `, font, bold: true, size: Math.max(18, bodyHalfPt - 1), color: primaryHex }),
            new TextRun({ text: fig.title, font, size: Math.max(18, bodyHalfPt - 1), color: "334155" }),
          ],
        })
      );
    }
  }

  if (recordedTables.length > 0) {
    front.push(
      new Paragraph({
        spacing: { before: 180, after: 90 },
        border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: accentHex, space: 4 } },
        children: [new TextRun({ text: "List of Tables", font, bold: true, size: 26, color: primaryHex })],
      })
    );
    for (const tbl of recordedTables.slice(0, 40)) {
      front.push(
        new Paragraph({
          spacing: { after: 45, line: lineTwips },
          children: [
            new TextRun({ text: `${tbl.label}: `, font, bold: true, size: Math.max(18, bodyHalfPt - 1), color: primaryHex }),
            new TextRun({ text: tbl.title, font, size: Math.max(18, bodyHalfPt - 1), color: "334155" }),
          ],
        })
      );
    }
  }

  return front;
}

/**
 * Generates an End-of-Book Complete Revision Examination covering all strands in a multi-unit Book
 * plus a separate Complete Marking Scheme on the following page (Rule 2 & Rule 6).
 */
function buildEndOfBookExamHtml(params: {
  grade: string;
  subject: string;
  units: NotesGenerationUnitResult[];
}): string {
  const grade = stripStrayMonthNames(params.grade) || params.grade;
  const subject = stripStrayMonthNames(params.subject) || params.subject;
  const { units } = params;
  const substantive = units.filter((u) => u.subStrandCode !== "0.0" && u.contentHtml);
  const sectionQuestions: { strand: string; prompt: string; answer: string }[] = [];

  for (const u of substantive) {
    const plain = stripTagsToPlain(u.contentHtml || "");
    const strandName = u.canonicalStrandTitle || `${u.strandCode} ${u.strandTitle}`;
    // Harvest structured questions from FAQs or body Self-Check lines
    if (Array.isArray(u.faqs)) {
      for (const fq of u.faqs.slice(0, 2)) {
        sectionQuestions.push({
          strand: strandName,
          prompt: `${stripTagsToPlain(fq.question)} (4 marks)`,
          answer: stripTagsToPlain(fq.answer),
        });
      }
    }
    const qMatches = Array.from(
      plain.matchAll(
        /(?:^|[\n\r]|(?<=\s))(?<![\dA-Za-z])(?:\d+\.|Q\d+[:.])\s+([^?\n]{18,220}\?)\s*(?:Answer\s*[:.]\s*([\s\S]{4,360}?)(?=(?:[\n\r]+|\s+)(?<![\dA-Za-z])(?:\d+\.|Q\d+[:.])\s|$))?/gi
      )
    );
    for (const qm of qMatches.slice(0, 2)) {
      const rawPrompt = qm[1].trim();
      const promptWithMarks = /\(\s*\d+\s*marks?\s*\)/i.test(rawPrompt)
        ? rawPrompt
        : `${rawPrompt} (4 marks)`;
      const capturedAnswer = (qm[2] || "").replace(/\s+/g, " ").trim();
      sectionQuestions.push({
        strand: strandName,
        prompt: promptWithMarks,
        answer: capturedAnswer || `Refer to ${u.subStrandCode} ${u.title} key principles, formulas, and worked steps.`,
      });
    }
  }

  // Fallback structured competency items per unique strand if scarce
  const uniqueStrands = Array.from(
    new Map(
      substantive.map((u) => [u.strandCode, u.canonicalStrandTitle || `${u.strandCode} ${u.strandTitle}`])
    ).values()
  );
  if (sectionQuestions.length < Math.max(6, uniqueStrands.length * 2)) {
    uniqueStrands.forEach((st, idx) => {
      sectionQuestions.push({
        strand: st,
        prompt: `Explain two key principles from ${st} and apply them to a real-world Kenyan school, enterprise, or laboratory scenario. (6 marks)`,
        answer: `Award 2 marks for accurately stating each principle under ${st} (max 4 marks) and 2 marks for a valid, context-grounded Kenyan application.`,
      });
      sectionQuestions.push({
        strand: st,
        prompt: `Evaluate one common learner error or operational challenge encountered in ${st}, proposing an evidence-based solution. (4 marks)`,
        answer: `2 marks for diagnosing a genuine conceptual/operational pitfall in ${st}; 2 marks for a justified, practical solution or corrective control.`,
      });
      if (idx === 0 && substantive.length > 0) {
        sectionQuestions.push({
          strand: st,
          prompt: `Prepare a structured summary analysis integrating key quantitative steps or tables from ${grade} ${subject} (${st}). (10 marks)`,
          answer: `Award marks progressively: correct layout/headings (2), accurate core entries/substitutions (4), intermediate workings/postings (2), and final interpretation/totals in KSh or SI units (2).`,
        });
      }
    });
  }

  const dedupedQuestions = sectionQuestions.slice(0, 15);
  const questionsHtml = dedupedQuestions
    .map(
      (q, i) =>
        `<li><strong>Q${i + 1} [${q.strand}]:</strong> ${q.prompt}</li>`
    )
    .join("\n");
  const markingHtml = dedupedQuestions
    .map(
      (q, i) =>
        `<li><strong>Q${i + 1} Marking Points:</strong> ${q.answer}</li>`
    )
    .join("\n");

  return [
    `<h2>End-of-Book Complete Revision Examination</h2>`,
    `<p><strong>${grade} ${subject} — Comprehensive Assessment Covering All Strands</strong>. Answer all questions in Sections A, B, and C below before consulting the Complete Marking Scheme on the next page.</p>`,
    `<ol>${questionsHtml}</ol>`,
    `<h3>Complete Marking Scheme</h3>`,
    `<ol>${markingHtml}</ol>`,
  ].join("\n\n");
}

const GENERIC_HEADING_RX = /^(?:worked example|quick self-check|self-check|self-check answer key|answer key|marking scheme|key points?|common pitfalls?|common errors?|common misconceptions?|summary|end-of-strand summary|revision checklist|glossary|glossary of key terms|teacher lesson note|introduction|lesson map|safety|lab safety|units check|mixed practice questions|mixed exam questions|independent self-assessment checklist|practice questions?)\b/i;

function normalizeHeadingDedupeKey(plain: string): string {
  return String(plain || "")
    .toLowerCase()
    .replace(/[\u2013\u2014\-:.,;!?'"()[\]{}/\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Deduplicates repeated non-generic sub-strand/lesson headings (and their duplicate section body)
 * as well as identical long paragraphs (> 80 normalized chars) before building the full book DOCX.
 */
function deduplicateBookHtml(rawHtml: string): string {
  const html = String(rawHtml || "");
  if (!html.trim()) return html;

  const headingSplit = html.split(/(?=<h[1234]\b[^>]*>)/i);
  const seenHeadings = new Set<string>();
  const seenLongParagraphs = new Set<string>();
  let skipUntilLevel: number | null = null;
  const keptChunks: string[] = [];

  for (const chunk of headingSplit) {
    const hMatch = chunk.match(/^<h([1234])\b[^>]*>([\s\S]*?)<\/h\1>/i);
    if (hMatch) {
      const level = Number(hMatch[1]);
      if (level === 1) {
        skipUntilLevel = null;
      }
      const plainHeading = stripTagsToPlain(hMatch[2]);
      const strippedCodePrefix = plainHeading.replace(/^\d+(?:\.\d+)*\s*/, "").trim();
      const hasNumberedCode = /^\d+\.\d+(?:\.\d+)*\b/.test(plainHeading) || /^strand\s+\d+/i.test(plainHeading);
      const isGeneric = !hasNumberedCode && GENERIC_HEADING_RX.test(strippedCodePrefix || plainHeading);
      const normKey = normalizeHeadingDedupeKey(plainHeading);

      if (skipUntilLevel !== null && level > skipUntilLevel) {
        // Still inside duplicate skipped parent section
        continue;
      }
      skipUntilLevel = null;

      if (!isGeneric && normKey.length >= 4 && seenHeadings.has(normKey)) {
        skipUntilLevel = level;
        continue;
      }
      if (!isGeneric && normKey.length >= 4) {
        seenHeadings.add(normKey);
      }
    } else if (skipUntilLevel !== null) {
      continue;
    }

    // Deduplicate identical long paragraphs (> 80 normalized chars) & strip stray inline author bio lines
    const cleanedChunk = chunk.replace(/<p\b[^>]*>[\s\S]*?<\/p>/gi, (pHtml) => {
      const plainP = stripTagsToPlain(pHtml);
      if (/compiled and reviewed for\s+teacher\.co\.ke\s+by\s+fred\s+araptoo/i.test(plainP)) {
        return "";
      }
      const normP = plainP.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
      if (normP.length > 80) {
        if (seenLongParagraphs.has(normP)) {
          return "";
        }
        seenLongParagraphs.add(normP);
      }
      return pHtml;
    });

    keptChunks.push(cleanedChunk);
  }

  return keptChunks.join("").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Stitches all completed lessons/strands from a NotesGenerationJob into a SINGLE comprehensive
 * A4 Book .DOCX (100+ page book ready) with Preliminary Pages, Strand Page Breaks,
 * and an End-of-Book Complete Revision Examination + Separate Marking Scheme.
 */
export async function generateFullBookDocxBuffer(params: {
  job: NotesGenerationJob;
  units?: NotesGenerationUnitResult[];
  siteName?: string;
  designTheme?: string;
  selectedThemeOverride?: string;
  mode?: NotesOriginalityMode;
}): Promise<Buffer> {
  const { job } = params;
  const rawHierarchy: NotesCurriculumHierarchy = job.hierarchy || {
    resourceType: "Study Notes",
    schoolLevel: "Senior School (Grade 10-12)",
    grade: job.level || "Grade 11",
    subject: job.subject || "Curriculum Notes",
  };
  const hierarchy: NotesCurriculumHierarchy = {
    ...rawHierarchy,
    grade: stripStrayMonthNames(rawHierarchy.grade || "Grade 11") || "Grade 11",
    subject: stripStrayMonthNames(rawHierarchy.subject || "Curriculum Notes") || "Curriculum Notes",
  };
  const completedUnits = (params.units || job.results || [])
    .filter((u) => u.status === "done" && u.contentHtml)
    .sort((a, b) => (a.menuOrder ?? a.index) - (b.menuOrder ?? b.index));

  if (completedUnits.length === 0) {
    throw new Error("No completed lessons available to assemble complete Book .docx.");
  }

  // Filter out hub link-directory pages from full-book body if actual strand units exist
  const bodyUnits =
    completedUnits.some((u) => u.subStrandCode !== "0.0")
      ? completedUnits.filter((u) => u.subStrandCode !== "0.0")
      : completedUnits;

  const stitchedSections: string[] = [];
  let lastStrandCode = "";
  const allPlacements: any[] = [];
  const allFaqs: any[] = [];

  for (let i = 0; i < bodyUnits.length; i++) {
    const u = bodyUnits[i];
    const cleanStrand = u.canonicalStrandTitle || `${u.strandCode} ${u.strandTitle}`;
    let unitHtml = String(u.contentHtml || "").trim();
    // Strip trailing nav footers or duplicate editorial boxes/bio lines between units (we keep one clean final book bio)
    unitHtml = unitHtml
      .replace(/<aside\b[^>]*class=["'][^"']*eduauto-author-box[^"']*["'][^>]*>[\s\S]*?<\/aside>/gi, "")
      .replace(/<p\b[^>]*>[^<]*Compiled and reviewed for\s+Teacher\.co\.ke\s+by\s+Fred\s+ArapToo[\s\S]*?<\/p>/gi, "");

    if (u.strandCode && u.strandCode !== lastStrandCode) {
      const firstH2 = unitHtml.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i)?.[1] || "";
      const hasExplicitStrandWord = /^\s*STRAND\s+\d+/i.test(stripTagsToPlain(firstH2));
      if (!hasExplicitStrandWord) {
        stitchedSections.push(`<h2>STRAND ${cleanStrand}</h2>`);
      }
      lastStrandCode = u.strandCode;
    }

    stitchedSections.push(unitHtml);
    if (Array.isArray(u.mediaPlacements)) allPlacements.push(...u.mediaPlacements);
    if (Array.isArray(u.faqs)) allFaqs.push(...u.faqs);
  }

  // Deduplicate repeated non-generic sub-strand headings & long identical paragraphs across stitched units
  const deduplicatedBodyHtml = deduplicateBookHtml(stitchedSections.join("\n\n"));

  // Append End-of-Book Complete Revision Examination + Complete Marking Scheme + single canonical author bio
  const finalBookHtml = [
    deduplicatedBodyHtml,
    buildEndOfBookExamHtml({
      grade: hierarchy.grade,
      subject: hierarchy.subject,
      units: bodyUnits,
    }),
    `<p><em>Compiled and reviewed for Teacher.co.ke by Fred ArapToo, Lead Curriculum Editor, Teacher E-Solutions.</em></p>`,
  ].join("\n\n");

  const syntheticBookUnit: NotesGenerationUnitResult = {
    unitId: `book_${job.id}`,
    index: 0,
    strandCode: bodyUnits[0].strandCode || "1.0",
    strandTitle: "Complete Curriculum Textbook",
    canonicalStrandTitle: `${hierarchy.grade} ${hierarchy.subject} Complete Book`,
    subStrandCode: "1.0",
    title: `${hierarchy.grade} ${hierarchy.subject}: Complete Study Book (All Strands)`,
    slug: `${hierarchy.grade}-${hierarchy.subject}-complete-book`.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    status: "done",
    contentHtml: finalBookHtml,
    metaDescription: `Comprehensive KICD Competency-Based Curriculum textbook covering all strands in ${hierarchy.grade} ${hierarchy.subject}, complete with worked examples, visual diagrams, strand revision questions, and an end-of-book examination.`,
    mediaPlacements: allPlacements,
    faqs: allFaqs.slice(0, 8),
  };

  return await generateNotesDocxBuffer({
    unit: syntheticBookUnit,
    hierarchy,
    siteName: params.siteName || job.siteName || "Teacher.co.ke",
    selectedThemeOverride: params.selectedThemeOverride ?? params.designTheme ?? job.designTheme,
    mode: params.mode ?? job.originalityMode ?? "preserve",
    outputPackaging: "merge",
  });
}

/**
 * Final KICD QA & .DOCX Polish Pass: audits all units across the job for broken LaTeX,
 * literal escape sequences, UTF-8 mojibake, spacing/currency errors, and duplicate/orphaned
 * figures, then builds an A4 Word document with Title -> Heading 1 -> Heading 2 -> Heading 3 TOC structure.
 */
export async function polishCompletedBookDocxBuffer(params: {
  job: NotesGenerationJob;
  units?: NotesGenerationUnitResult[];
  siteName?: string;
  designTheme?: string;
  selectedThemeOverride?: string;
  mode?: NotesOriginalityMode;
}): Promise<{
  buffer: Buffer;
  qaStats: {
    unitsAudited: number;
    spacingAndLatexFixes: number;
    currencyFixes: number;
    openerFixes: number;
    duplicateFiguresRemoved: number;
    leakedTokensStripped: number;
    verifiedFigures: number;
  };
}> {
  const sourceUnits = (params.units || params.job.results || []).filter(
    (u) => u.status === "done" && u.contentHtml
  );
  let spacingAndLatexFixes = 0;
  let currencyFixes = 0;
  let openerFixes = 0;
  let duplicateFiguresRemoved = 0;
  let leakedTokensStripped = 0;
  let verifiedFigures = 0;

  const polishedUnits: NotesGenerationUnitResult[] = sourceUnits.map((u) => {
    const figCheck = verifyAndRepairFigurePlacementHtml(u.contentHtml || "");
    const qa = runAutomatedQaGate(figCheck.html);
    spacingAndLatexFixes += qa.spacingFixesCount;
    currencyFixes += qa.currencyFixesCount;
    openerFixes += qa.openerFixesCount;
    duplicateFiguresRemoved += figCheck.duplicateIdsRemoved;
    leakedTokensStripped += figCheck.leakedTokensStripped;
    verifiedFigures += figCheck.verifiedFigureCount;
    return {
      ...u,
      contentHtml: qa.cleanedHtml,
    };
  });

  const buffer = await generateFullBookDocxBuffer({
    job: params.job,
    units: polishedUnits,
    siteName: params.siteName,
    designTheme: params.designTheme,
    selectedThemeOverride: params.selectedThemeOverride,
    mode: params.mode,
  });

  return {
    buffer,
    qaStats: {
      unitsAudited: polishedUnits.length,
      spacingAndLatexFixes,
      currencyFixes,
      openerFixes,
      duplicateFiguresRemoved,
      leakedTokensStripped,
      verifiedFigures,
    },
  };
}
