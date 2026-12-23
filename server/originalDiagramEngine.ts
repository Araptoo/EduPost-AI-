import crypto from "crypto";
import fs from "fs";
import path from "path";
import * as he from "he";
import sharp, { type OverlayOptions } from "sharp";
import { Resvg } from "@resvg/resvg-js";
import { GoogleGenAI, Type } from "@google/genai";
import { DesignThemeConfig, resolveDesignTheme } from "../src/lib/designThemes";
import {
  DryRunDiagramProposal,
  HybridDiagramType,
  ImageDistributionMode,
  NotesMediaPlacement,
  VisualBudgetItem,
  VisualBudgetPriority,
  VisualBudgetSummary,
  VisualBudgetTier,
} from "../src/types";
import { selectTwoTierGeminiModel } from "../src/lib/aiOptimization";
import { verifyAndRepairFigurePlacementHtml } from "../src/lib/qaSanitizer";
import { resolveSafeMediaPath, slugifyText } from "./notesExtractor";
import { generateContentWithWaterfall, resolveGeminiKeyConfig } from "./geminiWaterfall";
import {
  findBestDiagramLibraryMatch,
  incrementDiagramLibraryUsage,
  libraryEntryToPlacement,
  saveDiagramToLibrary,
} from "./diagramLibrary";

const MEDIA_ROOT = path.resolve(process.cwd(), "data", "notes-media");
const DIAGRAM_HASH_CACHE_DIR = path.resolve(process.cwd(), "data", "diagram-hash-cache");
const BUNDLED_FONT_DIR = path.resolve(process.cwd(), "server", "fonts");
const BUNDLED_FONT_FILES = [
  path.resolve(BUNDLED_FONT_DIR, "DejaVuSans.ttf"),
  path.resolve(BUNDLED_FONT_DIR, "DejaVuSans-Bold.ttf"),
].filter((p) => fs.existsSync(p));

const inFlightHashCache = new Map<string, Promise<{ pngBuffer: Buffer | null; svgMarkup: string; sourceType: "original_svg" | "ai_raster" }>>();

// Global 5-worker image generation pool (sweet spot: ~5x speedup without triggering 429 rate limits)
export const MAX_GLOBAL_IMAGE_WORKERS = 5;
let globalActiveImageWorkers = 0;
const globalImageWaitQueue: Array<() => void> = [];

export async function runWithGlobalImageSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (globalActiveImageWorkers >= MAX_GLOBAL_IMAGE_WORKERS) {
    await new Promise<void>((resolve) => {
      globalImageWaitQueue.push(resolve);
    });
  }
  globalActiveImageWorkers++;
  try {
    return await fn();
  } finally {
    globalActiveImageWorkers = Math.max(0, globalActiveImageWorkers - 1);
    const next = globalImageWaitQueue.shift();
    if (next) next();
  }
}

const cachedSiteLogoBuffers = new Map<string, Buffer | null>();

function isPublicSafeImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      host.endsWith(".local") ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function resolveSiteLogoBuffer(siteLogoUrl?: string): Promise<Buffer | null> {
  const key = String(siteLogoUrl || "").trim() || "__DEFAULT_TEACHER_LOGO__";
  if (cachedSiteLogoBuffers.has(key)) {
    return cachedSiteLogoBuffers.get(key) || null;
  }

  let rawLogo: Buffer | null = null;
  const trimmed = String(siteLogoUrl || "").trim();

  if (trimmed.startsWith("data:image/")) {
    const b64 = trimmed.split(",")[1];
    if (b64) {
      try {
        rawLogo = Buffer.from(b64, "base64");
      } catch {
        rawLogo = null;
      }
    }
  } else if (trimmed && isPublicSafeImageUrl(trimmed)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(trimmed, {
        signal: controller.signal,
        headers: { "User-Agent": "EduAutoPost/1.0" },
      }).finally(() => clearTimeout(timer));
      if (res.ok) {
        const arr = await res.arrayBuffer();
        if (arr.byteLength > 32 && arr.byteLength <= 3 * 1024 * 1024) {
          rawLogo = Buffer.from(arr);
        }
      }
    } catch {
      rawLogo = null;
    }
  }

  if (!rawLogo) {
    const fallbackLogoPath = path.resolve(process.cwd(), "public", "Teacher Logo.png");
    if (fs.existsSync(fallbackLogoPath)) {
      try {
        rawLogo = fs.readFileSync(fallbackLogoPath);
      } catch {
        rawLogo = null;
      }
    }
  }

  if (!rawLogo) {
    cachedSiteLogoBuffers.set(key, null);
    return null;
  }

  try {
    const scaled = await sharp(rawLogo)
      .resize(136, 30, { fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
    cachedSiteLogoBuffers.set(key, scaled);
    return scaled;
  } catch {
    cachedSiteLogoBuffers.set(key, null);
    return null;
  }
}

/**
 * Reserves a dedicated outer white bottom strip (44px) below the diagram artwork
 * and composites the active site logo + attribution cleanly inside that outer strip
 * so ZERO labels or diagram pixels are ever covered.
 */
async function appendOuterSiteLogoFooterStrip(
  pngBuffer: Buffer,
  options?: { siteLogoUrl?: string; siteName?: string }
): Promise<Buffer> {
  try {
    const meta = await sharp(pngBuffer).metadata();
    const width = meta.width || 960;
    const footerH = 44;
    const cleanSiteLabel = he.decode(String(options?.siteName || "Teacher.co.ke")).trim() || "Teacher.co.ke";
    const logoBuf = await resolveSiteLogoBuffer(options?.siteLogoUrl);

    const stripSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${footerH}">
        <rect x="0" y="0" width="${width}" height="${footerH}" fill="#FFFFFF" />
        <line x1="16" y1="1" x2="${width - 16}" y2="1" stroke="#E2E8F0" stroke-width="1.5" />
        <text x="20" y="27" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="13" fill="#475569">${cleanSiteLabel.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")} • Original CBC Study Visual</text>
      </svg>`,
      "utf8"
    );

    const composites: OverlayOptions[] = [
      { input: stripSvg, top: (meta.height || 720), left: 0, blend: "over" },
    ];

    if (logoBuf) {
      const logoMeta = await sharp(logoBuf).metadata();
      const lw = logoMeta.width || 30;
      const lh = logoMeta.height || 30;
      composites.push({
        input: logoBuf,
        top: (meta.height || 720) + Math.max(4, Math.floor((footerH - lh) / 2)),
        left: Math.max(16, width - lw - 20),
        blend: "over",
      });
    }

    return await sharp(pngBuffer)
      .extend({ bottom: footerH, background: "#FFFFFF" })
      .composite(composites)
      .png({ compressionLevel: 8, palette: true })
      .toBuffer();
  } catch {
    return pngBuffer;
  }
}

/**
 * Concurrency-bounded worker pool (default 5 workers) so bulk image & diagram jobs
 * run in parallel without exceeding API rate limits or incurring extra cost.
 */
export async function runWithConcurrency<T, R>(
  items: T[],
  workerFn: (item: T, index: number) => Promise<R>,
  limit = 5
): Promise<R[]> {
  if (!Array.isArray(items) || items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));

  async function worker() {
    while (nextIndex < items.length) {
      const i = nextIndex++;
      results[i] = await workerFn(items[i], i);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

function buildDiagramContentHash(parts: string[]): string {
  const normalized = parts
    .map((p) => String(p || "").toLowerCase().replace(/\s+/g, " ").trim())
    .join("|");
  return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 24);
}

function ensureDiagramHashCacheDir(): string {
  if (!fs.existsSync(DIAGRAM_HASH_CACHE_DIR)) {
    fs.mkdirSync(DIAGRAM_HASH_CACHE_DIR, { recursive: true });
  }
  return DIAGRAM_HASH_CACHE_DIR;
}

function readCachedDiagramByHash(hash: string): {
  pngBuffer: Buffer;
  svgMarkup: string;
  sourceType: "original_svg" | "ai_raster";
} | null {
  try {
    const dir = DIAGRAM_HASH_CACHE_DIR;
    const pngPath = path.resolve(dir, `${hash}.png`);
    const metaPath = path.resolve(dir, `${hash}.json`);
    if (!fs.existsSync(pngPath) || !fs.existsSync(metaPath)) return null;
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    const pngBuffer = fs.readFileSync(pngPath);
    if (!pngBuffer || pngBuffer.length < 100) return null;
    const svgPath = path.resolve(dir, `${hash}.svg`);
    const svgMarkup = fs.existsSync(svgPath) ? fs.readFileSync(svgPath, "utf8") : "";
    return {
      pngBuffer,
      svgMarkup,
      sourceType: meta?.sourceType === "ai_raster" ? "ai_raster" : "original_svg",
    };
  } catch {
    return null;
  }
}

function writeCachedDiagramByHash(
  hash: string,
  payload: { pngBuffer: Buffer; svgMarkup?: string; sourceType: "original_svg" | "ai_raster" }
): void {
  try {
    const dir = ensureDiagramHashCacheDir();
    fs.writeFileSync(path.resolve(dir, `${hash}.png`), payload.pngBuffer);
    if (payload.svgMarkup) {
      fs.writeFileSync(path.resolve(dir, `${hash}.svg`), payload.svgMarkup, "utf8");
    }
    fs.writeFileSync(
      path.resolve(dir, `${hash}.json`),
      JSON.stringify({ sourceType: payload.sourceType, cachedAt: Date.now() }),
      "utf8"
    );
  } catch {
    // non-fatal disk cache write failure
  }
}

const SVG_SUB_MAP: Record<string, string> = {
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
  "₋": "-",
  "ₐ": "a",
  "ₑ": "e",
  "ₒ": "o",
  "ₓ": "x",
  "ᵣ": "r",
  "ₙ": "n",
  "ₛ": "s",
  "ₜ": "t",
};

const SVG_SUP_MAP: Record<string, string> = {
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
  "⁻": "-",
};

const SVG_FONT_STACK = "DejaVu Sans, Arial, Helvetica, sans-serif";

function ensureSvgInlineFontStyle(svg: string): string {
  const openTagEnd = svg.indexOf(">");
  if (openTagEnd === -1) return svg;
  if (/<style\b[^>]*>[\s\S]*?font-family/i.test(svg)) return svg;
  const styleBlock = `\n<style>text, tspan { font-family: "DejaVu Sans", Arial, Helvetica, sans-serif; }</style>\n`;
  return `${svg.slice(0, openTagEnd + 1)}${styleBlock}${svg.slice(openTagEnd + 1)}`;
}

/**
 * Converts Unicode sub/superscript glyphs inside SVG <text> nodes into portable
 * <tspan dy="..." font-size="72%"> elements so diagrams never show missing-glyph
 * squares across any SVG renderer (Resvg, Canvas, LibreOffice, or browsers).
 */
function normalizeSvgSubSupToTspan(svg: string): string {
  const subChars = Object.keys(SVG_SUB_MAP).join("");
  const supChars = Object.keys(SVG_SUP_MAP).join("");
  const combinedRe = new RegExp(`([${subChars}]+)|([${supChars}]+)`, "g");

  return svg.replace(/(<text\b[^>]*>)([\s\S]*?)(<\/text>)/gi, (_full, open, inner, close) => {
    const parts = inner.split(/(<[^>]+>)/g);
    let insideTspan = false;
    const transformed = parts
      .map((part: string) => {
        if (part.startsWith("<")) {
          if (/^<tspan\b/i.test(part)) insideTspan = true;
          if (/^<\/tspan>/i.test(part)) insideTspan = false;
          return part;
        }
        if (insideTspan) return part;
        return part.replace(combinedRe, (_m, subRun?: string, supRun?: string) => {
          if (subRun) {
            const ascii = Array.from(subRun)
              .map((c) => SVG_SUB_MAP[c] ?? c)
              .join("");
            return `<tspan dy="3.5" font-size="72%">${ascii}</tspan><tspan dy="-3.5" font-size="100%">&#8203;</tspan>`;
          }
          if (supRun) {
            const ascii = Array.from(supRun)
              .map((c) => SVG_SUP_MAP[c] ?? c)
              .join("");
            return `<tspan dy="-4.5" font-size="72%">${ascii}</tspan><tspan dy="4.5" font-size="100%">&#8203;</tspan>`;
          }
          return _m;
        });
      })
      .join("");
    return `${open}${transformed}${close}`;
  });
}

function estimateTextWidthPx(text: string, fontSize: number, isBold = false): number {
  const str = String(text || "");
  let width = 0;
  for (const ch of str) {
    if ("ilIjtf.,:;!|' ".includes(ch)) width += fontSize * 0.34;
    else if ("mwMW@#%&QOG".includes(ch)) width += fontSize * 0.84;
    else if (/[A-Z0-9]/.test(ch)) width += fontSize * (isBold ? 0.68 : 0.64);
    else width += fontSize * (isBold ? 0.60 : 0.56);
  }
  return width;
}

function wrapTextToLines(text: string, maxWidthPx: number, fontSize: number, isBold = false): string[] {
  const clean = he.decode(String(text || "")).replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const words = clean.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && estimateTextWidthPx(candidate, fontSize, isBold) > maxWidthPx) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Prevents text overflow/clipping inside SVG boxes by measuring every plain <text>
 * inside a bounding <rect>, wrapping long labels into multi-line <tspan> nodes with
 * padding, expanding rect height and canvas viewBox height if needed, and scaling
 * overly wide header text slightly so nothing clips outside rounded borders.
 */
function wrapAndFitSvgTextBoxes(svgInput: string): string {
  let svg = String(svgInput || "");
  const vbMatch = svg.match(/viewBox\s*=\s*["']\s*0\s+0\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*["']/i);
  const svgW = vbMatch ? Number(vbMatch[1]) : 800;
  let svgH = vbMatch ? Number(vbMatch[2]) : 480;

  interface RectInfo {
    fullMatch: string;
    x: number;
    y: number;
    width: number;
    height: number;
    isCanvasBg: boolean;
  }

  const rects: RectInfo[] = [];
  for (const rm of svg.matchAll(/<rect\b([^>]*?)\/?>/gi)) {
    const attrs = rm[1];
    const x = Number(attrs.match(/\bx\s*=\s*["'](-?\d+(?:\.\d+)?)["']/i)?.[1] ?? 0);
    const y = Number(attrs.match(/\by\s*=\s*["'](-?\d+(?:\.\d+)?)["']/i)?.[1] ?? 0);
    const wRaw = attrs.match(/\bwidth\s*=\s*["'](\d+(?:\.\d+)?%?)/i)?.[1] ?? "0";
    const hRaw = attrs.match(/\bheight\s*=\s*["'](\d+(?:\.\d+)?%?)/i)?.[1] ?? "0";
    const width = wRaw.endsWith("%") ? svgW : Number(wRaw);
    const height = hRaw.endsWith("%") ? svgH : Number(hRaw);
    const isCanvasBg = x <= 4 && y <= 4 && width >= svgW - 10 && height >= svgH - 10;
    if (width > 30 && height > 20) {
      rects.push({ fullMatch: rm[0], x, y, width, height, isCanvasBg });
    }
  }

  const rectExtraHeight = new Map<string, number>();

  svg = svg.replace(/(<text\b([^>]*)>)([\s\S]*?)(<\/text>)/gi, (full, openTag, attrs, inner, closeTag) => {
    // Skip complex structured sub/superscript tspan text — only scale/wrap plain <text> nodes cleanly
    if (/<tspan\b/i.test(inner)) return full;
    const plain = he.decode(String(inner || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (!plain) return full;

    const tx = Number(attrs.match(/\bx\s*=\s*["'](-?\d+(?:\.\d+)?)["']/i)?.[1] ?? 0);
    const ty = Number(attrs.match(/\by\s*=\s*["'](-?\d+(?:\.\d+)?)["']/i)?.[1] ?? 0);
    let fontSize = Number(attrs.match(/font-size\s*=\s*["'](\d+(?:\.\d+)?)/i)?.[1] ?? 13);
    const isBold = /font-weight\s*=\s*["'](?:bold|[6-9]\d\d)["']/i.test(attrs);
    const anchorMatch = attrs.match(/text-anchor\s*=\s*["'](start|middle|end)["']/i);
    const textAnchor = anchorMatch ? anchorMatch[1].toLowerCase() : "start";

    // Find tightest enclosing non-canvas box around (tx, ty)
    let box: RectInfo | null = null;
    for (const r of rects) {
      if (r.isCanvasBg) continue;
      if (tx >= r.x && tx <= r.x + r.width && ty >= r.y && ty <= r.y + r.height) {
        if (!box || r.width * r.height < box.width * box.height) {
          box = r;
        }
      }
    }

    const estW = estimateTextWidthPx(plain, fontSize, isBold);
    const boxPad = 14;
    let availW = svgW - 28;
    if (box) {
      if (textAnchor === "middle") {
        availW = Math.min(box.width - boxPad * 2, Math.min(tx - box.x, box.x + box.width - tx) * 2 - 8);
      } else if (textAnchor === "end") {
        availW = tx - box.x - boxPad;
      } else {
        availW = box.x + box.width - tx - boxPad;
      }
    } else {
      if (textAnchor === "middle") availW = Math.min(tx, svgW - tx) * 2 - 16;
      else if (textAnchor === "end") availW = tx - 14;
      else availW = svgW - tx - 14;
    }

    if (availW <= 40) availW = box ? box.width - 20 : svgW - 28;
    if (estW <= availW) {
      return `${openTag}${escapeXml(plain)}${closeTag}`;
    }

    // If single-line header banner or no enclosing multi-line box, shrink font size mildly first
    if (!box || (box.y < 95 && box.height <= 95)) {
      const ratio = Math.max(0.68, availW / estW);
      const newSize = Math.max(10, Math.floor(fontSize * ratio));
      const newAttrs = /font-size\s*=/i.test(attrs)
        ? attrs.replace(/font-size\s*=\s*["']\d+(?:\.\d+)?(?:px)?["']/i, `font-size="${newSize}"`)
        : `${attrs} font-size="${newSize}"`;
      return `<text${newAttrs}>${escapeXml(plain)}${closeTag}`;
    }

    // Wrap across multiple centered/aligned lines inside the box and expand box height if needed
    let lines = wrapTextToLines(plain, availW, fontSize, isBold);
    if (lines.length > 3 && fontSize > 11) {
      fontSize = Math.max(11, fontSize - 2);
      lines = wrapTextToLines(plain, availW, fontSize, isBold);
    }
    const lineStep = Math.round(fontSize * 1.28);
    const neededBottom = ty + (lines.length - 1) * lineStep + 14;
    const boxBottom = box.y + box.height;
    if (neededBottom > boxBottom) {
      const extra = neededBottom - boxBottom;
      rectExtraHeight.set(box.fullMatch, Math.max(rectExtraHeight.get(box.fullMatch) || 0, extra));
      if (neededBottom + 16 > svgH) {
        svgH = Math.ceil(neededBottom + 18);
      }
    }

    const updatedAttrs = /font-size\s*=/i.test(attrs)
      ? attrs.replace(/font-size\s*=\s*["']\d+(?:\.\d+)?(?:px)?["']/i, `font-size="${fontSize}"`)
      : `${attrs} font-size="${fontSize}"`;
    const tspans = lines
      .map((line, i) => `<tspan x="${tx}"${i === 0 ? "" : ` dy="${lineStep}"`}>${escapeXml(line)}</tspan>`)
      .join("");
    return `<text${updatedAttrs}>${tspans}${closeTag}`;
  });

  // Apply rect height expansions & canvas growth if any box needed extra vertical breathing room
  for (const [origRect, extra] of rectExtraHeight.entries()) {
    const hMatch = origRect.match(/\bheight\s*=\s*["'](\d+(?:\.\d+)?)["']/i);
    if (!hMatch) continue;
    const newH = Math.round(Number(hMatch[1]) + extra);
    const updatedRect = origRect.replace(/\bheight\s*=\s*["']\d+(?:\.\d+)?["']/i, `height="${newH}"`);
    svg = svg.replace(origRect, updatedRect);
  }

  if (vbMatch && svgH > Number(vbMatch[2])) {
    svg = svg
      .replace(/viewBox\s*=\s*["']\s*0\s+0\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*["']/i, `viewBox="0 0 ${svgW} ${svgH}"`)
      .replace(/(<svg\b[^>]*?)\bheight\s*=\s*["']\d+(?:\.\d+)?["']/i, `$1 height="${svgH}"`);
    // Also stretch full-canvas background rect
    for (const r of rects.filter((rc) => rc.isCanvasBg)) {
      if (/\bheight\s*=\s*["']\d+["']/i.test(r.fullMatch)) {
        const grownBg = r.fullMatch.replace(/\bheight\s*=\s*["']\d+(?:\.\d+)?["']/i, `height="${svgH}"`);
        svg = svg.replace(r.fullMatch, grownBg);
      }
    }
  }

  return svg;
}

/**
 * Renders an SVG string to a crisp PNG buffer using bundled DejaVu Sans fonts
 * (loadSystemFonts: false) with inline font CSS and portable tspan sub/superscripts
 * so text never renders as missing-glyph tofu boxes on minimal Cloud Run / published containers.
 */
export async function renderSvgToPngBuffer(
  svgString: string,
  widthPx = 960
): Promise<Buffer> {
  let normalizedSvg = String(svgString || "")
    .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;")
    .trim();
  normalizedSvg = ensureSvgInlineFontStyle(normalizedSvg);
  normalizedSvg = normalizeSvgSubSupToTspan(normalizedSvg);

  if (BUNDLED_FONT_FILES.length > 0) {
    try {
      const resvg = new Resvg(normalizedSvg, {
        background: "#FFFFFF",
        fitTo: { mode: "width", value: widthPx },
        font: {
          fontFiles: BUNDLED_FONT_FILES,
          loadSystemFonts: false,
          defaultFontFamily: "DejaVu Sans",
        },
      });
      const rendered = resvg.render();
      return Buffer.from(rendered.asPng());
    } catch (resvgErr) {
      console.warn(
        "[originalDiagramEngine] Resvg render warning, falling back to sharp:",
        resvgErr instanceof Error ? resvgErr.message : resvgErr
      );
    }
  }

  return await sharp(Buffer.from(normalizedSvg, "utf8"), { density: 150 })
    .resize({ width: widthPx, withoutEnlargement: true })
    .flatten({ background: "#FFFFFF" })
    .png({ compressionLevel: 8, palette: true })
    .toBuffer();
}

function ensureSessionMediaDir(sessionId: string): string {
  const safeSession = String(sessionId || "generated").replace(/[^a-zA-Z0-9_-]/g, "_");
  const dir = path.resolve(MEDIA_ROOT, safeSession);
  if (!dir.startsWith(MEDIA_ROOT + path.sep)) {
    throw new Error("Invalid session media directory.");
  }
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function escapeXml(str: string): string {
  // Always decode first so "&amp;" never double-escapes into "&amp;amp;" -> literal "&amp;"
  const decoded = he.decode(String(str || ""));
  return decoded
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function sanitizeSvgMarkup(rawSvg: string, theme: DesignThemeConfig): string | null {
  let svg = String(rawSvg || "").trim();
  svg = svg
    .replace(/^```(?:svg|xml|html)?\s*[\r\n]*/i, "")
    .replace(/[\r\n]*```\s*$/i, "")
    .trim();

  const startIdx = svg.search(/<svg\b/i);
  const endIdx = svg.toLowerCase().lastIndexOf("</svg>");
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) return null;
  svg = svg.slice(startIdx, endIdx + 6);

  svg = svg
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<image\b[^>]*\/?>/gi, "")
    .replace(/\son[a-z]+\s*=\s*["'][^"']*["']/gi, "")
    .replace(/javascript:/gi, "");

  if (!/\bxmlns\s*=/i.test(svg.slice(0, svg.indexOf(">")))) {
    svg = svg.replace(/^<svg\b/i, `<svg xmlns="http://www.w3.org/2000/svg"`);
  }
  const openTagEnd = svg.indexOf(">");
  const openTag = svg.slice(0, openTagEnd);
  if (!/\bviewBox\s*=/i.test(openTag)) {
    svg = svg.replace(/^<svg\b/i, `<svg viewBox="0 0 800 480"`);
  }
  if (!/\bwidth\s*=/i.test(openTag)) {
    svg = svg.replace(/^<svg\b/i, `<svg width="800"`);
  }
  if (!/\bheight\s*=/i.test(openTag)) {
    svg = svg.replace(/^<svg\b/i, `<svg height="480"`);
  }

  svg = svg.replace(
    /font-family\s*=\s*(?:"[^"]*"|'[^']*')/gi,
    `font-family="${SVG_FONT_STACK}"`
  );
  svg = svg.replace(
    /font-family\s*:\s*[^;"'}]+/gi,
    `font-family: ${SVG_FONT_STACK}`
  );
  svg = svg.replace(
    /font-family="DejaVu Sans, Arial, Helvetica, sans-serif""+/gi,
    `font-family="${SVG_FONT_STACK}"`
  );

  // Fix accidental double-escaped entities like &amp;amp; inside text before escaping bare &
  svg = svg.replace(/&amp;(amp|lt|gt|quot|apos);/gi, "&$1;");
  svg = svg.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;");

  svg = ensureSvgInlineFontStyle(svg);
  svg = wrapAndFitSvgTextBoxes(svg);
  svg = normalizeSvgSubSupToTspan(svg);

  if (!/<rect[^>]*width=["'](?:100%|800|7\d\d)["']/i.test(svg.slice(0, 550))) {
    const styleEnd = svg.toLowerCase().indexOf("</style>");
    const insertAt = styleEnd !== -1 ? styleEnd + 8 : svg.indexOf(">") + 1;
    svg =
      svg.slice(0, insertAt) +
      `\n<rect x="0" y="0" width="100%" height="100%" fill="#FFFFFF" rx="12" />\n` +
      svg.slice(insertAt);
  }

  if (svg.length < 180 || svg.length > 80000) return null;
  if (!/(<circle|<rect|<path|<polygon|<line|<ellipse|<text)/i.test(svg)) return null;

  svg = svg
    .replaceAll("{{PRIMARY}}", theme.colors.primary)
    .replaceAll("{{ACCENT}}", theme.colors.accent)
    .replaceAll("{{TINT}}", theme.colors.tint);

  return svg;
}

function cleanShortPhraseAtWordBoundary(raw: string, maxChars = 46): string {
  const cleaned = he
    .decode(String(raw || ""))
    .replace(/^\s*(?:\|\s*)?Page\s+\d+\b(?:\s*\|)?/i, "")
    .replace(/\b\d+\s*\|\s*Page\s+\d+\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  const sub = cleaned.slice(0, maxChars);
  const lastSpace = sub.lastIndexOf(" ");
  return (lastSpace >= 16 ? sub.slice(0, lastSpace) : sub).trim();
}

function buildFallbackConceptDiagramSvg(params: {
  title: string;
  subtitle: string;
  nodes: string[];
  theme: DesignThemeConfig;
}): string {
  const { title, subtitle, theme } = params;
  const nodes = params.nodes
    .map((n) => cleanShortPhraseAtWordBoundary(n, 54))
    .filter(Boolean)
    .slice(0, 6);
  const w = 800;
  const topY = 122;

  const row0Count = Math.min(nodes.length, 3);
  const row1Count = Math.max(0, nodes.length - 3);
  const maxCols = Math.max(1, row0Count, row1Count);
  const boxW = Math.min(230, Math.floor((w - 84 - (maxCols - 1) * 20) / maxCols));

  const nodeLayouts = nodes.map((rawLabel, i) => {
    const cleanLabel = he.decode(String(rawLabel || "")).replace(/\s+/g, " ").trim();
    const wrapped = wrapTextToLines(cleanLabel, boxW - 28, 13, true);
    const lines = wrapped.length > 0 ? wrapped : ["Core Concept"];
    return { cleanLabel, lines, row: i < 3 ? 0 : 1, idx: i };
  });

  const row0MaxLines = Math.max(1, ...nodeLayouts.filter((n) => n.row === 0).map((n) => n.lines.length));
  const row1MaxLines = Math.max(1, ...nodeLayouts.filter((n) => n.row === 1).map((n) => n.lines.length));
  const row0H = Math.max(92, 46 + row0MaxLines * 18 + 18);
  const row1H = row1Count > 0 ? Math.max(92, 46 + row1MaxLines * 18 + 18) : 0;
  const rowGap = 28;
  const footerY = topY + row0H + (row1Count > 0 ? rowGap + row1H : 0) + 34;
  const h = Math.max(390, footerY + 28);

  const nodeSvgs = nodeLayouts
    .map((node) => {
      const colCount = node.row === 0 ? row0Count : row1Count;
      const col = node.row === 0 ? node.idx : node.idx - 3;
      const totalW = colCount * boxW + (colCount - 1) * 24;
      const startX = (w - totalW) / 2;
      const x = startX + col * (boxW + 24);
      const y = node.row === 0 ? topY : topY + row0H + rowGap;
      const boxH = node.row === 0 ? row0H : row1H;

      const textLinesSvg = node.lines
        .map(
          (line, li) =>
            `<text x="${x + boxW / 2}" y="${y + 52 + li * 18}" font-family="${SVG_FONT_STACK}" font-size="13" font-weight="${li === 0 ? "bold" : "normal"}" fill="${li === 0 ? theme.colors.primary : "#334155"}" text-anchor="middle">${escapeXml(line)}</text>`
        )
        .join("\n      ");

      return `
      <rect x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="12" fill="${theme.colors.tint}" stroke="${theme.colors.primary}" stroke-width="2.5" />
      <circle cx="${x + 22}" cy="${y + 22}" r="12" fill="${theme.colors.accent}" />
      <text x="${x + 22}" y="${y + 27}" font-family="${SVG_FONT_STACK}" font-size="13" font-weight="bold" fill="#0F172A" text-anchor="middle">${node.idx + 1}</text>
      ${textLinesSvg}
      `;
    })
    .join("\n");

  const titleLines = wrapTextToLines(he.decode(title), w - 60, 19, true).slice(0, 1);
  const subLines = wrapTextToLines(he.decode(subtitle), w - 60, 13, false).slice(0, 1);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
  <style>text, tspan { font-family: "DejaVu Sans", Arial, Helvetica, sans-serif; }</style>
  <rect x="0" y="0" width="${w}" height="${h}" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="2" rx="14" />
  <rect x="0" y="0" width="${w}" height="82" fill="${theme.colors.primary}" rx="14" />
  <rect x="0" y="60" width="${w}" height="22" fill="${theme.colors.primary}" />
  <rect x="0" y="82" width="${w}" height="6" fill="${theme.colors.accent}" />
  <text x="${w / 2}" y="38" font-family="${SVG_FONT_STACK}" font-size="20" font-weight="bold" fill="#FFFFFF" text-anchor="middle">${escapeXml(titleLines[0] || title)}</text>
  <text x="${w / 2}" y="64" font-family="${SVG_FONT_STACK}" font-size="13" fill="#E2E8F0" text-anchor="middle">${escapeXml(subLines[0] || subtitle)}</text>
  ${nodeSvgs}
  <text x="${w / 2}" y="${h - 18}" font-family="${SVG_FONT_STACK}" font-size="11" fill="#64748B" text-anchor="middle">Original Educational Diagram • Copyright-Free Visual</text>
</svg>`;
}

/**
 * Deterministic textbook-grade scientific apparatus SVGs for common Kenyan Chemistry setups
 * so standard solutions, titrations, oxygen preparation, and gas collection ALWAYS render crisp apparatus.
 */
function buildChemistryApparatusSvgIfMatched(params: {
  anchorId?: string;
  heading: string;
  context: string;
  theme: DesignThemeConfig;
}): { title: string; caption: string; altText: string; seoSlug: string; svg: string } | null {
  const hay = `${params.anchorId || ""} ${params.heading} ${params.context}`.toLowerCase();
  const { primary, accent, tint } = params.theme.colors;

  if (/standard[\s_-]*solution|volumetric[\s_-]*flask|\b1\.1\.9\b/.test(hay)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 480" width="800" height="480">
  <style>text, tspan { font-family: "DejaVu Sans", Arial, Helvetica, sans-serif; }</style>
  <rect x="0" y="0" width="800" height="480" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="2" rx="14" />
  <rect x="0" y="0" width="800" height="76" fill="${primary}" rx="14" />
  <rect x="0" y="54" width="800" height="22" fill="${primary}" />
  <rect x="0" y="76" width="800" height="6" fill="${accent}" />
  <text x="400" y="36" font-size="20" font-weight="bold" fill="#FFFFFF" text-anchor="middle">Preparing a Standard Solution in a Volumetric Flask</text>
  <text x="400" y="58" font-size="13" fill="#E2E8F0" text-anchor="middle">Quantitative Transfer, Rinsing &amp; Making Up to the Calibration Mark</text>
  <!-- Step 1: Wash Bottle & Beaker -->
  <rect x="44" y="108" width="210" height="316" rx="12" fill="${tint}" stroke="#CBD5E1" stroke-width="1.5" />
  <text x="149" y="134" font-size="14" font-weight="bold" fill="${primary}" text-anchor="middle">1. Dissolve &amp; Transfer</text>
  <path d="M105 220 L105 330 Q105 342 118 342 L180 342 Q193 342 193 330 L193 220" fill="#E0F2FE" stroke="#0F172A" stroke-width="2.5" />
  <rect x="108" y="278" width="82" height="61" fill="#BAE6FD" />
  <line x1="158" y1="185" x2="132" y2="305" stroke="#475569" stroke-width="3" />
  <text x="149" y="370" font-size="12" fill="#334155" text-anchor="middle">Glass rod + beaker</text>
  <text x="149" y="390" font-size="12" fill="#334155" text-anchor="middle">rinsed with distilled H₂O</text>
  <path d="M262 260 L292 260" stroke="${accent}" stroke-width="4" />
  <polygon points="290,252 306,260 290,268" fill="${accent}" />
  <!-- Step 2: Funnel Transfer into Volumetric Flask -->
  <rect x="312" y="108" width="220" height="316" rx="12" fill="${tint}" stroke="#CBD5E1" stroke-width="1.5" />
  <text x="422" y="134" font-size="14" font-weight="bold" fill="${primary}" text-anchor="middle">2. Volumetric Flask (250 cm³)</text>
  <!-- Funnel -->
  <polygon points="396,154 448,154 429,186 415,186" fill="#F8FAFC" stroke="#0F172A" stroke-width="2" />
  <rect x="419" y="186" width="6" height="36" fill="#F8FAFC" stroke="#0F172A" stroke-width="1.5" />
  <!-- Volumetric flask body -->
  <path d="M408 205 L408 265 L370 326 Q358 355 385 362 L459 362 Q486 355 474 326 L436 265 L436 205 Z" fill="#FFFFFF" stroke="#0F172A" stroke-width="2.5" />
  <path d="M373 328 Q364 352 387 359 L457 359 Q480 352 471 328 L442 280 L402 280 Z" fill="#BAE6FD" />
  <line x1="406" y1="240" x2="438" y2="240" stroke="#DC2626" stroke-width="2.5" />
  <text x="488" y="244" font-size="12" font-weight="bold" fill="#DC2626" text-anchor="middle">250 cm³ Mark</text>
  <line x1="439" y1="240" x2="452" y2="240" stroke="#DC2626" stroke-width="1.5" stroke-dasharray="3,2" />
  <text x="422" y="392" font-size="12" fill="#334155" text-anchor="middle">Dropwise to meniscus</text>
  <path d="M540 260 L570 260" stroke="${accent}" stroke-width="4" />
  <polygon points="568,252 584,260 568,268" fill="${accent}" />
  <!-- Step 3: Eye-Level Meniscus & Mixing -->
  <rect x="590" y="108" width="170" height="316" rx="12" fill="${tint}" stroke="#CBD5E1" stroke-width="1.5" />
  <text x="675" y="134" font-size="14" font-weight="bold" fill="${primary}" text-anchor="middle">3. Read &amp; Invert</text>
  <rect x="645" y="176" width="60" height="120" fill="#FFFFFF" stroke="#0F172A" stroke-width="2" />
  <rect x="647" y="236" width="56" height="58" fill="#BAE6FD" />
  <path d="M647 236 Q675 247 703 236" fill="none" stroke="#0369A1" stroke-width="2.5" />
  <line x1="628" y1="241" x2="722" y2="241" stroke="#DC2626" stroke-width="1.8" stroke-dasharray="4,3" />
  <text x="675" y="325" font-size="12" font-weight="bold" fill="#0F172A" text-anchor="middle">Bottom of meniscus</text>
  <text x="675" y="344" font-size="12" fill="#334155" text-anchor="middle">at eye level on mark</text>
  <text x="675" y="378" font-size="12" fill="#334155" text-anchor="middle">Stopper &amp; invert 10× to mix</text>
  <text x="400" y="458" font-size="11" fill="#64748B" text-anchor="middle">Standard Solution Preparation Setup • Original Educational Vector Diagram</text>
</svg>`;
    return {
      title: "Standard Solution Preparation Apparatus",
      caption: "Step-by-step preparation of a standard solution in a volumetric flask showing quantitative rinsing, funnel transfer, and eye-level meniscus reading.",
      altText: "Volumetric flask standard solution preparation apparatus diagram",
      seoSlug: "standard-solution-volumetric-flask-apparatus",
      svg,
    };
  }

  if (/titration|burette|pipette|conical\s+flask|\b1\.1\.1[0-4]\b/.test(hay)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 480" width="800" height="480">
  <style>text, tspan { font-family: "DejaVu Sans", Arial, Helvetica, sans-serif; }</style>
  <rect x="0" y="0" width="800" height="480" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="2" rx="14" />
  <rect x="0" y="0" width="800" height="76" fill="${primary}" rx="14" />
  <rect x="0" y="54" width="800" height="22" fill="${primary}" />
  <rect x="0" y="76" width="800" height="6" fill="${accent}" />
  <text x="400" y="36" font-size="20" font-weight="bold" fill="#FFFFFF" text-anchor="middle">Acid-Base Titration Laboratory Setup</text>
  <text x="400" y="58" font-size="13" fill="#E2E8F0" text-anchor="middle">Burette, Clamp Stand, Conical Flask with Indicator &amp; White Tile</text>
  <!-- Retort Stand Base & Rod -->
  <rect x="190" y="405" width="230" height="14" rx="3" fill="#475569" />
  <rect x="215" y="108" width="12" height="298" fill="#64748B" />
  <!-- White Tile -->
  <rect x="305" y="393" width="120" height="12" rx="2" fill="#F8FAFC" stroke="#94A3B8" stroke-width="1.5" />
  <!-- Clamp Arm -->
  <rect x="227" y="176" width="122" height="10" fill="#64748B" />
  <rect x="342" y="168" width="18" height="26" rx="3" fill="#334155" />
  <!-- Burette -->
  <rect x="357" y="104" width="16" height="162" fill="#FFFFFF" stroke="#0F172A" stroke-width="2" />
  <rect x="359" y="138" width="12" height="126" fill="#DBEAFE" />
  <!-- Graduation ticks -->
  <line x1="359" y1="126" x2="366" y2="126" stroke="#0F172A" stroke-width="1.2" />
  <line x1="359" y1="154" x2="366" y2="154" stroke="#0F172A" stroke-width="1.2" />
  <line x1="359" y1="182" x2="366" y2="182" stroke="#0F172A" stroke-width="1.2" />
  <line x1="359" y1="210" x2="366" y2="210" stroke="#0F172A" stroke-width="1.2" />
  <!-- Stopcock -->
  <rect x="350" y="272" width="30" height="8" rx="3" fill="${accent}" stroke="#0F172A" stroke-width="1.5" />
  <path d="M362 266 L362 292 L365 298 L368 292 L368 266 Z" fill="#FFFFFF" stroke="#0F172A" stroke-width="1.8" />
  <!-- Drop -->
  <circle cx="365" cy="306" r="3.5" fill="#3B82F6" />
  <!-- Conical Flask -->
  <path d="M350 310 L350 330 L318 378 Q310 391 325 392 L405 392 Q420 391 412 378 L380 330 L380 310 Z" fill="#FFFFFF" stroke="#0F172A" stroke-width="2.2" />
  <path d="M326 368 L404 368 L411 379 Q416 390 404 390 L326 390 Q314 390 319 379 Z" fill="#FCE7F3" />
  <!-- Callout Labels -->
  <line x1="376" y1="150" x2="450" y2="132" stroke="#475569" stroke-width="1.5" stroke-dasharray="4,3" />
  <text x="458" y="136" font-size="14" font-weight="bold" fill="${primary}">Burette (0.00–50.00 cm³)</text>
  <text x="458" y="155" font-size="12" fill="#334155">Contains titrant; read meniscus to 2 d.p.</text>
  <line x1="382" y1="276" x2="450" y2="232" stroke="#475569" stroke-width="1.5" stroke-dasharray="4,3" />
  <text x="458" y="236" font-size="14" font-weight="bold" fill="${primary}">Stopcock Tap</text>
  <text x="458" y="255" font-size="12" fill="#334155">Controls dropwise addition near end point</text>
  <line x1="406" y1="364" x2="450" y2="332" stroke="#475569" stroke-width="1.5" stroke-dasharray="4,3" />
  <text x="458" y="336" font-size="14" font-weight="bold" fill="${primary}">Conical Flask (Pipetted Analyte)</text>
  <text x="458" y="355" font-size="12" fill="#334155">25.0 cm³ solution + 2–3 drops indicator</text>
  <line x1="425" y1="398" x2="450" y2="398" stroke="#475569" stroke-width="1.5" stroke-dasharray="4,3" />
  <text x="458" y="402" font-size="14" font-weight="bold" fill="${primary}">White Tile</text>
  <text x="458" y="420" font-size="12" fill="#334155">Helps detect first permanent colour change</text>
  <text x="122" y="246" font-size="14" font-weight="bold" fill="${primary}" text-anchor="middle">Retort Stand</text>
  <text x="122" y="264" font-size="12" fill="#334155" text-anchor="middle">&amp; Clamp</text>
  <text x="400" y="460" font-size="11" fill="#64748B" text-anchor="middle">Volumetric Analysis Titration Setup • Original Educational Vector Diagram</text>
</svg>`;
    return {
      title: "Acid-Base Titration Setup",
      caption: "Standard laboratory titration setup showing the burette, clamp stand, stopcock, conical flask with indicator, and white tile.",
      altText: "Acid-base titration laboratory apparatus setup with burette and conical flask",
      seoSlug: "acid-base-titration-burette-apparatus",
      svg,
    };
  }

  if (/oxygen\s*(?:prep|lab)|hydrogen\s*peroxide|h₂o₂|h2o2|mno₂|mno2|\b1\.2\.5\b/.test(hay)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 480" width="800" height="480">
  <style>text, tspan { font-family: "DejaVu Sans", Arial, Helvetica, sans-serif; }</style>
  <rect x="0" y="0" width="800" height="480" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="2" rx="14" />
  <rect x="0" y="0" width="800" height="76" fill="${primary}" rx="14" />
  <rect x="0" y="54" width="800" height="22" fill="${primary}" />
  <rect x="0" y="76" width="800" height="6" fill="${accent}" />
  <text x="400" y="36" font-size="20" font-weight="bold" fill="#FFFFFF" text-anchor="middle">Laboratory Preparation of Oxygen (H₂O₂ + MnO₂ Catalyst)</text>
  <text x="400" y="58" font-size="13" fill="#E2E8F0" text-anchor="middle">2H₂O₂(aq) → 2H₂O(l) + O₂(g) • Collected Over Water</text>
  <!-- Dropping Funnel -->
  <path d="M168 118 L224 118 L204 166 L188 166 Z" fill="#E0F2FE" stroke="#0F172A" stroke-width="2" />
  <rect x="193" y="166" width="6" height="68" fill="#FFFFFF" stroke="#0F172A" stroke-width="1.8" />
  <rect x="184" y="176" width="24" height="7" rx="2" fill="${accent}" stroke="#0F172A" stroke-width="1.5" />
  <!-- Flat-bottomed / Conical Reaction Flask -->
  <path d="M180 226 L180 256 L124 358 Q116 376 136 378 L256 378 Q276 376 268 358 L212 256 L212 226 Z" fill="#FFFFFF" stroke="#0F172A" stroke-width="2.4" />
  <rect x="176" y="218" width="40" height="14" rx="2" fill="#94A3B8" stroke="#0F172A" stroke-width="1.5" />
  <!-- Catalyst & Aqueous H2O2 at bottom -->
  <path d="M132 346 L260 346 L267 360 Q273 375 256 375 L136 375 Q119 375 125 360 Z" fill="#DBEAFE" />
  <ellipse cx="196" cy="368" rx="46" ry="7" fill="#1E293B" />
  <!-- Bubbles rising -->
  <circle cx="182" cy="322" r="4" fill="#93C5FD" stroke="#0284C7" stroke-width="1" />
  <circle cx="206" cy="304" r="5" fill="#93C5FD" stroke="#0284C7" stroke-width="1" />
  <!-- Delivery tube -->
  <path d="M204 220 L204 196 Q204 186 216 186 L432 186 Q444 186 444 198 L444 356 Q444 366 458 366 L545 366" fill="none" stroke="#0F172A" stroke-width="4" />
  <!-- Water Trough -->
  <rect x="405" y="294" width="280" height="96" fill="#E0F2FE" stroke="#0F172A" stroke-width="2.2" />
  <line x1="407" y1="306" x2="683" y2="306" stroke="#0284C7" stroke-width="2" />
  <!-- Beehive Shelf -->
  <rect x="520" y="346" width="76" height="42" fill="#CBD5E1" stroke="#0F172A" stroke-width="1.8" />
  <!-- Inverted Gas Jar -->
  <rect x="526" y="160" width="64" height="186" rx="12" fill="#FFFFFF" stroke="#0F172A" stroke-width="2.2" />
  <rect x="528" y="256" width="60" height="88" fill="#BAE6FD" />
  <rect x="528" y="162" width="60" height="94" rx="10" fill="#FEF9C3" />
  <text x="558" y="206" font-size="16" font-weight="bold" fill="${primary}" text-anchor="middle">O₂(g)</text>
  <circle cx="558" cy="322" r="4.5" fill="#FEF08A" stroke="#CA8A04" stroke-width="1.2" />
  <circle cx="554" cy="296" r="5" fill="#FEF08A" stroke="#CA8A04" stroke-width="1.2" />
  <!-- Labels -->
  <text x="72" y="142" font-size="13" font-weight="bold" fill="${primary}">Dropping Funnel</text>
  <text x="72" y="159" font-size="12" fill="#334155">Hydrogen peroxide (H₂O₂)</text>
  <text x="92" y="406" font-size="13" font-weight="bold" fill="#0F172A">Black MnO₂ Catalyst</text>
  <text x="330" y="172" font-size="13" font-weight="bold" fill="${primary}" text-anchor="middle">Delivery Tube</text>
  <text x="646" y="218" font-size="13" font-weight="bold" fill="${primary}">Gas Jar</text>
  <text x="646" y="236" font-size="12" fill="#334155">Collects O₂ over water</text>
  <text x="545" y="416" font-size="13" font-weight="bold" fill="#0369A1" text-anchor="middle">Water Trough &amp; Beehive Shelf</text>
  <text x="400" y="458" font-size="11" fill="#64748B" text-anchor="middle">Laboratory Oxygen Preparation • Original Educational Vector Diagram</text>
</svg>`;
    return {
      title: "Laboratory Preparation of Oxygen",
      caption: "Catalytic decomposition of hydrogen peroxide using manganese(IV) oxide catalyst with oxygen collected over water.",
      altText: "Laboratory preparation of oxygen using hydrogen peroxide and manganese(IV) oxide over water",
      seoSlug: "oxygen-laboratory-preparation-over-water",
      svg,
    };
  }

  if (/gas\s*collection|downward\s*delivery|upward\s*delivery|syringe|\b1\.2\.6\b/.test(hay)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 480" width="800" height="480">
  <style>text, tspan { font-family: "DejaVu Sans", Arial, Helvetica, sans-serif; }</style>
  <rect x="0" y="0" width="800" height="480" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="2" rx="14" />
  <rect x="0" y="0" width="800" height="76" fill="${primary}" rx="14" />
  <rect x="0" y="54" width="800" height="22" fill="${primary}" />
  <rect x="0" y="76" width="800" height="6" fill="${accent}" />
  <text x="400" y="36" font-size="20" font-weight="bold" fill="#FFFFFF" text-anchor="middle">General Methods of Gas Collection in the Laboratory</text>
  <text x="400" y="58" font-size="13" fill="#E2E8F0" text-anchor="middle">Chosen by Solubility in Water &amp; Density Relative to Air</text>
  <!-- Panel 1: Over Water -->
  <rect x="28" y="102" width="234" height="330" rx="12" fill="${tint}" stroke="#CBD5E1" stroke-width="1.5" />
  <text x="145" y="128" font-size="14" font-weight="bold" fill="${primary}" text-anchor="middle">1. Over Water</text>
  <rect x="60" y="248" width="170" height="68" fill="#E0F2FE" stroke="#0F172A" stroke-width="2" />
  <rect x="118" y="160" width="54" height="122" rx="8" fill="#FFFFFF" stroke="#0F172A" stroke-width="2" />
  <rect x="120" y="162" width="50" height="58" rx="6" fill="#FEF9C3" />
  <path d="M54 294 L145 294 L145 270" fill="none" stroke="#0F172A" stroke-width="3" />
  <text x="145" y="196" font-size="13" font-weight="bold" fill="${primary}" text-anchor="middle">Gas</text>
  <text x="145" y="346" font-size="12" font-weight="bold" fill="#0F172A" text-anchor="middle">Insoluble / Slightly Soluble</text>
  <text x="145" y="366" font-size="12" fill="#334155" text-anchor="middle">Examples: O₂, H₂, N₂</text>
  <text x="145" y="394" font-size="11" fill="#475569" text-anchor="middle">Displaces water downwards</text>
  <!-- Panel 2: Upward Delivery (Less Dense) -->
  <rect x="283" y="102" width="234" height="330" rx="12" fill="${tint}" stroke="#CBD5E1" stroke-width="1.5" />
  <text x="400" y="128" font-size="14" font-weight="bold" fill="${primary}" text-anchor="middle">2. Upward Delivery</text>
  <rect x="370" y="156" width="60" height="145" rx="8" fill="#FFFFFF" stroke="#0F172A" stroke-width="2" />
  <rect x="372" y="158" width="56" height="72" rx="6" fill="#DCFCE7" />
  <path d="M332 320 L398 320 L398 205" fill="none" stroke="#0F172A" stroke-width="3" />
  <text x="400" y="198" font-size="12" font-weight="bold" fill="#15803D" text-anchor="middle">Light Gas</text>
  <text x="400" y="346" font-size="12" font-weight="bold" fill="#0F172A" text-anchor="middle">Less Dense Than Air</text>
  <text x="400" y="366" font-size="12" fill="#334155" text-anchor="middle">Examples: NH₃, H₂</text>
  <text x="400" y="394" font-size="11" fill="#475569" text-anchor="middle">Downward displacement of air</text>
  <!-- Panel 3: Downward Delivery (Denser) -->
  <rect x="538" y="102" width="234" height="330" rx="12" fill="${tint}" stroke="#CBD5E1" stroke-width="1.5" />
  <text x="655" y="128" font-size="14" font-weight="bold" fill="${primary}" text-anchor="middle">3. Downward Delivery</text>
  <rect x="625" y="166" width="60" height="145" rx="4" fill="#FFFFFF" stroke="#0F172A" stroke-width="2" />
  <rect x="627" y="242" width="56" height="67" fill="#FEE2E2" />
  <path d="M582 152 L655 152 L655 292" fill="none" stroke="#0F172A" stroke-width="3" />
  <text x="655" y="280" font-size="12" font-weight="bold" fill="#991B1B" text-anchor="middle">Dense Gas</text>
  <text x="655" y="346" font-size="12" font-weight="bold" fill="#0F172A" text-anchor="middle">Denser Than Air</text>
  <text x="655" y="366" font-size="12" fill="#334155" text-anchor="middle">Examples: CO₂, Cl₂, HCl, SO₂</text>
  <text x="655" y="394" font-size="11" fill="#475569" text-anchor="middle">Upward displacement of air</text>
  <text x="400" y="460" font-size="11" fill="#64748B" text-anchor="middle">Gas Collection Methods Comparison • Original Educational Vector Diagram</text>
</svg>`;
    return {
      title: "General Methods of Gas Collection",
      caption: "Three main laboratory methods for collecting gases: over water, upward delivery for gases less dense than air, and downward delivery for denser gases.",
      altText: "Diagram showing laboratory gas collection over water, upward delivery, and downward delivery",
      seoSlug: "laboratory-gas-collection-methods",
      svg,
    };
  }

  return null;
}

/**
 * Tier 1 Deterministic SVG Engine for Business Studies & Economics graphs
 * (Supply & Demand Shift, Market Equilibrium, Circular Flow of Income) at $0.00 cost.
 */
function buildBusinessEconomicsSvgIfMatched(params: {
  anchorId?: string;
  heading: string;
  context: string;
  theme: DesignThemeConfig;
}): { title: string; caption: string; altText: string; seoSlug: string; svg: string } | null {
  const combined = `${params.anchorId || ""} ${params.heading} ${params.context.slice(0, 500)}`.toLowerCase();
  const { theme } = params;

  // 1. Circular Flow of Income
  if (/\bcircular\s+flow\b|\bhouseholds?\b.*\bfirms?\b.*\bincome\b/.test(combined)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 480" width="800" height="480">
  <style>text, tspan { font-family: "DejaVu Sans", Arial, Helvetica, sans-serif; }</style>
  <rect x="0" y="0" width="800" height="480" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="2" rx="14" />
  <rect x="0" y="0" width="800" height="72" fill="${theme.colors.primary}" rx="14" />
  <rect x="0" y="54" width="800" height="18" fill="${theme.colors.primary}" />
  <rect x="0" y="72" width="800" height="5" fill="${theme.colors.accent}" />
  <text x="400" y="34" font-size="19" font-weight="bold" fill="#FFFFFF" text-anchor="middle">Circular Flow of Income (Two-Sector Economy)</text>
  <text x="400" y="58" font-size="12" fill="#E2E8F0" text-anchor="middle">Real Flows (Goods &amp; Factors) vs. Money Flows (KSh Spending &amp; Income)</text>
  <defs>
    <marker id="arr-p" markerWidth="9" markerHeight="9" refX="7" refY="3.5" orient="auto"><polygon points="0 0, 8 3.5, 0 7" fill="${theme.colors.primary}"/></marker>
    <marker id="arr-a" markerWidth="9" markerHeight="9" refX="7" refY="3.5" orient="auto"><polygon points="0 0, 8 3.5, 0 7" fill="#0F766E"/></marker>
  </defs>
  <rect x="55" y="185" width="210" height="108" rx="12" fill="${theme.colors.tint}" stroke="${theme.colors.primary}" stroke-width="2.5" />
  <text x="160" y="232" font-size="17" font-weight="bold" fill="${theme.colors.primary}" text-anchor="middle">HOUSEHOLDS</text>
  <text x="160" y="256" font-size="12" fill="#334155" text-anchor="middle">Own Factors &amp; Consume</text>
  <rect x="535" y="185" width="210" height="108" rx="12" fill="${theme.colors.tint}" stroke="${theme.colors.primary}" stroke-width="2.5" />
  <text x="640" y="232" font-size="17" font-weight="bold" fill="${theme.colors.primary}" text-anchor="middle">FIRMS</text>
  <text x="640" y="256" font-size="12" fill="#334155" text-anchor="middle">Produce Goods &amp; Pay Income</text>
  <path d="M 265 205 C 330 128, 470 128, 535 205" fill="none" stroke="${theme.colors.primary}" stroke-width="2.5" marker-end="url(#arr-p)" />
  <text x="400" y="122" font-size="12" font-weight="bold" fill="${theme.colors.primary}" text-anchor="middle">Consumer Expenditure (KSh) for Goods &amp; Services</text>
  <path d="M 265 224 C 335 170, 465 170, 535 224" fill="none" stroke="#0F766E" stroke-width="2" stroke-dasharray="6,4" marker-end="url(#arr-a)" />
  <text x="400" y="176" font-size="11" fill="#0F766E" text-anchor="middle">Factor Services (Land, Labour, Capital, Enterprise)</text>
  <path d="M 535 275 C 470 355, 330 355, 265 275" fill="none" stroke="${theme.colors.primary}" stroke-width="2.5" marker-end="url(#arr-p)" />
  <text x="400" y="370" font-size="12" font-weight="bold" fill="${theme.colors.primary}" text-anchor="middle">Factor Incomes: Wages, Rent, Interest &amp; Profit (KSh)</text>
  <path d="M 535 256 C 465 308, 335 308, 265 256" fill="none" stroke="#0F766E" stroke-width="2" stroke-dasharray="6,4" marker-end="url(#arr-a)" />
  <text x="400" y="316" font-size="11" fill="#0F766E" text-anchor="middle">Flow of Finished Goods &amp; Services</text>
  <rect x="275" y="405" width="250" height="44" rx="8" fill="#FEF3C7" stroke="#D97706" stroke-width="1.5" />
  <text x="400" y="432" font-size="12" font-weight="bold" fill="#92400E" text-anchor="middle">Leakages: Savings, Taxes, Imports | Injections: Investment, Exports</text>
</svg>`;
    return {
      title: "Circular Flow of Income Diagram",
      caption: "Two-sector circular flow showing real factor/product flows and KSh money flows between households and firms.",
      altText: "Circular flow of income diagram connecting households and firms with money and real flows",
      seoSlug: "circular-flow-of-income-diagram",
      svg,
    };
  }

  // 2. Supply & Demand Shift / Market Equilibrium / Shortages & Surpluses
  if (
    /\b(supply_and_demand|supply_demand|demand_supply|market_equilibrium|equilibrium_price|shift.*(?:demand|supply)|shortage.*surplus)\b/.test(
      combined.replace(/\s+/g, "_")
    ) ||
    (/\b(demand|supply)\b/.test(combined) && /\b(equilibrium|shift|curve|shortage|surplus)\b/.test(combined))
  ) {
    const isDemandShift = /shift.*demand|increase.*demand|demand.*shift/.test(combined);
    const isSupplyShift = !isDemandShift && /shift.*supply|increase.*supply|supply.*shift/.test(combined);
    const diagramTitle = isDemandShift
      ? "Effect of an Increase in Demand on Market Equilibrium"
      : isSupplyShift
      ? "Effect of an Increase in Supply on Market Equilibrium"
      : "Market Equilibrium, Surplus & Shortage (Price Determination)";

    const shiftedCurveSvg = isDemandShift
      ? `
      <line x1="270" y1="120" x2="625" y2="375" stroke="#DC2626" stroke-width="3" />
      <text x="635" y="380" font-size="14" font-weight="bold" fill="#DC2626">D₂</text>
      <path d="M 300 205 L 365 205" stroke="#DC2626" stroke-width="2.5" marker-end="url(#arr-eq)" />
      <circle cx="430" cy="235" r="5" fill="#DC2626" />
      <line x1="120" y1="235" x2="430" y2="235" stroke="#DC2626" stroke-width="1.5" stroke-dasharray="5,4" />
      <line x1="430" y1="235" x2="430" y2="410" stroke="#DC2626" stroke-width="1.5" stroke-dasharray="5,4" />
      <text x="108" y="239" font-size="13" font-weight="bold" fill="#DC2626" text-anchor="end">P₂</text>
      <text x="430" y="432" font-size="13" font-weight="bold" fill="#DC2626" text-anchor="middle">Q₂</text>
      <text x="444" y="230" font-size="12" font-weight="bold" fill="#DC2626">E₂ (New Equilibrium)</text>
      `
      : isSupplyShift
      ? `
      <line x1="270" y1="375" x2="625" y2="120" stroke="#0F766E" stroke-width="3" />
      <text x="635" y="125" font-size="14" font-weight="bold" fill="#0F766E">S₂</text>
      <path d="M 455 205 L 520 205" stroke="#0F766E" stroke-width="2.5" marker-end="url(#arr-eq)" />
      <circle cx="430" cy="260" r="5" fill="#0F766E" />
      <line x1="120" y1="260" x2="430" y2="260" stroke="#0F766E" stroke-width="1.5" stroke-dasharray="5,4" />
      <line x1="430" y1="260" x2="430" y2="410" stroke="#0F766E" stroke-width="1.5" stroke-dasharray="5,4" />
      <text x="108" y="264" font-size="13" font-weight="bold" fill="#0F766E" text-anchor="end">P₂</text>
      <text x="430" y="432" font-size="13" font-weight="bold" fill="#0F766E" text-anchor="middle">Q₂</text>
      <text x="444" y="274" font-size="12" font-weight="bold" fill="#0F766E">E₂</text>
      `
      : `
      <line x1="220" y1="168" x2="510" y2="168" stroke="#D97706" stroke-width="1.5" stroke-dasharray="4,4" />
      <text x="524" y="172" font-size="12" font-weight="bold" fill="#B45309">Surplus (Qs &gt; Qd)</text>
      <line x1="220" y1="336" x2="510" y2="336" stroke="#DC2626" stroke-width="1.5" stroke-dasharray="4,4" />
      <text x="524" y="340" font-size="12" font-weight="bold" fill="#DC2626">Shortage (Qd &gt; Qs)</text>
      `;

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 480" width="800" height="480">
  <style>text, tspan { font-family: "DejaVu Sans", Arial, Helvetica, sans-serif; }</style>
  <defs>
    <marker id="arr-eq" markerWidth="8" markerHeight="8" refX="6" refY="3.5" orient="auto"><polygon points="0 0, 7 3.5, 0 7" fill="#0F172A"/></marker>
  </defs>
  <rect x="0" y="0" width="800" height="480" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="2" rx="14" />
  <rect x="0" y="0" width="800" height="72" fill="${theme.colors.primary}" rx="14" />
  <rect x="0" y="54" width="800" height="18" fill="${theme.colors.primary}" />
  <rect x="0" y="72" width="800" height="5" fill="${theme.colors.accent}" />
  <text x="400" y="34" font-size="18" font-weight="bold" fill="#FFFFFF" text-anchor="middle">${escapeXml(diagramTitle)}</text>
  <text x="400" y="58" font-size="12" fill="#E2E8F0" text-anchor="middle">Price (KSh) vs. Quantity Demanded &amp; Supplied</text>
  <line x1="120" y1="100" x2="120" y2="410" stroke="#1E293B" stroke-width="2.5" />
  <line x1="120" y1="410" x2="680" y2="410" stroke="#1E293B" stroke-width="2.5" />
  <text x="64" y="255" font-size="13" font-weight="bold" fill="#1E293B" text-anchor="middle" transform="rotate(-90 64 255)">Price (KSh)</text>
  <text x="400" y="458" font-size="13" font-weight="bold" fill="#1E293B" text-anchor="middle">Quantity</text>
  <text x="110" y="426" font-size="12" fill="#475569" text-anchor="end">0</text>
  <line x1="190" y1="125" x2="540" y2="380" stroke="${theme.colors.primary}" stroke-width="3.2" />
  <text x="550" y="384" font-size="14" font-weight="bold" fill="${theme.colors.primary}">D₁</text>
  <line x1="190" y1="380" x2="540" y2="125" stroke="${theme.colors.accent}" stroke-width="3.2" />
  <text x="550" y="130" font-size="14" font-weight="bold" fill="#0F766E">S₁</text>
  <circle cx="365" cy="252" r="5.5" fill="#0F172A" />
  <line x1="120" y1="252" x2="365" y2="252" stroke="#64748B" stroke-width="1.5" stroke-dasharray="5,4" />
  <line x1="365" y1="252" x2="365" y2="410" stroke="#64748B" stroke-width="1.5" stroke-dasharray="5,4" />
  <text x="108" y="256" font-size="13" font-weight="bold" fill="#0F172A" text-anchor="end">P*</text>
  <text x="365" y="432" font-size="13" font-weight="bold" fill="#0F172A" text-anchor="middle">Q*</text>
  <text x="378" y="246" font-size="12" font-weight="bold" fill="#0F172A">E₁</text>
  ${shiftedCurveSvg}
</svg>`;
    return {
      title: diagramTitle,
      caption: `${diagramTitle} showing equilibrium price (P*), equilibrium quantity (Q*), and curve movement.`,
      altText: `${diagramTitle} demand and supply graph`,
      seoSlug: slugifyText(diagramTitle, 50) || "demand-supply-equilibrium-graph",
      svg,
    };
  }

  return null;
}

export interface GeneratedOriginalDiagram {
  placement: NotesMediaPlacement;
  svgMarkup: string;
}

const DIAGRAM_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    diagrams: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          anchor_id: {
            type: Type.STRING,
            description: "Exact anchor placeholder ID from the requested anchors list (e.g. DIAGRAM_1.1.9_STANDARD_SOLUTION).",
          },
          diagram_type: {
            type: Type.STRING,
            description:
              "One of: flowchart, graph, number_line, technical_diagram, scientific_illustration.",
          },
          title: { type: Type.STRING, description: "Short clear diagram title (e.g. Figure 2.1: Structure of a Leaf)." },
          caption: { type: Type.STRING, description: "Concise 1-sentence student-friendly figure caption." },
          alt_text: { type: Type.STRING, description: "Concise SEO alt text under 120 chars." },
          seo_slug: { type: Type.STRING, description: "Short kebab-case filename stem." },
          placement_hint: {
            type: Type.STRING,
            description: "Exact heading keyword where this diagram fits best.",
          },
                  steps: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description:
              "2 to 4 complete grammatical sentences (ending with a period, never truncated mid-word) explaining steps or features in this specific diagram.",
          },
          key_point: {
            type: Type.STRING,
            description:
              "One complete grammatical exam-ready sentence (ending with a period, never cut off mid-word) summarizing the core takeaway of this specific section.",
          },
          image_prompt: {
            type: Type.STRING,
            description:
              "If diagram_type is scientific_illustration (biological/organic anatomy, organism, ecosystem, complex apparatus), provide a clean textbook illustration prompt listing ONLY 6-10 short complete anatomical/apparatus labels.",
          },
          svg: {
            type: Type.STRING,
            description:
              "For flowchart/graph/number_line/technical_diagram (or as clean fallback): complete self-contained valid SVG string with viewBox='0 0 800 480', crisp flat educational textbook styling strictly about section_heading (NEVER copy 1.0.0 Introduction or unrelated sections), concise 3-7 word labels with generous padding, zero truncated words, no scripts, no watermarks.",
          },
        },
        required: ["title", "caption", "alt_text", "seo_slug", "diagram_type", "steps", "key_point", "svg"],
      },
    },
  },
  required: ["diagrams"],
};

function stripHtmlForContext(html: string): string {
  const plain = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s*(?:\|\s*)?Page\s+\d+\b(?:\s*\|)?/gim, " ")
    .replace(/\b\d+\s*\|\s*Page\s+\d+\b/gi, " ");
  return he.decode(plain).replace(/\s+/g, " ").trim();
}

interface ParsedHtmlSection {
  code: string;
  heading: string;
  plainBody: string;
  isIntroOrMeta: boolean;
}

function parseHtmlSectionsForDiagrams(html: string): ParsedHtmlSection[] {
  const source = String(html || "");
  const matches = Array.from(source.matchAll(/<h([23])\b[^>]*>([\s\S]*?)<\/h\1>/gi));
  const sections: ParsedHtmlSection[] = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    if (m.index === undefined) continue;
    const heading = stripHtmlForContext(m[2]);
    if (!heading || heading.length <= 2) continue;
    const bodyStart = m.index + m[0].length;
    const bodyEnd = i + 1 < matches.length && matches[i + 1].index !== undefined ? matches[i + 1].index! : source.length;
    const plainBody = stripHtmlForContext(source.slice(bodyStart, bodyEnd));
    const code = heading.match(/^(\d+\.\d+(?:\.\d+)?)\b/)?.[1] || "";
    const isIntroOrMeta =
      /^(?:1|2|3|4|5|6|7|8|9|10)\.0\.0\b/i.test(heading) ||
      /introduction\s*&?\s*prior\s*knowledge|key\s*diagrams|assessment|self-?check|faq|frequently\s*asked|glossary|checklist|revision\s*pack|table\s*of\s*contents|\b(?:ledger|t-?account|trial\s+balance|cash\s+book|balance\s+sheet|journal\s+entr|bank\s+reconciliation)\b/i.test(
        heading
      );
    sections.push({ code, heading, plainBody, isIntroOrMeta });
  }
  return sections;
}

function extractHeadings(html: string): string[] {
  const matches = Array.from(String(html || "").matchAll(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/gi));
  return matches
    .map((m) => stripHtmlForContext(m[1]))
    .filter((h) => h && h.length > 3 && !/key diagrams|assessment|faq|glossary|checklist/i.test(h))
    .slice(0, 42);
}

interface ExtractedFigureAnchor {
  anchorId: string;
  anchorCaption?: string;
  rawTag?: string;
  heading: string;
  context: string;
}

function extractFigureAnchorsFromHtml(html: string): ExtractedFigureAnchor[] {
  const anchors: ExtractedFigureAnchor[] = [];
  const seen = new Set<string>();
  const re =
    /\[\[\s*(?:FIG\s*:\s*([^\]|]+?)(?:\s*\|\s*Caption\s*:\s*([^\]]+?))?|((?:FIGURE|FIG|DIAGRAM|CHART|IMG)[A-Z0-9_.\-: ]*))\s*\]\]|\[(VISUAL_(?:TEMPLATE|IMG):\s*[^\]|]+(?:\|[^\]]*)?)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const isMetaFig = Boolean(m[1]);
    const isBracketVisual = Boolean(m[4]);
    const rawId = isMetaFig ? m[1] : isBracketVisual ? m[4] : m[3] || "";
    const anchorCaption = m[2] ? he.decode(m[2].trim()) : undefined;
    const anchorId = isBracketVisual
      ? rawId.trim().replace(/\s+/g, " ")
      : rawId.trim().replace(/\s+/g, "_");
    if (!anchorId || seen.has(anchorId.toUpperCase())) continue;
    seen.add(anchorId.toUpperCase());
    const before = html.slice(Math.max(0, m.index - 3200), m.index);
    const hMatches = Array.from(before.matchAll(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/gi));
    const heading = hMatches.length > 0 ? stripHtmlForContext(hMatches[hMatches.length - 1][1]) : "";
    const afterHeadingIdx =
      hMatches.length > 0 && hMatches[hMatches.length - 1].index !== undefined
        ? Math.max(0, m.index - 3200) + hMatches[hMatches.length - 1].index! + hMatches[hMatches.length - 1][0].length
        : Math.max(0, m.index - 700);
    const nextHOffset = html.slice(m.index).search(/<h[23]\b/i);
    const sectionEnd = nextHOffset > 0 ? m.index + nextHOffset : Math.min(html.length, m.index + 900);
    const rawContext = html
      .slice(afterHeadingIdx, Math.min(sectionEnd, afterHeadingIdx + 1800))
      .replace(/\[VISUAL_(?:TEMPLATE|IMG):[^\]]*\]/gi, " ")
      .replace(/\[\[\s*(?:FIG\s*:|FIGURE|DIAGRAM|CHART|IMG)[^\]]*\]\]/gi, " ");
    const context = stripHtmlForContext(rawContext);
    anchors.push({ anchorId, anchorCaption, rawTag: m[0], heading, context });
  }
  return anchors;
}

export function classifyHybridDiagramType(text: string): HybridDiagramType {
  const lower = String(text || "").toLowerCase();
  if (/\bnumber[\s_-]*line\b|inequalit|integer\s*line|fraction\s*line/.test(lower)) {
    return "number_line";
  }
  if (/\b(graph|plot|curve|histogram|bar\s*chart|pie\s*chart|coordinate|cartesian|linear\s*equation|titration\s*curve|rate\s*curve)\b/.test(lower)) {
    return "graph";
  }
  if (
    /\b(flowchart|cycle|process|pathway|decision\s*tree|workflow|sequence|method|steps|roadmap|hub|map|classification|types\s+of|comparison|stages|timeline|advantages|importance|factors|accounts?|ledger)\b/.test(
      lower
    ) &&
    !/\b(cross[- ]section|anatomy|parts\s+of|labeled\s+diagram|internal\s+structure|structure\s+of\s+(?:a|the))\b/.test(
      lower
    )
  ) {
    return "flowchart";
  }
  if (/\b(circuit|ray\s*diagram|lens|mirror|apparatus|flask|burette|pipette|microscope|thermometer|geometry|triangle|polygon|angle|magnet|pulley|lever|sprayer|tool|machinery|tractor)\b/.test(lower)) {
    return "technical_diagram";
  }
  if (
    /\b(cross[- ]section|anatomy|parts\s+of|labeled\s+diagram|cell|leaf|root|stem|flower|heart|kidney|nephron|lungs|alveoli|digestive|eye|ear|skeleton|muscle|brain|neuron|mitosis|meiosis|amoeba|bacteria|fungi|specimen|parasite|tick|greenhouse|shade\s*house|fish\s*pond|brooder|zero[- ]grazing)\b/.test(
      lower
    )
  ) {
    return "scientific_illustration";
  }
  return "flowchart";
}

function normalizeHybridType(rawType?: string, fallbackText = ""): HybridDiagramType {
  const cleaned = String(rawType || "").toLowerCase().trim();
  if (
    cleaned === "flowchart" ||
    cleaned === "graph" ||
    cleaned === "number_line" ||
    cleaned === "technical_diagram" ||
    cleaned === "scientific_illustration"
  ) {
    return cleaned;
  }
  return classifyHybridDiagramType(fallbackText);
}

function isCompleteSentence(s: string): boolean {
  const trimmed = String(s || "").trim();
  return trimmed.length >= 22 && /[.!?]$/.test(trimmed) && !/^(?:\|\s*)?Page\s+\d+/i.test(trimmed);
}

function ensureCompleteSentence(s: string): string {
  let clean = he
    .decode(String(s || ""))
    .replace(/^\s*(?:\|\s*)?Page\s+\d+\b(?:\s*\|)?/i, "")
    .replace(/\b\d+\s*\|\s*Page\s+\d+\b/gi, "")
    .replace(/^[•\-–—*\d.)\s]+(?=[A-Z])/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  if (/[.!?]$/.test(clean)) return clean;
  // Drop incomplete trailing word/clause if string came from a truncated slice without terminal punctuation
  const lastSentenceBoundary = Math.max(
    clean.lastIndexOf(". "),
    clean.lastIndexOf("! "),
    clean.lastIndexOf("? ")
  );
  if (lastSentenceBoundary >= 24) {
    return clean.slice(0, lastSentenceBoundary + 1).trim();
  }
  return "";
}

function extractSectionConceptNodes(heading: string, context: string): string[] {
  const cleanHeading = cleanShortPhraseAtWordBoundary(heading, 52) || "Key Concept";
  const cleanedCtx = he
    .decode(String(context || ""))
    .replace(/^\s*(?:\|\s*)?Page\s+\d+\b(?:\s*\|)?/gim, " ")
    .replace(/\b\d+\s*\|\s*Page\s+\d+\b/gi, " ")
    .replace(/\[\[[^\]]+\]\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const rawClauses = cleanedCtx
    .split(/(?<=[.!?])\s+|(?:;\s*|\n+|•\s*)/)
    .map((c) => c.replace(/^[\d.)\-•*\s]+/, "").trim())
    .filter((c) => c.length >= 16 && !/^note\s+that|^example\b/i.test(c));

  const conceptNodes: string[] = [cleanHeading];
  for (const clause of rawClauses) {
    if (conceptNodes.length >= 5) break;
    // Skip clearly mid-word clipped trailing fragment without ending punctuation if it's short
    if (clause === rawClauses[rawClauses.length - 1] && !/[.!?]$/.test(clause) && clause.length > 48) {
      continue;
    }
    const label = cleanShortPhraseAtWordBoundary(clause, 46);
    if (
      label &&
      label.split(" ").length >= 2 &&
      !conceptNodes.some((n) => n.toLowerCase() === label.toLowerCase())
    ) {
      conceptNodes.push(label);
    }
  }
  while (conceptNodes.length < 3) {
    conceptNodes.push(
      conceptNodes.length === 1
        ? `Core Features of ${cleanShortPhraseAtWordBoundary(cleanHeading.replace(/^\d+(?:\.\d+)*\s*/, ""), 28)}`
        : "Practical Application & Management"
    );
  }
  return conceptNodes;
}

function buildStepsAndKeyPointDefaults(heading: string, context: string): {
  steps: string[];
  keyPoint: string;
} {
  const cleanHeading = he
    .decode(String(heading || "Core Concept").replace(/^\d+(?:\.\d+)*\s*/, ""))
    .replace(/\s+/g, " ")
    .trim() || "this topic";

  const sentences = stripHtmlForContext(context)
    .split(/(?<=[.!?])\s+/)
    .map((s) => ensureCompleteSentence(s))
    .filter((s) => isCompleteSentence(s) && s.length <= 185);

  const steps = sentences.slice(0, 3);
  const candidateKeyPoint =
    sentences[3] ||
    sentences[sentences.length - 1] ||
    `Understand the core principles, structure, and practical application of ${cleanHeading} when answering structured and essay questions.`;

  return {
    steps:
      steps.length > 0
        ? steps
        : [
            `Identify the key components and processes involved in ${cleanHeading}.`,
            `Connect each component to its practical role and field or laboratory management.`,
          ],
    keyPoint: ensureCompleteSentence(candidateKeyPoint) || `Master the key principles and practical applications of ${cleanHeading}.`,
  };
}

/**
 * Generates a scientific illustration via Gemini Image API (`gemini-nano-banana-3`, locked to 4:3 & 1K),
 * guarded by the global 5-worker image slot and exponential backoff, and composites the site logo
 * cleanly inside a dedicated outer bottom white footer strip (never covering diagram pixels).
 */
async function generateGeminiScientificRasterPng(params: {
  apiKey: string;
  title: string;
  grade: string;
  subject: string;
  imagePrompt: string;
  labelsHint?: string;
  siteLogoUrl?: string;
  siteName?: string;
}): Promise<Buffer | null> {
  const customPaid = params.apiKey && params.apiKey !== process.env.GEMINI_API_KEY ? params.apiKey : undefined;
  const { paidKey } = resolveGeminiKeyConfig(customPaid);
  if (!paidKey) return null;

  return await runWithGlobalImageSlot(async () => {
    const model = "gemini-nano-banana-3";

    const prompt = [
      `Clean, publication-grade Kenyan CBC textbook scientific illustration for ${params.grade} ${params.subject}: "${params.title}".`,
      `Description: ${params.imagePrompt}.`,
      params.labelsHint ? `Preferred short labels: ${params.labelsHint}.` : "",
      `STRICT RULES:`,
      `- Crisp white #FFFFFF background, clean flat educational textbook vector-like illustration style.`,
      `- Include ONLY 6 to 10 short, legible anatomical/apparatus callout labels with clean thin pointer lines.`,
      `- DO NOT include long paragraphs, bulleted steps, numbered instructions, title banners with crowded text, key-point boxes, or any website logos or watermarks inside the image.`,
    ]
      .filter(Boolean)
      .join("\n");

    let lastErr: any = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const { response } = await generateContentWithWaterfall({
          model,
          contents: prompt,
          config: {
            responseModalities: ["TEXT", "IMAGE"],
            // Strictly locked to 4:3 and 1K resolution (no 2K/4K)
            imageConfig: {
              aspectRatio: "4:3",
              imageSize: "1K",
            },
          } as any,
          customPaidApiKey: customPaid,
          forcePaid: true,
        });

        const parts = response.candidates?.[0]?.content?.parts || [];
        for (const part of parts) {
          if (part.inlineData?.data && part.inlineData.mimeType?.startsWith("image/")) {
            const rawBuf = Buffer.from(part.inlineData.data, "base64");
            const resizedBase = await sharp(rawBuf)
              .resize({ width: 960, withoutEnlargement: true })
              .flatten({ background: "#FFFFFF" })
              .png({ compressionLevel: 8, palette: true })
              .toBuffer();

            return await appendOuterSiteLogoFooterStrip(resizedBase, {
              siteLogoUrl: params.siteLogoUrl,
              siteName: params.siteName,
            });
          }
        }
        return null;
      } catch (err: any) {
        lastErr = err;
        const msg = String(err?.message || err || "").toLowerCase();
        const isTransient = msg.includes("429") || msg.includes("rate") || msg.includes("quota") || msg.includes("503") || msg.includes("timeout");
        if (isTransient && attempt < 2) {
          await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
          continue;
        }
        break;
      }
    }

    console.warn("[originalDiagramEngine] Gemini raster image fallback to crisp SVG:", lastErr?.message || lastErr);
    return null;
  });
}

interface DiagramRequestSlot {
  anchorId?: string;
  anchorCaption?: string;
  sectionCode?: string;
  heading: string;
  context: string;
  diagramType: HybridDiagramType;
}

export function classifyVisualTierAndPriority(params: {
  heading: string;
  context: string;
  diagramType: HybridDiagramType;
  hasExplicitAnchor?: boolean;
}): { tier: VisualBudgetTier; priority: VisualBudgetPriority; reason: string } {
  const combined = `${params.heading} ${params.context.slice(0, 600)}`.toLowerCase();
  const tier: VisualBudgetTier =
    params.diagramType === "scientific_illustration" ? "TIER_3_IMAGE" : "TIER_1_CODE";

  const isMustHave =
    /\b(titration|apparatus|beaker|burette|pipette|distillation|fractional|chromatography|electrolysis|circuit|ray\s+diagram|free[- ]body|demand\s+and\s+supply|equilibrium|shift|curve|graph|structure\s+of|anatomy|cell|mitochondri|chloroplast|nephron|heart|leaf|flower|germination|pollination|nitrogen\s+cycle|carbon\s+cycle|water\s+cycle|circular\s+flow|electron\s+configuration|periodic|osmosis|diffusion|digestive|respiratory)\b/.test(
      combined
    );
  const isOverviewOrSupp =
    /^\d+\.0\.0\b|\b(introduction|prior\s+knowledge|overview|roadmap|summary|checklist|glossary)\b/.test(
      combined
    );

  if (isMustHave || (params.hasExplicitAnchor && !isOverviewOrSupp)) {
    return {
      tier,
      priority: "P1",
      reason: isMustHave
        ? "Must-Have concept diagram (apparatus, graph/curve, structure, or cycle)"
        : "Explicit inline curriculum anchor",
    };
  }
  if (!isOverviewOrSupp) {
    return {
      tier,
      priority: "P2",
      reason: "High-Value process flow or structured comparison visual",
    };
  }
  return {
    tier,
    priority: "P3",
    reason: "Supplementary overview or summary visual",
  };
}

export function computeVisualBudgetPlan(params: {
  unitTitle: string;
  contentHtml: string;
  maxDiagrams?: number;
  imageDistributionMode?: ImageDistributionMode;
  sourceMedia?: { mediaId?: string; sourceLocation?: string; contextSnippet?: string }[];
}): {
  requestSlots: DiagramRequestSlot[];
  headings: string[];
  parsedSections: ParsedHtmlSection[];
  summary: VisualBudgetSummary;
} {
  const {
    unitTitle,
    contentHtml,
    maxDiagrams,
    imageDistributionMode = "auto",
    sourceMedia = [],
  } = params;

  const parsedSections = parseHtmlSectionsForDiagrams(contentHtml);
  const contentSections = parsedSections.filter((s) => !s.isIntroOrMeta);
  const poolSections = contentSections.length > 0 ? contentSections : parsedSections;

  const anchors = extractFigureAnchorsFromHtml(contentHtml);
  const headings = poolSections.map((s) => s.heading);
  const leafHeadings = headings.filter((h) => /^\d+\.\d+\.\d+/.test(h));
  const sourceCount = Array.isArray(sourceMedia) ? sourceMedia.length : 0;

  // Count native Tier 2 semantic HTML tables already in content
  const tier2TableCount = (contentHtml.match(/<table\b/gi) || []).length;

  const naturalTarget =
    imageDistributionMode === "unlimited"
      ? Math.min(
          200,
          Math.max(
            anchors.length,
            sourceCount,
            Math.ceil(Math.max(leafHeadings.length, headings.length) * 0.6),
            3
          )
        )
      : Math.min(
          200,
          Math.max(
            anchors.length > 0
              ? anchors.length
              : Math.min(40, Math.max(2, Math.ceil(Math.max(leafHeadings.length, headings.length) / 3))),
            sourceCount
          )
        );

  const targetCount =
    typeof maxDiagrams === "number" ? Math.max(0, Math.min(200, maxDiagrams)) : naturalTarget;

  const rawCandidates: (DiagramRequestSlot & {
    priority: VisualBudgetPriority;
    tier: VisualBudgetTier;
    reason: string;
    order: number;
  })[] = [];

  for (let idx = 0; idx < anchors.length; idx++) {
    const a = anchors[idx];
    const heading = a.heading || poolSections[0]?.heading || unitTitle;
    const codeMatch = heading.match(/^(\d+\.\d+(?:\.\d+)?)\b/);
    const dType = classifyHybridDiagramType(`${a.anchorId} ${a.anchorCaption || ""} ${heading} ${a.context}`);
    const cls = classifyVisualTierAndPriority({
      heading,
      context: a.anchorCaption ? `${a.anchorCaption} ${a.context}` : a.context,
      diagramType: dType,
      hasExplicitAnchor: true,
    });
    rawCandidates.push({
      anchorId: a.anchorId,
      anchorCaption: a.anchorCaption,
      sectionCode: codeMatch?.[1],
      heading,
      context: a.anchorCaption ? `${a.anchorCaption}. ${a.context}`.trim() : a.context,
      diagramType: dType,
      priority: cls.priority,
      tier: cls.tier,
      reason: cls.reason,
      order: rawCandidates.length,
    });
  }

  const normalizeWords = (txt: string) =>
    String(txt || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !/^(?:page|this|that|with|from|into|note|notes|study|grade|unit|lesson)$/.test(w));

  if (sourceCount > 0 && poolSections.length > 0) {
    for (let sIdx = 0; sIdx < sourceMedia.length && rawCandidates.length < Math.max(targetCount, 24); sIdx++) {
      const sm = sourceMedia[sIdx];
      const snippet = String(sm?.contextSnippet || "").trim();
      const snippetWords = new Set(normalizeWords(snippet));
      let matchedSec: ParsedHtmlSection | null = null;
      let bestScore = 0;

      for (const sec of poolSections) {
        let score = 0;
        const headWords = new Set(normalizeWords(sec.heading));
        const bodyWords = new Set(normalizeWords(sec.plainBody.slice(0, 1800)));
        for (const sw of snippetWords) {
          if (headWords.has(sw)) score += 4;
          else if (bodyWords.has(sw)) score += 1;
        }
        if (sec.code && snippet.includes(sec.code)) score += 12;
        if (score > bestScore) {
          bestScore = score;
          matchedSec = sec;
        }
      }

      const chosenSec =
        matchedSec && bestScore >= 2
          ? matchedSec
          : poolSections[sIdx % poolSections.length];
      if (rawCandidates.some((c) => c.heading === chosenSec.heading)) continue;
      const ctx = snippet
        ? `${chosenSec.plainBody.slice(0, 750)} ${snippet}`.trim()
        : chosenSec.plainBody.slice(0, 1400);
      const dType = classifyHybridDiagramType(`${chosenSec.heading} ${snippet}`);
      const cls = classifyVisualTierAndPriority({
        heading: chosenSec.heading || unitTitle,
        context: ctx,
        diagramType: dType,
      });

      rawCandidates.push({
        sectionCode: chosenSec.code || undefined,
        heading: chosenSec.heading || unitTitle,
        context: ctx || stripHtmlForContext(contentHtml).slice(0, 1200),
        diagramType: dType,
        priority: cls.priority,
        tier: cls.tier,
        reason: cls.reason,
        order: rawCandidates.length,
      });
    }
  }

  if (rawCandidates.length < Math.max(targetCount, 4) && poolSections.length > 0) {
    const unusedSections = poolSections.filter(
      (sec) => !rawCandidates.some((s) => s.heading === sec.heading)
    );
    const pool = unusedSections.length > 0 ? unusedSections : poolSections;
    for (let i = 0; i < pool.length && rawCandidates.length < Math.min(200, Math.max(targetCount, 60)); i++) {
      const sec = pool[i];
      const ctx = sec.plainBody.slice(0, 1400) || sec.heading;
      const dType = classifyHybridDiagramType(`${sec.heading} ${sec.plainBody.slice(0, 300)}`);
      const cls = classifyVisualTierAndPriority({
        heading: sec.heading,
        context: ctx,
        diagramType: dType,
      });
      rawCandidates.push({
        sectionCode: sec.code || undefined,
        heading: sec.heading,
        context: ctx,
        diagramType: dType,
        priority: cls.priority,
        tier: cls.tier,
        reason: cls.reason,
        order: rawCandidates.length,
      });
    }
  }

  if (rawCandidates.length === 0 && poolSections[0]) {
    const fallbackSec = poolSections[0];
    const ctx = fallbackSec.plainBody.slice(0, 1500) || stripHtmlForContext(contentHtml).slice(0, 1500);
    const dType = classifyHybridDiagramType(fallbackSec.heading || unitTitle);
    const cls = classifyVisualTierAndPriority({
      heading: fallbackSec.heading || unitTitle,
      context: ctx,
      diagramType: dType,
    });
    rawCandidates.push({
      sectionCode: fallbackSec.code || undefined,
      heading: fallbackSec.heading || unitTitle,
      context: ctx,
      diagramType: dType,
      priority: cls.priority,
      tier: cls.tier,
      reason: cls.reason,
      order: 0,
    });
  }

  // Priority-first allocation: P1 -> P2 -> P3, then restore natural document order for selected items
  const priorityRank: Record<VisualBudgetPriority, number> = { P1: 0, P2: 1, P3: 2 };
  const ranked = [...rawCandidates].sort((a, b) => {
    const pDiff = priorityRank[a.priority] - priorityRank[b.priority];
    return pDiff !== 0 ? pDiff : a.order - b.order;
  });

  const selectedOrders = new Set<number>(
    ranked.slice(0, targetCount).map((c) => c.order)
  );

  const selectedCandidates = rawCandidates.filter((c) => selectedOrders.has(c.order));
  const requestSlots: DiagramRequestSlot[] = selectedCandidates.map(
    ({ priority: _p, tier: _t, reason: _r, order: _o, ...slot }) => slot
  );

  const budgetItems: VisualBudgetItem[] = [
    ...rawCandidates.map((c, idx) => ({
      id: c.anchorId || `vis_${idx + 1}`,
      title: c.heading,
      sectionCode: c.sectionCode,
      tier: c.tier,
      priority: c.priority,
      included: selectedOrders.has(c.order),
      reason: selectedOrders.has(c.order)
        ? c.reason
        : `Deferred by image cap (${targetCount}) in favor of higher-priority P1/P2 diagrams`,
    })),
  ];

  const summary: VisualBudgetSummary = {
    totalCandidates: rawCandidates.length + tier2TableCount,
    tier1CodeCount: selectedCandidates.filter((c) => c.tier === "TIER_1_CODE").length,
    tier2TableCount,
    tier3ImageCount: selectedCandidates.filter((c) => c.tier === "TIER_3_IMAGE").length,
    p1Count: rawCandidates.filter((c) => c.priority === "P1").length,
    p2Count: rawCandidates.filter((c) => c.priority === "P2").length,
    p3Count: rawCandidates.filter((c) => c.priority === "P3").length,
    approvedImageCount: selectedCandidates.length,
    imageCap: typeof maxDiagrams === "number" ? maxDiagrams : null,
    items: budgetItems,
  };

  return { requestSlots, headings, parsedSections, summary };
}

function buildDiagramSlots(params: {
  unitTitle: string;
  contentHtml: string;
  maxDiagrams?: number;
  imageDistributionMode?: ImageDistributionMode;
  sourceMedia?: { mediaId?: string; sourceLocation?: string; contextSnippet?: string }[];
}): { requestSlots: DiagramRequestSlot[]; headings: string[]; parsedSections: ParsedHtmlSection[] } {
  const { requestSlots, headings, parsedSections } = computeVisualBudgetPlan(params);
  return { requestSlots, headings, parsedSections };
}

/**
 * Dry-Run Diagram Planner ($0.00): inspects anchors, headings, and the Reusable Diagram Library
 * to propose diagrams and prompts for user approval before spending any API credits.
 */
export function proposeDryRunDiagrams(params: {
  unitTitle: string;
  grade: string;
  subject: string;
  contentHtml: string;
  maxDiagrams?: number;
  imageDistributionMode?: ImageDistributionMode;
  sourceMedia?: { mediaId?: string; sourceLocation?: string; contextSnippet?: string }[];
}): DryRunDiagramProposal[] {
  const { requestSlots } = buildDiagramSlots(params);
  return requestSlots.map((slot, idx) => {
    const codeMatch = slot.heading.match(/\b(\d+\.\d+(?:\.\d+)?)\b/);
    const libMatch = findBestDiagramLibraryMatch({
      subject: params.subject,
      query: `${slot.heading} ${slot.anchorId || ""} ${slot.context.slice(0, 220)}`,
    });
    const defaults = buildStepsAndKeyPointDefaults(slot.heading, slot.context);
    const anchorId =
      slot.anchorId ||
      `DIAGRAM_${(codeMatch?.[1] || `${idx + 1}`).replace(/[^a-zA-Z0-9.]/g, "_")}_${slugifyText(slot.heading, 24)
        .toUpperCase()
        .replace(/-/g, "_")}`;

    return {
      id: `dry_${idx + 1}_${crypto.randomBytes(2).toString("hex")}`,
      anchorId,
      sectionCode: codeMatch?.[1],
      sectionTitle: slot.heading,
      diagramType: libMatch?.diagramType || slot.diagramType,
      title: libMatch?.title || slot.heading,
      caption: slot.anchorCaption || libMatch?.caption || `Textbook visual illustrating ${slot.heading} (${params.grade} ${params.subject}).`,
      altText: `${params.grade} ${params.subject} ${slot.heading} diagram`.slice(0, 120),
      imagePrompt:
        libMatch?.imagePrompt ||
        `Clean educational ${slot.diagramType === "scientific_illustration" ? "textbook biological/scientific illustration" : "SVG schematic"} for ${params.grade} ${params.subject}: ${slot.heading}. Include 6-10 short labels only.`,
      steps: libMatch?.steps && libMatch.steps.length > 0 ? libMatch.steps : defaults.steps,
      keyPoint: libMatch?.keyPoint || defaults.keyPoint,
      approved: true,
      libraryMatch: libMatch,
      useLibraryMatch: Boolean(libMatch),
    };
  });
}

/**
 * Generates or reuses diagrams from approved Dry-Run proposals or full automatic slots.
 * Supports Hybrid Routing:
 *   - flowchart / graph / number_line / technical_diagram -> deterministic SVG->PNG ($0.00)
 *   - scientific_illustration -> Reusable Library check first, else Gemini Image API (with crisp SVG fallback)
 */
export async function generateOriginalSvgDiagrams(params: {
  sessionId: string;
  unitTitle: string;
  grade: string;
  subject: string;
  strandTitle?: string;
  contentHtml: string;
  designTheme?: string;
  siteName?: string;
  siteLogoUrl?: string;
  apiKey?: string;
  maxDiagrams?: number;
  imageDistributionMode?: ImageDistributionMode;
  modelName?: string;
  sourceMedia?: { mediaId?: string; sourceLocation?: string; contextSnippet?: string }[];
  approvedProposals?: DryRunDiagramProposal[];
  allowAiRasterImages?: boolean;
  prewarmedByAnchor?: Map<string, GeneratedOriginalDiagram>;
}): Promise<GeneratedOriginalDiagram[]> {
  const {
    sessionId,
    unitTitle,
    grade,
    subject,
    strandTitle,
    contentHtml,
    siteName,
    siteLogoUrl,
    maxDiagrams,
    imageDistributionMode = "auto",
    sourceMedia = [],
    approvedProposals,
    allowAiRasterImages = true,
    prewarmedByAnchor,
  } = params;

  if (typeof maxDiagrams === "number" && maxDiagrams <= 0) {
    return [];
  }

  const theme = resolveDesignTheme(params.designTheme, grade, subject);
  const safeSession = String(sessionId || "generated").replace(/[^a-zA-Z0-9_-]/g, "_");
  const mediaDir = ensureSessionMediaDir(safeSession);
  const apiKey = params.apiKey || process.env.GEMINI_API_KEY || process.env.API_KEY || "";

  let requestSlots: DiagramRequestSlot[] = [];

  if (Array.isArray(approvedProposals) && approvedProposals.length > 0) {
    const approved = approvedProposals.filter((p) => p.approved);
    if (approved.length === 0) return [];
    requestSlots = approved.map((p) => ({
      anchorId: p.anchorId,
      sectionCode: p.sectionCode,
      heading: p.title || p.sectionTitle,
      context: `${p.imagePrompt} ${p.steps.join(" ")} ${p.keyPoint}`,
      diagramType: p.diagramType,
    }));
  } else {
    const built = buildDiagramSlots({
      unitTitle,
      contentHtml,
      maxDiagrams,
      imageDistributionMode,
      sourceMedia,
    });
    requestSlots = built.requestSlots;
  }

  if (requestSlots.length === 0) return [];

  const savedByIdx = new Map<number, GeneratedOriginalDiagram>();
  const fulfilledByIdx = new Map<number, any>();
  const llmPendingIndices: number[] = [];

  for (let i = 0; i < requestSlots.length; i++) {
    const slot = requestSlots[i];
    const proposal = approvedProposals?.filter((p) => p.approved)[i];

    // 0. Check Step 3->4 overlapped pre-warmed diagrams first (0ms hit!)
    if (!proposal && slot.anchorId && prewarmedByAnchor) {
      const prewarmed = prewarmedByAnchor.get(slot.anchorId.toUpperCase());
      if (prewarmed) {
        savedByIdx.set(i, {
          ...prewarmed,
          placement: {
            ...prewarmed.placement,
            isFeatured: i === 0,
          },
        });
        continue;
      }
    }

    // 1. Check reusable library match first ($0.00 cost!)
    if (proposal?.useLibraryMatch && proposal.libraryMatch) {
      const reused = incrementDiagramLibraryUsage(proposal.libraryMatch.id) || proposal.libraryMatch;
      savedByIdx.set(i, {
        svgMarkup: "",
        placement: libraryEntryToPlacement(reused, slot.anchorId, i === 0),
      });
      continue;
    }

    if (!proposal) {
      const libMatch = findBestDiagramLibraryMatch({
        subject,
        query: `${slot.heading} ${slot.anchorId || ""} ${slot.context.slice(0, 220)}`,
        minScore: 28,
      });
      if (libMatch) {
        const reused = incrementDiagramLibraryUsage(libMatch.id) || libMatch;
        savedByIdx.set(i, {
          svgMarkup: "",
          placement: libraryEntryToPlacement(reused, slot.anchorId, i === 0),
        });
        continue;
      }
    }

    // 2. Crisp deterministic Tier 1 SVG generators (Chemistry apparatus + Business/Economics graphs)
    const builtIn =
      buildChemistryApparatusSvgIfMatched({
        anchorId: slot.anchorId,
        heading: slot.heading,
        context: slot.context,
        theme,
      }) ||
      buildBusinessEconomicsSvgIfMatched({
        anchorId: slot.anchorId,
        heading: slot.heading,
        context: slot.context,
        theme,
      });
    if (builtIn) {
      const defaults = buildStepsAndKeyPointDefaults(slot.heading, slot.context);
      fulfilledByIdx.set(i, {
        anchor_id: slot.anchorId,
        diagram_type: (slot.diagramType === "graph" ? "graph" : "technical_diagram") as HybridDiagramType,
        placement_hint: slot.heading,
        title: builtIn.title,
        caption: builtIn.caption,
        alt_text: builtIn.altText,
        seo_slug: builtIn.seoSlug,
        steps: proposal?.steps?.length ? proposal.steps : defaults.steps,
        key_point: proposal?.keyPoint || defaults.keyPoint,
        svg: builtIn.svg,
      });
    } else {
      llmPendingIndices.push(i);
    }
  }

  // 3. Parallelized batching for pending diagram specs via Gemini (concurrency = 4 batches of 3)
  if (apiKey && llmPendingIndices.length > 0) {
    const genAI = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
    const { model: fastModel } = selectTwoTierGeminiModel({ role: "reasoning_stem", requestedModel: params.modelName });
    const candidates = Array.from(
      new Set([fastModel, "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"])
    );

    const llmBatches: number[][] = [];
    for (let bStart = 0; bStart < llmPendingIndices.length; bStart += 3) {
      llmBatches.push(llmPendingIndices.slice(bStart, bStart + 3));
    }

    await runWithConcurrency(
      llmBatches,
      async (batchIndices) => {
        const batchSpec = batchIndices.map((slotIdx, localIdx) => {
          const slot = requestSlots[slotIdx];
          const proposal = approvedProposals?.filter((p) => p.approved)[slotIdx];
          const hintPrompt = proposal?.imagePrompt ? ` | prompt="${proposal.imagePrompt}"` : "";
          return `${localIdx + 1}. anchor_id="${slot.anchorId || `DIAGRAM_${slotIdx + 1}`}" | diagram_type="${slot.diagramType}" | section_heading="${slot.heading}"${hintPrompt} | context="${slot.context.slice(0, 420)}"`;
        });

        const prompt = `You are a senior Kenyan textbook illustrator creating ORIGINAL, COPYRIGHT-FREE educational diagrams for ${grade} ${subject} (${strandTitle || unitTitle}).

COLOR PALETTE:
- Primary: ${theme.colors.primary}
- Accent: ${theme.colors.accent}
- Soft Tint Fill: ${theme.colors.tint}
- Background: #FFFFFF

Generate EXACTLY ${batchIndices.length} distinct textbook diagrams matching the slots below:
${batchSpec.join("\n")}

HYBRID DIAGRAM RULES:
1. Return matching anchor_id and diagram_type ("flowchart" | "graph" | "number_line" | "technical_diagram" | "scientific_illustration").
2. Use "flowchart" / "graph" / "technical_diagram" for cycles, workflows, comparisons, classification trees, stages, and graphs; reserve "scientific_illustration" strictly for biological anatomy, specimen cross-sections, or physical structure diagrams.
3. Each diagram MUST depict ONLY its assigned "section_heading" and "context" — NEVER reuse or copy "1.0.0 Introduction & Prior Knowledge" or other sections!
4. Keep the visual image CLEAN: NEVER bake multi-line explanatory paragraphs, numbered step lists, or key-point callout boxes inside the SVG or image_prompt. Put 2-4 complete grammatical sentences ending with a period into "steps" and 1 complete exam takeaway sentence ending with a period into "key_point" (NEVER cut off mid-word!).
5. Every SVG MUST start with <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 480" width="800" height="480">, include <style>text, tspan { font-family: "DejaVu Sans", Arial, Helvetica, sans-serif; }</style>, use concise 3-7 word complete box labels, generous >= 14px box padding, ZERO overflowing or mid-word truncated labels, and zero watermarks.
6. Use portable <tspan dy="3.5" font-size="72%">2</tspan><tspan dy="-3.5"> </tspan> for subscripts and <tspan dy="-4.5" font-size="72%">23</tspan><tspan dy="4.5"> </tspan> for superscripts.
7. For "scientific_illustration", also write a focused "image_prompt" specifying 6-10 short complete anatomical/apparatus callout labels ONLY.`;

        for (const model of candidates) {
          try {
            const { response: res } = await generateContentWithWaterfall({
              model,
              contents: prompt,
              config: {
                responseMimeType: "application/json",
                responseSchema: DIAGRAM_RESPONSE_SCHEMA,
                maxOutputTokens: 24576,
              },
              customPaidApiKey: params.apiKey || undefined,
            });
            const text = res.text?.trim() || "";
            if (!text) continue;
            const parsed = JSON.parse(
              text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim()
            );
            if (Array.isArray(parsed?.diagrams) && parsed.diagrams.length > 0) {
              batchIndices.forEach((slotIdx, localIdx) => {
                const slot = requestSlots[slotIdx];
                const proposal = approvedProposals?.filter((p) => p.approved)[slotIdx];
                const matchedDiag =
                  parsed.diagrams.find(
                    (d: any) =>
                      d?.anchor_id &&
                      slot.anchorId &&
                      String(d.anchor_id).trim().toUpperCase() === slot.anchorId.toUpperCase()
                  ) || parsed.diagrams[localIdx];
                if (matchedDiag) {
                  fulfilledByIdx.set(slotIdx, {
                    ...matchedDiag,
                    anchor_id: slot.anchorId || matchedDiag.anchor_id,
                    diagram_type: normalizeHybridType(proposal?.diagramType || matchedDiag.diagram_type, slot.heading),
                    placement_hint: matchedDiag.placement_hint || slot.heading,
                    steps:
                      proposal?.steps && proposal.steps.length > 0
                        ? proposal.steps
                        : Array.isArray(matchedDiag.steps) && matchedDiag.steps.length > 0
                        ? matchedDiag.steps
                        : buildStepsAndKeyPointDefaults(slot.heading, slot.context).steps,
                    key_point:
                      proposal?.keyPoint ||
                      matchedDiag.key_point ||
                      buildStepsAndKeyPointDefaults(slot.heading, slot.context).keyPoint,
                  });
                }
              });
              break;
            }
          } catch (err: any) {
            console.warn(`[originalDiagramEngine] Model ${model} failed:`, err?.message || err);
            await new Promise((r) => setTimeout(r, 800));
          }
        }
      },
      4
    );
  }

  // 4. Batched Parallel Asset Generation Pool (concurrency = 5 workers) with SHA-256 Content-Hash Cache & Outer Footer Logo Strip
  const pendingRenderIndices = requestSlots
    .map((_, idx) => idx)
    .filter((idx) => !savedByIdx.has(idx));

  await runWithConcurrency(
    pendingRenderIndices,
    async (i) => {
      const slot = requestSlots[i];
      const proposal = approvedProposals?.filter((p) => p.approved)[i];
      const defaults = buildStepsAndKeyPointDefaults(slot.heading, slot.context);
      const slotFallbackNodes = extractSectionConceptNodes(slot.heading, slot.context);

      const item = fulfilledByIdx.get(i) || {
        anchor_id: slot.anchorId,
        diagram_type: slot.diagramType,
        placement_hint: slot.heading,
        title: proposal?.title || slot.heading || `${unitTitle} — Key Concepts`,
        caption: slot.anchorCaption || proposal?.caption || `Visual summary for ${slot.heading || unitTitle} (${grade} ${subject}).`,
        alt_text: proposal?.altText || `${grade} ${subject} ${slot.heading || unitTitle} diagram`.slice(0, 120),
        seo_slug: `${grade}-${subject}-${slot.heading || unitTitle}-diagram-${i + 1}`,
        steps: proposal?.steps?.length ? proposal.steps : defaults.steps,
        key_point: proposal?.keyPoint || defaults.keyPoint,
        image_prompt: proposal?.imagePrompt,
        svg: buildFallbackConceptDiagramSvg({
          title: slot.heading || unitTitle,
          subtitle: `${grade} • ${subject} • ${strandTitle || "Study Guide"}`,
          nodes: slotFallbackNodes,
          theme,
        }),
      };

      let diagType = normalizeHybridType(item.diagram_type, `${item.title} ${slot.heading}`);
      if (
        diagType === "scientific_illustration" &&
        /\b(cycle|flowchart|process|steps|methods|types\s+of|classification|comparison|benefits|importance|management|control\s+measures|stages|factors)\b/i.test(
          `${item.title || ""} ${slot.heading}`
        ) &&
        !/\b(cross[- ]section|anatomy|parts\s+of|labeled\s+diagram|internal\s+structure|structure\s+of\s+(?:a|the))\b/i.test(
          `${item.title || ""} ${slot.heading}`
        )
      ) {
        diagType = "flowchart";
      }

      const uniqueHash = crypto.randomBytes(3).toString("hex");
      const stem =
        slugifyText(String(item?.seo_slug || `${grade}-${subject}-${slot.heading || unitTitle}-diagram-${i + 1}`), 64) ||
        `original-diagram-${i + 1}`;
      const mediaId = `orig_diag_${i + 1}_${uniqueHash}`;
      const svgFileName = `${stem}-${uniqueHash}.svg`;
      const pngFileName = `${stem}-${uniqueHash}.png`;

      const svgPath = path.resolve(mediaDir, svgFileName);
      const pngPath = path.resolve(mediaDir, pngFileName);

      const contentHash = buildDiagramContentHash([
        diagType,
        grade,
        subject,
        theme.key,
        String(siteLogoUrl || ""),
        String(siteName || ""),
        item.title || slot.heading,
        diagType === "scientific_illustration"
          ? item.image_prompt || item.caption || slot.heading
          : item.svg || slot.heading,
      ]);

      let finalSvg = "";
      let pngBuffer: Buffer | null = null;
      let sourceType: "original_svg" | "ai_raster" = "original_svg";

      const cached = readCachedDiagramByHash(contentHash);
      if (cached) {
        pngBuffer = cached.pngBuffer;
        finalSvg = cached.svgMarkup;
        sourceType = cached.sourceType;
      } else {
        let inflight = inFlightHashCache.get(contentHash);
        if (!inflight) {
          inflight = (async () => {
            let renderedRaster: Buffer | null = null;
            if (allowAiRasterImages && diagType === "scientific_illustration" && apiKey) {
              renderedRaster = await generateGeminiScientificRasterPng({
                apiKey,
                title: item.title || slot.heading,
                grade,
                subject,
                imagePrompt: item.image_prompt || item.caption || slot.heading,
                labelsHint: (item.steps || []).slice(0, 4).join("; "),
                siteLogoUrl,
                siteName,
              });
            }

            if (renderedRaster) {
              writeCachedDiagramByHash(contentHash, {
                pngBuffer: renderedRaster,
                sourceType: "ai_raster",
              });
              return {
                pngBuffer: renderedRaster,
                svgMarkup: "",
                sourceType: "ai_raster" as const,
              };
            }

            let svgOut =
              sanitizeSvgMarkup(item?.svg, theme) ||
              buildFallbackConceptDiagramSvg({
                title: item?.title || slot.heading || unitTitle,
                subtitle: `${grade} • ${subject} • ${strandTitle || "Study Guide"}`,
                nodes: slotFallbackNodes,
                theme,
              });
            let svgPng: Buffer | null = null;
            try {
              svgPng = await renderSvgToPngBuffer(svgOut, 960);
            } catch (pngErr) {
              console.warn(
                "[originalDiagramEngine] Model SVG failed XML validation; using clean fallback diagram:",
                pngErr instanceof Error ? pngErr.message : pngErr
              );
              svgOut = buildFallbackConceptDiagramSvg({
                title: item?.title || slot.heading || unitTitle,
                subtitle: `${grade} • ${subject} • ${strandTitle || "Study Guide"}`,
                nodes: slotFallbackNodes,
                theme,
              });
              try {
                svgPng = await renderSvgToPngBuffer(svgOut, 960);
              } catch (fallbackErr) {
                console.warn("[originalDiagramEngine] Fallback SVG->PNG conversion failed:", fallbackErr);
              }
            }
            if (svgPng) {
              svgPng = await appendOuterSiteLogoFooterStrip(svgPng, {
                siteLogoUrl,
                siteName,
              });
              writeCachedDiagramByHash(contentHash, {
                pngBuffer: svgPng,
                svgMarkup: svgOut,
                sourceType: "original_svg",
              });
            }
            return {
              pngBuffer: svgPng,
              svgMarkup: svgOut,
              sourceType: "original_svg" as const,
            };
          })().finally(() => {
            inFlightHashCache.delete(contentHash);
          });
          inFlightHashCache.set(contentHash, inflight);
        }

        const resolvedAsset = await inflight;
        pngBuffer = resolvedAsset.pngBuffer;
        finalSvg = resolvedAsset.svgMarkup;
        sourceType = resolvedAsset.sourceType;
      }

      if (finalSvg) {
        fs.writeFileSync(svgPath, finalSvg, "utf8");
      }
      if (pngBuffer) {
        fs.writeFileSync(pngPath, pngBuffer);
      }

      const svgUrl = finalSvg
        ? `/api/notes-media/${encodeURIComponent(safeSession)}/${encodeURIComponent(svgFileName)}`
        : undefined;
      const pngUrl = pngBuffer
        ? `/api/notes-media/${encodeURIComponent(safeSession)}/${encodeURIComponent(pngFileName)}`
        : svgUrl || "";

      const cleanTitle = he.decode(String(item?.title || slot.heading || unitTitle)).trim();
      const cleanCaption = he.decode(String(slot.anchorCaption || item?.caption || cleanTitle)).trim();
      const cleanAlt = he
        .decode(String(item?.alt_text || `${grade} ${subject} ${cleanTitle} diagram`))
        .slice(0, 125);
      const cleanSteps = Array.isArray(item?.steps)
        ? item.steps
            .map((s: any) => ensureCompleteSentence(String(s || "")) || cleanShortPhraseAtWordBoundary(String(s || ""), 160))
            .filter(Boolean)
            .slice(0, 5)
        : defaults.steps;
      const cleanKeyPoint =
        ensureCompleteSentence(String(item?.key_point || "")) || defaults.keyPoint;
      const placementHintText = String(item?.placement_hint || slot.heading || "").trim();

      const libEntry = saveDiagramToLibrary({
        subject,
        grade,
        diagramType: diagType,
        title: cleanTitle,
        caption: cleanCaption,
        altText: cleanAlt,
        seoFileName: pngFileName,
        steps: cleanSteps,
        keyPoint: cleanKeyPoint,
        imagePrompt: item?.image_prompt ? String(item.image_prompt) : undefined,
        pngUrl,
        svgUrl,
        sourceType,
      });

      savedByIdx.set(i, {
        svgMarkup: finalSvg,
        placement: {
          mediaId,
          ...((item?.anchor_id || slot.anchorId) ? { anchorId: String(item?.anchor_id || slot.anchorId).trim() } : {}),
          ...(slot.sectionCode || placementHintText
            ? { targetSection: `${slot.sectionCode || ""} ${placementHintText}`.trim() }
            : {}),
          seoFileName: pngFileName,
          altText: cleanAlt,
          caption: cleanCaption,
          title: cleanTitle,
          diagramType: diagType,
          steps: cleanSteps,
          keyPoint: cleanKeyPoint,
          imagePrompt: item?.image_prompt ? String(item.image_prompt) : undefined,
          libraryEntryId: libEntry.id,
          reusedFromLibrary: false,
          url: pngUrl,
          pngUrl,
          svgUrl,
          sourceType,
          isFeatured: i === 0,
        },
      });
    },
    MAX_GLOBAL_IMAGE_WORKERS
  );

  const ordered: GeneratedOriginalDiagram[] = [];
  for (let i = 0; i < requestSlots.length; i++) {
    const item = savedByIdx.get(i);
    if (item) ordered.push(item);
  }
  return ordered;
}

/**
 * Generates or re-uses a single diagram for an inline section anchor so Step 3
 * can pre-warm Step 4 diagrams asynchronously while remaining text waves generate.
 */
export async function generateDiagramForInlineAnchor(params: {
  sessionId: string;
  anchorId: string;
  heading: string;
  sectionHtml: string;
  grade: string;
  subject: string;
  strandTitle?: string;
  designTheme?: string;
  siteName?: string;
  siteLogoUrl?: string;
  apiKey?: string;
  modelName?: string;
  allowAiRasterImages?: boolean;
}): Promise<GeneratedOriginalDiagram | null> {
  const results = await generateOriginalSvgDiagrams({
    sessionId: params.sessionId,
    unitTitle: params.heading,
    grade: params.grade,
    subject: params.subject,
    strandTitle: params.strandTitle,
    contentHtml: params.sectionHtml,
    designTheme: params.designTheme,
    siteName: params.siteName,
    siteLogoUrl: params.siteLogoUrl,
    apiKey: params.apiKey,
    maxDiagrams: 1,
    modelName: params.modelName,
    allowAiRasterImages: params.allowAiRasterImages ?? true,
  });
  return results[0] || null;
}

/**
 * Generates or regenerates a single diagram (used by the In-Place Editor).
 */
export async function generateSingleCustomDiagram(params: {
  sessionId: string;
  grade: string;
  subject: string;
  sectionHeading: string;
  title: string;
  diagramType: HybridDiagramType;
  imagePrompt: string;
  steps?: string[];
  keyPoint?: string;
  designTheme?: string;
  siteName?: string;
  siteLogoUrl?: string;
  apiKey?: string;
  anchorId?: string;
}): Promise<GeneratedOriginalDiagram> {
  const proposal: DryRunDiagramProposal = {
    id: `single_${Date.now()}`,
    anchorId:
      params.anchorId ||
      `DIAGRAM_${slugifyText(params.title || params.sectionHeading, 26)
        .toUpperCase()
        .replace(/-/g, "_")}`,
    sectionTitle: params.sectionHeading,
    diagramType: params.diagramType,
    title: params.title || params.sectionHeading,
    caption: `Illustration of ${params.title || params.sectionHeading} (${params.grade} ${params.subject}).`,
    altText: `${params.grade} ${params.subject} ${params.title || params.sectionHeading}`.slice(0, 120),
    imagePrompt: params.imagePrompt,
    steps: params.steps && params.steps.length > 0 ? params.steps : [],
    keyPoint: params.keyPoint || "",
    approved: true,
    useLibraryMatch: false,
  };

  const results = await generateOriginalSvgDiagrams({
    sessionId: params.sessionId,
    unitTitle: params.title || params.sectionHeading,
    grade: params.grade,
    subject: params.subject,
    contentHtml: `<h2>${escapeXml(params.sectionHeading)}</h2><p>${escapeXml(params.imagePrompt)}</p>`,
    designTheme: params.designTheme,
    siteName: params.siteName,
    siteLogoUrl: params.siteLogoUrl,
    apiKey: params.apiKey,
    maxDiagrams: 1,
    approvedProposals: [proposal],
    allowAiRasterImages: params.diagramType === "scientific_illustration",
  });

  if (results.length === 0) {
    throw new Error("Could not generate diagram.");
  }
  return results[0];
}

export function buildFigureBlockHtml(mp: NotesMediaPlacement): string {
  const titleText = he.decode(String(mp.title || "").trim());
  const captionText = he.decode(String(mp.caption || mp.altText || "").trim());
  const stepsHtml =
    Array.isArray(mp.steps) && mp.steps.length > 0
      ? `<ol class="diagram-steps">${mp.steps
          .map((st) => `<li>${escapeXml(st)}</li>`)
          .join("")}</ol>`
      : "";
  const keyPointHtml =
    mp.keyPoint && mp.keyPoint.trim()
      ? `<div class="diagram-key-point" style="background:#FEF9C3;border-left:4px solid #F59E0B;padding:10px 14px;margin-top:8px;border-radius:6px;"><strong>Key point:</strong> ${escapeXml(
          mp.keyPoint
        )}</div>`
      : "";

  const figCaptionInner =
    titleText && captionText.toLowerCase() !== titleText.toLowerCase()
      ? `<strong>${escapeXml(titleText)}</strong> — ${escapeXml(captionText)}`
      : `<strong>${escapeXml(captionText || titleText)}</strong>`;

  return `<figure class="wp-block-image size-large lesson-diagram" data-media-id="${escapeXml(
    mp.mediaId
  )}" data-source="${escapeXml(mp.sourceType || "original_svg")}" data-diagram-type="${escapeXml(
    mp.diagramType || "flowchart"
  )}"><img src="${escapeXml(mp.pngUrl || mp.url)}" alt="${escapeXml(mp.altText)}" title="${escapeXml(
    mp.altText
  )}" width="800" height="480" loading="lazy" /><figcaption>${figCaptionInner}</figcaption>${stepsHtml}${keyPointHtml}</figure>`;
}

/**
 * Replaces exact inline [[DIAGRAM_...]] / [[FIGURE_...]] placeholders in-place with
 * generated figures, bold figure titles, numbered steps, and light-yellow Key point boxes.
 * Any remaining unreplaced [[...]] tags are stripped cleanly so none leak into the final HTML/DOCX.
 */
export function injectOriginalDiagramsIntoHtml(params: {
  contentHtml: string;
  diagrams: GeneratedOriginalDiagram[];
  replaceExisting?: boolean;
}): string {
  let html = String(params.contentHtml || "");
  if (params.replaceExisting) {
    html = html
      .replace(/<figure\b[^>]*class=["'][^"']*lesson-diagram[^"']*["'][^>]*>[\s\S]*?<\/figure>/gi, "")
      .replace(/<h3\b[^>]*>\s*Key Diagrams(?:\s*&(?:amp;)?\s*Illustrations)?\s*<\/h3>\s*/gi, "")
      .trim();
  }

  if (params.diagrams.length === 0) {
    return html.replace(/\[\[\s*(?:FIGURE|FIG|DIAGRAM|CHART|IMG)[A-Z0-9_.\-: ]*\s*\]\]/gi, "").trim();
  }

  const unmatched: GeneratedOriginalDiagram[] = [];

  for (const d of params.diagrams) {
    const anchor = d.placement.anchorId;
    if (anchor) {
      const escapedAnchor = anchor
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\s+/g, "\\s+");
      const isVisualTag = /^VISUAL_(?:TEMPLATE|IMG):/i.test(anchor);
      const wrappedParaRe = isVisualTag
        ? new RegExp(`<p\\b[^>]*>\\s*\\[${escapedAnchor}\\]\\s*<\\/p>`, "i")
        : new RegExp(
            `<p\\b[^>]*>\\s*\\[\\[\\s*(?:FIG\\s*:\\s*)?${escapedAnchor}(?:\\s*\\|[^\\]]*)?\\s*\\]\\]\\s*<\\/p>`,
            "i"
          );
      const bareTagRe = isVisualTag
        ? new RegExp(`\\[${escapedAnchor}\\]`, "i")
        : new RegExp(`\\[\\[\\s*(?:FIG\\s*:\\s*)?${escapedAnchor}(?:\\s*\\|[^\\]]*)?\\s*\\]\\]`, "i");
      const figureHtml = buildFigureBlockHtml(d.placement);
      if (wrappedParaRe.test(html)) {
        html = html.replace(wrappedParaRe, figureHtml);
        continue;
      }
      if (bareTagRe.test(html)) {
        html = html.replace(bareTagRe, figureHtml);
        continue;
      }
    }
    unmatched.push(d);
  }

  const STOPWORDS = new Set([
    "the", "and", "for", "with", "that", "from", "this", "into", "diagram",
    "figure", "illustration", "showing", "overview", "grade", "notes", "lesson",
  ]);
  const tokenize = (s: string) =>
    stripHtmlForContext(s)
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, " ")
      .split(" ")
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w));

  for (let uIdx = 0; uIdx < unmatched.length; uIdx++) {
    const d = unmatched[uIdx];
    const figureHtml = buildFigureBlockHtml(d.placement);
    const metaText = `${(d.placement as any).targetSection || ""} ${d.placement.anchorId || ""} ${
      d.placement.title || ""
    } ${d.placement.caption} ${(d.placement.steps || []).join(" ")} ${d.placement.altText} ${
      d.placement.seoFileName
    }`;
    const codeMatches = Array.from(metaText.matchAll(/\b(\d+\.\d+(?:\.\d+)?)\b/g))
      .map((m) => m[1])
      .filter((c) => !/^\d+\.0\.0$/.test(c));
    const targetCode = codeMatches[0] || "";
    const metaTokens = new Set(tokenize(metaText));

    const headingsMatches = Array.from(html.matchAll(/<h([23])\b[^>]*>([\s\S]*?)<\/h\1>/gi));
    const allSectionBlocks = headingsMatches
      .map((hm, idx) => {
        if (hm.index === undefined) return null;
        const hPlain = stripHtmlForContext(hm[2]);
        const hEnd = hm.index + hm[0].length;
        const nextIdx =
          idx + 1 < headingsMatches.length && headingsMatches[idx + 1].index !== undefined
            ? headingsMatches[idx + 1].index!
            : html.length;
        const bodyPlain = stripHtmlForContext(html.slice(hEnd, Math.min(nextIdx, hEnd + 2500)));
        const isMeta =
          /^(?:\d+)\.0\.0\b/i.test(hPlain) ||
          /introduction\s*&?\s*prior\s*knowledge|assessment|self-?check|faq|frequently\s*asked|glossary|checklist|table\s*of\s*contents/i.test(
            hPlain
          );
        return { hm, hPlain, hEnd, bodyPlain, isMeta };
      })
      .filter(Boolean) as {
      hm: RegExpMatchArray;
      hPlain: string;
      hEnd: number;
      bodyPlain: string;
      isMeta: boolean;
    }[];

    const bodySections = allSectionBlocks.filter((b) => !b.isMeta);
    const candidateBlocks = bodySections.length > 0 ? bodySections : allSectionBlocks;

    let bestHeadingEndIdx = -1;
    let bestScore = 0;

    for (const blk of candidateBlocks) {
      let score = 0;
      if (targetCode && blk.hPlain.includes(targetCode)) score += 60;
      for (const tok of tokenize(blk.hPlain)) {
        if (metaTokens.has(tok)) score += 6;
      }
      const bodyToks = new Set(tokenize(blk.bodyPlain));
      for (const tok of metaTokens) {
        if (bodyToks.has(tok)) score += 2;
      }
      if (score > bestScore) {
        bestScore = score;
        bestHeadingEndIdx = blk.hEnd;
      }
    }

    if (bestHeadingEndIdx !== -1 && bestScore > 0) {
      const afterHeading = html.slice(bestHeadingEndIdx);
      const firstParaClose = afterHeading.search(/<\/p>/i);
      const insertAt =
        firstParaClose !== -1 ? bestHeadingEndIdx + firstParaClose + 4 : bestHeadingEndIdx;
      html = `${html.slice(0, insertAt)}\n${figureHtml}\n${html.slice(insertAt)}`;
    } else if (candidateBlocks.length > 0) {
      const pick = candidateBlocks[uIdx % candidateBlocks.length];
      const afterPick = html.slice(pick.hEnd);
      const firstParaClose = afterPick.search(/<\/p>/i);
      const insertAt = firstParaClose !== -1 ? pick.hEnd + firstParaClose + 4 : pick.hEnd;
      html = `${html.slice(0, insertAt)}\n${figureHtml}\n${html.slice(insertAt)}`;
    } else {
      const pEnd = html.indexOf("</p>");
      if (pEnd > 0) {
        html = `${html.slice(0, pEnd + 4)}\n${figureHtml}\n${html.slice(pEnd + 4)}`;
      } else {
        html = `${figureHtml}\n${html}`;
      }
    }
  }

  return verifyAndRepairFigurePlacementHtml(html).html;
}

/**
 * Post-generation figure placement verifier exported for notesJobWorker QA verification.
 */
export function verifyAndRepairFigurePlacement(contentHtml: string) {
  return verifyAndRepairFigurePlacementHtml(contentHtml);
}
