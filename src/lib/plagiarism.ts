import { callGeminiApi, withRetry, safeParseJson } from "./gemini";
import { analyzeSEO } from "./seoUtils";
import {
  ApiOptimizationSettings,
  ArticleDraft,
  LiveAuditInternalMatch,
  LiveAuditWebSource,
  LiveContentAuditResult,
} from "../types";

export interface ContentAnalysisCheckResult {
  uniquenessScore: number;
  seoScore: number;
  aiSearchScore: number;
  plagiarismScore: number;
  aiScore: number;
  report: string;
  liveAudit: LiveContentAuditResult;
}

export interface RunLiveContentAuditParams {
  title?: string;
  content: string;
  seoKeywords?: string[];
  targetWordCount?: number | null;
  currentDraftId?: string;
  allDrafts?: ArticleDraft[];
  optimization?: ApiOptimizationSettings;
}

const DEFAULT_AUDIT_OPTIMIZATION: ApiOptimizationSettings = {
  level: "balanced",
  dailyTokenBudget: 0,
  autoFlashForUtilities: true,
  enableCaching: true,
  maxArticleTokens: 1500,
  maxUtilityTokens: 500,
  contextLimit: 3200,
};

/**
 * Strips scripts, styles, lesson navigation blocks, publisher bio footers, and HTML tags
 * so live web & internal duplicate checks compare real article prose rather than site boilerplate.
 */
export function extractCleanBodyText(rawHtmlOrText: string): string {
  if (!rawHtmlOrText || typeof rawHtmlOrText !== "string") return "";

  let cleaned = rawHtmlOrText
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<nav\b[^>]*class=["'][^"']*lesson-navigation[^"']*["'][^>]*>[\s\S]*?<\/nav>/gi, " ")
    .replace(/<div\b[^>]*class=["'][^"']*lesson-navigation[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, " ")
    // Strip trailing publisher bio footers before comparing body text
    .replace(/<(?:p|div|footer)\b[^>]*>\s*(?:Compiled and reviewed for|Written and compiled by|Editor['’]s Note:)[\s\S]*$/i, " ")
    .replace(/(?:Compiled and reviewed for|Written and compiled by)[\s\S]*$/i, " ")
    // Keep sentence boundaries when stripping block tags
    .replace(/<\/(?:p|div|h[1-6]|li|tr|blockquote|section|article)>/gi, ". ")
    .replace(/<br\s*\/?>/gi, ". ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();

  return cleaned;
}

/**
 * Extracts up to 4 distinctive 12–28 word sentences evenly spaced across the article
 * (intro, early body, late body, closing) for live Google Search comparison.
 */
export function extractDistinctiveExcerpts(cleanText: string, maxExcerpts = 4): string[] {
  if (!cleanText) return [];

  const rawSentences = cleanText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => {
      const words = s.split(/\s+/).filter(Boolean);
      if (words.length < 11 || words.length > 34) return false;
      const lower = s.toLowerCase();
      if (
        lower.startsWith("frequently asked questions") ||
        lower.startsWith("previous lesson") ||
        lower.startsWith("next lesson") ||
        lower.startsWith("table of contents")
      ) {
        return false;
      }
      return true;
    });

  if (rawSentences.length === 0) {
    const fallbackWords = cleanText.split(/\s+/).filter(Boolean);
    if (fallbackWords.length >= 8) {
      return [fallbackWords.slice(0, Math.min(24, fallbackWords.length)).join(" ")];
    }
    return [];
  }

  if (rawSentences.length <= maxExcerpts) {
    return rawSentences;
  }

  const picked: string[] = [];
  const usedIndices = new Set<number>();
  for (let i = 0; i < maxExcerpts; i++) {
    const idx = Math.min(
      rawSentences.length - 1,
      Math.round((i * (rawSentences.length - 1)) / Math.max(1, maxExcerpts - 1))
    );
    if (!usedIndices.has(idx)) {
      usedIndices.add(idx);
      picked.push(rawSentences[idx]);
    }
  }
  return picked;
}

function buildShingles(text: string, shingleSize = 5): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 0);

  const shingles = new Set<string>();
  if (words.length < shingleSize) return shingles;

  for (let i = 0; i <= words.length - shingleSize; i++) {
    shingles.add(words.slice(i, i + shingleSize).join(" "));
  }
  return shingles;
}

/**
 * Deterministic 5-gram shingle comparison against all other saved drafts/posts
 * to catch duplicate articles or SEO topic cannibalization at zero token cost.
 */
export function computeInternalArchiveOverlap(
  cleanText: string,
  currentDraftId?: string,
  allDrafts: ArticleDraft[] = []
): { internalOverlapPct: number; internalMatches: LiveAuditInternalMatch[] } {
  const currentShingles = buildShingles(cleanText, 5);
  if (currentShingles.size < 8 || !Array.isArray(allDrafts) || allDrafts.length === 0) {
    return { internalOverlapPct: 0, internalMatches: [] };
  }

  const matches: LiveAuditInternalMatch[] = [];

  for (const draft of allDrafts) {
    if (!draft || draft.id === currentDraftId) continue;
    const versions = Array.isArray(draft.versions) ? draft.versions : [];
    const activeVersion =
      versions.find((v) => v.id === draft.activeVersionId) || versions[0];
    if (!activeVersion?.content) continue;

    const otherBody = extractCleanBodyText(activeVersion.content);
    const otherShingles = buildShingles(otherBody, 5);
    if (otherShingles.size < 8) continue;

    let intersection = 0;
    const smaller = currentShingles.size <= otherShingles.size ? currentShingles : otherShingles;
    const larger = currentShingles.size <= otherShingles.size ? otherShingles : currentShingles;

    for (const s of smaller) {
      if (larger.has(s)) intersection++;
    }

    if (intersection < 3) continue;

    const similarityPct = Math.min(
      100,
      Math.round((intersection / Math.max(1, currentShingles.size)) * 100)
    );

    if (similarityPct >= 8) {
      matches.push({
        draftId: draft.id,
        title: (activeVersion.title || "Untitled Draft").slice(0, 110),
        similarityPct,
        status: draft.status || activeVersion.status || "draft",
      });
    }
  }

  matches.sort((a, b) => b.similarityPct - a.similarityPct);
  const topMatches = matches.slice(0, 3);
  const maxOverlap = topMatches.length > 0 ? topMatches[0].similarityPct : 0;

  return {
    internalOverlapPct: maxOverlap,
    internalMatches: topMatches,
  };
}

export function extractWebSourcesFromGrounding(groundingMetadata: any): LiveAuditWebSource[] {
  const chunks = Array.isArray(groundingMetadata?.groundingChunks)
    ? groundingMetadata.groundingChunks
    : [];

  const seenUrls = new Set<string>();
  const sources: LiveAuditWebSource[] = [];

  for (const chunk of chunks) {
    const uri = typeof chunk?.web?.uri === "string" ? chunk.web.uri.trim() : "";
    if (!uri || !/^https?:\/\//i.test(uri)) continue;

    const normalizedKey = uri.replace(/#.*$/, "");
    if (seenUrls.has(normalizedKey)) continue;
    seenUrls.add(normalizedKey);

    let domain = "web";
    try {
      domain = new URL(uri).hostname.replace(/^www\./i, "");
    } catch {
      domain = "web";
    }

    const rawTitle =
      typeof chunk?.web?.title === "string" && chunk.web.title.trim()
        ? chunk.web.title.trim()
        : domain;

    sources.push({
      title: rawTitle.slice(0, 120),
      url: uri,
      domain,
    });

    if (sources.length >= 6) break;
  }

  return sources;
}

export async function runLiveContentAudit(
  params: RunLiveContentAuditParams
): Promise<ContentAnalysisCheckResult> {
  const {
    title = "",
    content,
    seoKeywords = [],
    targetWordCount,
    currentDraftId,
    allDrafts = [],
    optimization = DEFAULT_AUDIT_OPTIMIZATION,
  } = params;

  const cleanBody = extractCleanBodyText(content);
  const excerpts = extractDistinctiveExcerpts(cleanBody, 4);

  // 1. Deterministic local on-page SEO evaluation
  const localSeo = analyzeSEO(title, content, seoKeywords, targetWordCount);

  // 2. Deterministic internal archive 5-gram duplicate / cannibalization check
  const { internalOverlapPct, internalMatches } = computeInternalArchiveOverlap(
    cleanBody,
    currentDraftId,
    allDrafts
  );

  // Short-lived 6h cache for identical body audits to avoid repeat Search Grounding calls
  const auditCacheKey = `gemini_cache_liveAudit_v2_${title.slice(0, 50)}_${cleanBody.length}_${cleanBody.slice(0, 120)}_${cleanBody.slice(-120)}`;
  if (optimization.enableCaching !== false) {
    try {
      const rawCached = localStorage.getItem(auditCacheKey);
      if (rawCached) {
        const parsedCache = JSON.parse(rawCached);
        if (parsedCache?.timestamp && Date.now() - parsedCache.timestamp < 6 * 60 * 60 * 1000 && parsedCache?.data) {
          return parsedCache.data;
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  // 3. Live Google Search Grounding audit via Gemini (Flash-Lite / free daily tier first)
  const excerptLimit = Math.max(1200, Math.min(3000, optimization.contextLimit || 2200));
  const targetKeywordsText =
    seoKeywords.length > 0 ? seoKeywords.slice(0, 6).join(", ") : "(none specified)";

  const excerptsBlock =
    excerpts.length > 0
      ? excerpts.map((s, idx) => `${idx + 1}. "${s}"`).join("\n")
      : `"${cleanBody.slice(0, 220)}"`;

  const prompt = `Use Google Search to perform a concise live web originality, SERP SEO, and AI Search (AIO) audit on this article.

Article Title: ${title || "Untitled Article"}
Target Keywords: ${targetKeywordsText}

Key Excerpts to Search:
${excerptsBlock}

Article Body Sample:
${cleanBody.slice(0, excerptLimit)}

CRITICAL SCORING RULES:
- For webOverlapPct, uniquenessScore, and matchedPhrases: ONLY flag copied multi-word clauses or full sentences (8+ words) that match external web pages verbatim or near-verbatim.
- NEVER count short topic keywords, official document names, or proper nouns (e.g., "TSC Practicing Certificate", "Teacher Professional Development (TPD)", "T-Learn platform") as copied phrases or web overlap. If prose is original despite sharing normal topic terminology, webOverlapPct should be low (e.g. 0–12) and uniquenessScore high (e.g. 88–99).
- For competitorGaps, list concrete, factual subtopics, tables, procedures, or FAQs found in top-ranking SERP pages that would meaningfully strengthen this article.

Return ONLY valid raw JSON (no markdown code fences) with these exact keys:
{
  "webOverlapPct": <number 0-100>,
  "uniquenessScore": <number 0-100>,
  "webSeoScore": <number 0-100>,
  "webAiSearchScore": <number 0-100>,
  "aiHumanScore": <number 0-100>,
  "matchedPhrases": [<up to 4 verbatim/near-verbatim 8+ word sentences/clauses matching live web pages, or []>],
  "competitorGaps": [<up to 4 missing subtopics/tables/FAQs vs top SERP results>],
  "report": "<2 concise actionable sentences>"
}`;

  const response = await withRetry(() =>
    callGeminiApi(
      {
        contents: prompt,
        taskType: "audit",
        // IMPORTANT: Do NOT set responseSchema or responseMimeType when using tools: [{ googleSearch: {} }]
        config: {
          tools: [{ googleSearch: {} }],
        },
      },
      optimization
    )
  );

  const webSources = extractWebSourcesFromGrounding(response.groundingMetadata);
  const hasSearchQueries =
    Array.isArray(response.groundingMetadata?.webSearchQueries) &&
    response.groundingMetadata.webSearchQueries.length > 0;
  const auditMode: "live_web" | "ai_only" =
    webSources.length > 0 || hasSearchQueries ? "live_web" : "ai_only";

  let parsed: any = null;
  let fallbackProseReport = "";
  try {
    parsed = safeParseJson(response.text, "Live content analysis");
  } catch {
    // Graceful recovery if Search Grounding returned natural narrative text instead of pure JSON
    fallbackProseReport = (response.text || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 420);
  }

  const rawOverlap = Number(parsed?.webOverlapPct);
  const webOverlapPct = Number.isFinite(rawOverlap)
    ? Math.max(0, Math.min(100, Math.round(rawOverlap)))
    : 4;

  const rawUnique = Number(parsed?.uniquenessScore);
  const webUniquenessScore = Number.isFinite(rawUnique)
    ? Math.max(0, Math.min(100, Math.round(rawUnique)))
    : Math.max(0, Math.min(100, 100 - webOverlapPct));

  // Reconcile if both exist and diverge wildly
  const finalUniqueness =
    Number.isFinite(rawOverlap) && Number.isFinite(rawUnique)
      ? Math.max(0, Math.min(100, Math.round((webUniquenessScore + (100 - webOverlapPct)) / 2)))
      : webUniquenessScore;

  const rawWebSeo = Number(parsed?.webSeoScore);
  const webSeoScore = Number.isFinite(rawWebSeo)
    ? Math.max(0, Math.min(100, Math.round(rawWebSeo)))
    : localSeo.score;

  // Blend deterministic on-page SEO checks with live SERP competitiveness
  const internalCannibalPenalty = internalOverlapPct >= 60 ? 6 : internalOverlapPct >= 35 ? 3 : 0;
  const blendedSeoScore = Math.max(
    0,
    Math.min(100, Math.round(webSeoScore * 0.55 + localSeo.score * 0.45) - internalCannibalPenalty)
  );

  const rawAiSearch = Number(parsed?.webAiSearchScore);
  const aiSearchScore = Number.isFinite(rawAiSearch)
    ? Math.max(0, Math.min(100, Math.round(rawAiSearch)))
    : Math.max(70, Math.min(98, localSeo.hasFaq ? localSeo.score + 2 : localSeo.score - 5));

  const aiHumanScore = Number.isFinite(Number(parsed?.aiHumanScore))
    ? Math.max(0, Math.min(100, Math.round(Number(parsed.aiHumanScore))))
    : 90;

  const matchedPhrases: string[] = Array.isArray(parsed?.matchedPhrases)
    ? parsed.matchedPhrases
        .filter((p: any) => typeof p === "string" && p.trim().length > 0)
        .map((p: string) => p.trim().slice(0, 180))
        .slice(0, 4)
    : [];

  const parsedGaps: string[] = Array.isArray(parsed?.competitorGaps)
    ? parsed.competitorGaps
        .filter((g: any) => typeof g === "string" && g.trim().length > 0)
        .map((g: string) => g.trim().slice(0, 200))
        .slice(0, 4)
    : [];

  // If AI gave no gaps, surface the top deterministic on-page SEO suggestion if any
  const competitorGaps =
    parsedGaps.length > 0 ? parsedGaps : localSeo.suggestions.slice(0, 2);

  let report =
    typeof parsed?.report === "string" && parsed.report.trim()
      ? parsed.report.trim().slice(0, 600)
      : fallbackProseReport ||
        `Checked against ${webSources.length > 0 ? `${webSources.length} live web sources` : "search index"} with ${finalUniqueness}% estimated web originality.`;

  if (internalOverlapPct >= 25 && internalMatches[0]) {
    report = `${report} Internal check: ${internalOverlapPct}% phrase overlap with "${internalMatches[0].title}".`.trim();
  }

  const liveAudit: LiveContentAuditResult = {
    auditedAt: Date.now(),
    mode: auditMode,
    webUniquenessScore: finalUniqueness,
    webOverlapPct,
    internalOverlapPct,
    seoScore: blendedSeoScore,
    aiSearchScore,
    report,
    matchedPhrases,
    competitorGaps,
    webSources,
    internalMatches,
  };

  const auditResult: ContentAnalysisCheckResult = {
    uniquenessScore: finalUniqueness,
    seoScore: blendedSeoScore,
    aiSearchScore,
    plagiarismScore: webOverlapPct,
    aiScore: aiHumanScore,
    report,
    liveAudit,
  };

  if (optimization.enableCaching !== false) {
    try {
      localStorage.setItem(auditCacheKey, JSON.stringify({ data: auditResult, timestamp: Date.now() }));
    } catch {
      // ignore storage quota errors
    }
  }

  return auditResult;
}

export async function checkPlagiarism(
  content: string,
  optimization: ApiOptimizationSettings = DEFAULT_AUDIT_OPTIMIZATION
): Promise<ContentAnalysisCheckResult> {
  return runLiveContentAudit({
    content,
    optimization,
  });
}
