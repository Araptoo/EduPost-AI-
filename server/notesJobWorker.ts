import crypto from "crypto";
import fs from "fs";
import path from "path";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  ApiOptimizationSettings,
  FaqItem,
  NotesCurriculumHierarchy,
  NotesGenerationJob,
  NotesGenerationUnitResult,
  NotesMediaItem,
  NotesMediaPlacement,
  NotesPublishDestinationConfig,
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
  formatDestinationUnitUrl,
  normalizeCanonicalStrand,
  normalizeDestinationConfig,
  resolveWpEndpointsForDestination,
  slugifyCurriculumText,
} from "../src/lib/curriculumHierarchy";
import { isValidUserId } from "./securityPin";
import {
  DEFAULT_GEMINI_PROVIDER,
  mergeOptimizationSettings,
  selectModelAndThinking,
} from "../src/lib/aiOptimization";
import { getQuotaStatus, markServerCreditDepleted, recordServerAiUsage } from "./aiUsageLedger";
import {
  StoredLessonUnit,
  StoredNotesSession,
  loadStoredSession,
  resolveSafeMediaPath,
  slugifyText,
} from "./notesExtractor";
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

function readNotesJobsStore(): InternalNotesJobRecord[] {
  try {
    const file = ensureJobsFilePath();
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeNotesJobsStore(jobs: InternalNotesJobRecord[]): void {
  const file = ensureJobsFilePath();
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(jobs, null, 2), "utf8");
  fs.renameSync(tmp, file);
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

const NOTES_CURRICULUM_SYSTEM_INSTRUCTION = `You are the automated curriculum-to-CMS publishing engine for EduAuto Post (serving Kenyan CBC/CBE and Senior School portals such as Teacher.co.ke, Teacher.ac, and Education.co.ke).

Your task is to convert ONE extracted curriculum sub-strand/lesson (text, tables, and manifest of extracted diagrams/images) into ONE complete, SEO-optimized WordPress article/page without altering historical, legal, scientific, mathematical, or curriculum facts.

### STRICT FACT-PRESERVATION & INTEGRITY RULES
1. Zero Fact Alteration: Do NOT invent dates, statutes, article numbers, chemical equations, formulas, financial figures, or historical claims not present in the provided sub-strand source. Preserve exact curriculum terminology (e.g., Strand, Sub-strand, learning focus, Kenyan Constitution 2010 articles, formulas, worked steps).
2. Nuance & Balance Preservation: Retain qualifications, limitations, multiple perspectives, safety warnings, and revision notes accurately as written in the source.
3. No Filler or Hallucinated Examples: Only include explanations, definitions, worked examples, tables, and revision questions grounded in the source text—organizing them cleanly with semantic HTML headings, lists, and tables for readability and exam revision.

### TOKEN & OUTPUT EFFICIENCY RULES
1. Output clean semantic HTML ONLY inside content_html (<h2>, <h3>, <p>, <ul>, <ol>, <table>, <figure>, <blockquote>, <nav>). Do NOT include <!DOCTYPE>, <html>, <head>, <body>, or an <h1> tag (WordPress renders post_h1 as the H1 title).
2. Do NOT emit inline CSS <style> blocks or JavaScript. Do NOT invent or emit an author bio footer (the publisher footer is appended automatically).
3. Convert tabular source content into proper semantic <table><thead>...</thead><tbody>...</tbody></table> elements.

### INTERLINKING & PREV/NEXT NAVIGATION
1. Use the provided PREVIOUS_LESSON, NEXT_LESSON, and AVAILABLE_INTERNAL_LINKS metadata exactly—never invent unprovided URLs.
2. Include 1–3 natural contextual internal links inside relevant body paragraphs/revision sections pointing to sibling lessons in AVAILABLE_INTERNAL_LINKS.
3. Include a clean bottom <nav class="lesson-navigation" aria-label="Lesson Navigation"> block linking cleanly to the Previous Lesson and Next Lesson (whichever exist).

### IMAGE & DIAGRAM SEO PLACEMENT RULES
1. For each item in EXTRACTED_MEDIA_MANIFEST, place it near the exact section matching its context_snippet using:
   <figure class="lesson-diagram" data-media-id="{{media_id}}"><img src="{{media_id}}" alt="..." /><figcaption>...</figcaption></figure>
2. Return matching entries in media_placements with:
   - media_id (exact ID from manifest)
   - seo_filename (descriptive kebab-case ending in .webp, e.g. "grade-11-chemistry-mole-triangle-diagram.webp")
   - alt_text (concise descriptive alt text under 125 characters)
   - caption (short student-friendly caption)
   - is_featured (true for the primary representative diagram of this lesson)

### SCORING DEFINITIONS
- scores.seo: 0 to 100 on-page SEO readiness (higher is better).
- scores.plagiarism: 0 to 100 uniqueness/originality score (92–99 means well-structured original presentation; NEVER return 0 to mean 0% plagiarism).
- scores.aiSearch: 0 to 100 AI overview / structured clarity score (higher is better).`;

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

function sanitizeGeneratedHtml(rawHtml: string): string {
  return String(rawHtml || "")
    .trim()
    .replace(/^```html\s*[\r\n]*/i, "")
    .replace(/[\r\n]*```\s*$/i, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<\/?(?:html|head|body)[^>]*>/gi, "")
    .replace(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi, "")
    .trim();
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

  // Ensure every extracted diagram appears in the post so none are lost
  if (unreferencedMedia.length > 0) {
    const figuresHtml = unreferencedMedia
      .map(
        (m) =>
          `<figure class="wp-block-image size-large lesson-diagram" data-media-id="${escapeHtml(m.mediaId)}"><img src="${escapeHtml(m.url)}" alt="${escapeHtml(m.altText)}" title="${escapeHtml(m.altText)}" loading="lazy" /><figcaption>${escapeHtml(m.caption)}</figcaption></figure>`
      )
      .join("\n");
    const navMatch = html.match(/<nav\b[^>]*class=["'][^"']*lesson-navigation[^"']*["']/i);
    if (navMatch && navMatch.index !== undefined) {
      html = `${html.slice(0, navMatch.index)}\n<h3>Key Diagrams &amp; Illustrations</h3>\n${figuresHtml}\n${html.slice(navMatch.index)}`;
    } else {
      html = `${html}\n<h3>Key Diagrams &amp; Illustrations</h3>\n${figuresHtml}`;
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
}): Promise<{ unitResult: NotesGenerationUnitResult; billedCostUsd: number }> {
  const { job, session, unit, activeUnits } = params;

  const apiKey =
    job.customGeminiApiKey ||
    job.optimization?.aiProviders?.find((p) => p.type === "gemini" && p.apiKey)?.apiKey ||
    process.env.GEMINI_API_KEY ||
    process.env.API_KEY;

  if (!apiKey) {
    throw new Error("Gemini API key is missing on the server.");
  }

  const genAI = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });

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

  const canonicalStrand = normalizeCanonicalStrand(unit.strandCode, unit.strandTitle);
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
    .slice(0, 32000);
  const canonicalHubHeading = `${hierarchy.grade || job.level} ${hierarchy.subject || job.subject} Notes (Term 1, 2 & 3 Complete Guide)`;

  const userPrompt = [
    `SITE_NAME: ${job.siteName || "Teacher.co.ke"}`,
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
    job.personaInstructions ? `EDITORIAL_TONE_NOTE: ${job.personaInstructions}` : "",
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
    `EXTRACTED_MEDIA_MANIFEST: ${JSON.stringify(mediaManifest)}`,
    `SOURCE_NOTES (${unit.sourceRange}):`,
    sourceBody,
  ]
    .filter(Boolean)
    .join("\n");

  const config: any = {
    systemInstruction: NOTES_CURRICULUM_SYSTEM_INSTRUCTION,
    responseMimeType: "application/json",
    responseSchema: NOTES_UNIT_RESPONSE_SCHEMA,
  };

  if (modelName.startsWith("gemini-4-")) {
    config.thinkingConfig = {
      thinkingLevel: selection.thinkingLevel === "MEDIUM" ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
    };
  }

  let effectiveModel = modelName;
  let response;
  try {
    response = await genAI.models.generateContent({
      model: effectiveModel,
      contents: userPrompt,
      config,
    });
  } catch (err: any) {
    const errLower = String(err?.message || "").toLowerCase();
    const isCreditOrQuota =
      errLower.includes("402") ||
      errLower.includes("prepayment credits") ||
      errLower.includes("429") ||
      errLower.includes("resource_exhausted");
    if (isCreditOrQuota && effectiveModel !== "gemini-3.1-flash-lite") {
      if (errLower.includes("402") || errLower.includes("prepayment credits")) {
        markServerCreditDepleted();
      }
      effectiveModel = "gemini-3.1-flash-lite";
      const { thinkingConfig: _t, ...fallbackConfig } = config;
      response = await genAI.models.generateContent({
        model: effectiveModel,
        contents: userPrompt,
        config: fallbackConfig,
      });
    } else {
      throw err;
    }
  }

  const text = response.text || "";
  if (!text.trim()) {
    throw new Error("Empty response received from Gemini for this sub-strand.");
  }

  const parsed = safeParseJson(text);
  const rawHtml = sanitizeGeneratedHtml(parsed?.content_html || "");
  if (!rawHtml) {
    throw new Error("Generated content_html was empty.");
  }

  const faqs: FaqItem[] = Array.isArray(parsed?.faqs)
    ? parsed.faqs
        .filter((f: any) => f?.question && f?.answer)
        .map((f: any) => ({ question: String(f.question).trim(), answer: String(f.answer).trim() }))
    : [];

  const mediaProcessed = finalizeMediaForUnit({
    sessionId: session.id,
    unit,
    unitMedia,
    parsedPlacements: Array.isArray(parsed?.media_placements) ? parsed.media_placements : [],
    rawHtml,
    level: hierarchy.grade || job.level,
    subject: hierarchy.subject || job.subject,
  });

  const hubStructuredHtml = isOverviewHub
    ? ensureOverviewHubStructure({
        html: mediaProcessed.html,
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
    : mediaProcessed.html;

  const finalHtml = ensureNavigationFooter({
    html: hubStructuredHtml,
    unit,
    activeUnits,
    destination,
    urlBasePrefix: job.urlBasePrefix,
    seriesParentSlugFallback,
    publisher,
    siteName: job.siteName,
  });

  const rawParsedTitle = String(parsed?.post_h1 || "").trim();
  const title = isOverviewHub
    ? canonicalHubHeading
    : rawParsedTitle || `${hierarchy.grade} ${hierarchy.subject}: ${unit.title}`;
  const seoTitle = String(parsed?.seo_title || title).trim().slice(0, 65);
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

  const promptTokens = response.usageMetadata?.promptTokenCount || unit.estimatedInputTokens;
  const candidatesTokens = response.usageMetadata?.candidatesTokenCount || Math.round(countWords(finalHtml) * 1.4);
  const ledgerEntry = recordServerAiUsage({
    userId: job.userId,
    model: effectiveModel,
    taskType: "article_long",
    source: "notes_worker",
    promptTokens,
    candidatesTokens,
    hasCustomKey,
  });

  return {
    billedCostUsd: ledgerEntry.estimatedCost,
    unitResult: {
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
      promptTokens,
      candidatesTokens,
      mediaCount: mediaProcessed.placements.length,
      seoScore: normalizeContentScores(parsed?.scores).seo,
      primaryCategory,
      secondaryCategories,
      tags,
      seoKeywords,
      seoTitle,
      metaDescription,
      excerpt: metaDescription,
      contentHtml: finalHtml,
      featuredImageUrl: mediaProcessed.featuredImageUrl,
      faqs,
      mediaPlacements: mediaProcessed.placements,
      internalLinksUsed: Array.isArray(parsed?.internal_links_used)
        ? parsed.internal_links_used.map((l: any) => String(l))
        : [],
      flaggedNotes: Array.isArray(parsed?.skipped_or_flagged_notes)
        ? parsed.skipped_or_flagged_notes.map((n: any) => String(n))
        : [],
      scores: normalizeContentScores(parsed?.scores),
      completedAt: Date.now(),
    },
  };
}

async function processNotesJob(jobId: string): Promise<void> {
  if (activeNotesWorkers.has(jobId)) return;
  activeNotesWorkers.add(jobId);

  try {
    let jobs = readNotesJobsStore();
    let idx = jobs.findIndex((j) => j.id === jobId);
    if (idx === -1) return;

    let job = jobs[idx];
    if (job.status === "completed" || job.status === "cancelled" || job.cancelled) return;

    const session = loadStoredSession(job.sessionId);
    if (!session) {
      jobs[idx] = {
        ...job,
        status: "failed",
        error: "Extracted curriculum session no longer exists on server.",
        updatedAt: Date.now(),
      };
      writeNotesJobsStore(jobs);
      return;
    }

    const activeUnits = session.units.filter((u) => u.selected);

    jobs[idx] = {
      ...job,
      status: "processing",
      updatedAt: Date.now(),
    };
    writeNotesJobsStore(jobs);

    for (let i = 0; i < job.results.length; i++) {
      jobs = readNotesJobsStore();
      idx = jobs.findIndex((j) => j.id === jobId);
      if (idx === -1) return;
      job = jobs[idx];

      if (job.cancelled || job.status === "cancelled") {
        jobs[idx] = { ...job, status: "cancelled", updatedAt: Date.now() };
        writeNotesJobsStore(jobs);
        return;
      }

      const item = job.results[i];
      if (item.status === "done" || item.status === "skipped") continue;

      const unit = session.units.find((u) => u.id === item.unitId);
      if (!unit) {
        job.results[i] = { ...item, status: "error", error: "Unit missing from session." };
        jobs[idx] = { ...job, updatedAt: Date.now() };
        writeNotesJobsStore(jobs);
        continue;
      }

      job.currentUnitIndex = i;
      job.results[i] = { ...item, status: "processing", error: undefined };
      job.updatedAt = Date.now();
      jobs[idx] = job;
      writeNotesJobsStore(jobs);

      try {
        const { unitResult, billedCostUsd } = await generateSingleNotesUnit({
          job,
          session,
          unit,
          activeUnits,
        });
        jobs = readNotesJobsStore();
        idx = jobs.findIndex((j) => j.id === jobId);
        if (idx === -1) return;
        job = jobs[idx];

        job.results[i] = { ...job.results[i], ...unitResult };
        job.totalPromptTokens = (job.totalPromptTokens || 0) + (unitResult.promptTokens || 0);
        job.totalCandidatesTokens = (job.totalCandidatesTokens || 0) + (unitResult.candidatesTokens || 0);
        job.estimatedCost = Number(((job.estimatedCost || 0) + billedCostUsd).toFixed(6));
      } catch (err: any) {
        jobs = readNotesJobsStore();
        idx = jobs.findIndex((j) => j.id === jobId);
        if (idx === -1) return;
        job = jobs[idx];
        job.results[i] = {
          ...job.results[i],
          status: "error",
          error: err?.message || "Failed to generate sub-strand post.",
          completedAt: Date.now(),
        };
      }

      const settledCount = job.results.filter(
        (r) => r.status === "done" || r.status === "error" || r.status === "skipped"
      ).length;
      job.progress = Math.round((settledCount / Math.max(1, job.results.length)) * 100);
      job.updatedAt = Date.now();
      jobs[idx] = job;
      writeNotesJobsStore(jobs);
    }

    jobs = readNotesJobsStore();
    idx = jobs.findIndex((j) => j.id === jobId);
    if (idx !== -1) {
      job = jobs[idx];
      if (job.cancelled || job.status === "cancelled") {
        job.status = "cancelled";
      } else {
        const allFailed = job.results.length > 0 && job.results.every((r) => r.status === "error");
        job.status = allFailed ? "failed" : "completed";
        if (allFailed) {
          job.error = job.results.find((r) => r.error)?.error || "All curriculum units failed.";
        }
      }
      job.progress = 100;
      job.completedAt = Date.now();
      job.updatedAt = Date.now();
      jobs[idx] = job;
      writeNotesJobsStore(jobs);
    }
  } finally {
    activeNotesWorkers.delete(jobId);
  }
}

export function createNotesGenerationJob(params: {
  userId: string;
  sessionId: string;
  siteName?: string;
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
    targetSiteId: params.targetSiteId || "",
    urlBasePrefix: (params.urlBasePrefix || "").trim().replace(/\/+$/, ""),
    publishMode: params.publishMode === "publish" ? "publish" : "draft",
    publisherId: publisher.id,
    publisherName: publisher.display_name,
    personaId: params.personaId || "",
    personaInstructions: params.personaInstructions || "",
    publisherProfile: publisher,
    modelMode: params.modelMode || "balanced",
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
        title: `${hierarchy.grade} ${hierarchy.subject}: ${u.title}`,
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
        mediaCount: u.mediaIds.length,
      };
    }),
    createdAt: now,
    updatedAt: now,
  };

  const jobs = readNotesJobsStore();
  jobs.unshift(record);
  writeNotesJobsStore(jobs.slice(0, 60));

  setImmediate(() => {
    processNotesJob(jobId).catch((e) => console.error("[NotesJobWorker] Error:", e));
  });

  return toPublicNotesJob(record);
}

export function listNotesGenerationJobs(userId: string, includeAll = false): NotesGenerationJob[] {
  const jobs = readNotesJobsStore();
  return jobs
    .filter((j) => includeAll || j.userId === userId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(toPublicNotesJob);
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
  for (const job of jobs) {
    if (!job.cancelled && (job.status === "pending" || job.status === "processing")) {
      setImmediate(() => {
        processNotesJob(job.id).catch((e) => console.error("[NotesJobWorker] Resume error:", e));
      });
    }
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
