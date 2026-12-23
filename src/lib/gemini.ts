import {
  ApiOptimizationSettings,
  AiType as Type,
  ArticleGenerationOptions,
  FaqItem,
  LiveContentAuditResult,
  PublishedCatalogEntry,
  RelatedLinksOrganizationStyle,
} from "../types";
import { unifiedAiCall, logApiUsage, withRetry, checkBudget } from "./ai";
import {
  AiTaskType,
  DEFAULT_API_OPTIMIZATION_SETTINGS,
  mergeOptimizationSettings,
  stripHtmlForPrompt,
} from "./aiOptimization";
import { DEFAULT_GENERATION_OPTIONS, getPurposeLabel } from "./articlePresets";
import {
  EDITORIAL_RESPONSE_SCHEMA,
  EDITORIAL_SYSTEM_INSTRUCTION,
  buildEditorialUserPrompt,
  formatCurrentDateKenyan,
  mapPurposeToEditorialPostType,
  markdownToWpHtml,
  normalizeContentScores,
} from "./editorialConfig";
import {
  appendPublisherFooterToMarkdown,
  resolvePublisherById,
} from "./publishers";
import {
  buildOrganizedRelatedLinksHtml,
  replaceOrInjectRelatedLinksHtml,
} from "./publishedCatalog";
import {
  buildCommunityCtaHtml,
  formatPromptSocialLinksContext,
  replaceOrInjectCommunityCtaHtml,
} from "./socialLinks";
import { CommunitySocialLinks } from "../types";
import { buildDownloadCardsHtml } from "./resourceMasterHub";

export { logApiUsage, withRetry, checkBudget };

// Optimization 1: Bounded 24h Local Caching with LRU Eviction
const CACHE_PREFIX = "gemini_cache_";
const MAX_CACHE_ENTRIES = 60;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function hashCachePayload(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

const getCacheKey = (fnName: string, params: any) => {
  const serialized = JSON.stringify(params ?? "");
  return `${CACHE_PREFIX}${fnName}_${hashCachePayload(serialized)}`;
};

function pruneCacheIfNeeded() {
  try {
    const entries: { key: string; timestamp: number }[] = [];
    const now = Date.now();
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(CACHE_PREFIX)) continue;
      try {
        const parsed = JSON.parse(localStorage.getItem(key) || "{}");
        const ts = Number(parsed?.timestamp || 0);
        if (!ts || now - ts >= CACHE_TTL_MS) {
          localStorage.removeItem(key);
        } else {
          entries.push({ key, timestamp: ts });
        }
      } catch {
        localStorage.removeItem(key);
      }
    }
    if (entries.length >= MAX_CACHE_ENTRIES) {
      entries.sort((a, b) => a.timestamp - b.timestamp);
      const removeCount = entries.length - MAX_CACHE_ENTRIES + 5;
      for (let i = 0; i < removeCount && i < entries.length; i++) {
        localStorage.removeItem(entries[i].key);
      }
    }
  } catch {
    // Ignore localStorage unavailability
  }
}

function getCachedResponse<T = any>(key: string): T | null {
  try {
    const cached = localStorage.getItem(key);
    if (!cached) return null;
    const { data, timestamp } = JSON.parse(cached);
    if (Date.now() - Number(timestamp || 0) < CACHE_TTL_MS) {
      return data as T;
    }
    localStorage.removeItem(key);
  } catch {
    // Ignore corrupt cache entries
  }
  return null;
}

function setCachedResponse(key: string, data: any) {
  try {
    pruneCacheIfNeeded();
    localStorage.setItem(key, JSON.stringify({ data, timestamp: Date.now() }));
  } catch {
    // On QuotaExceededError, clear old cache entries once and retry
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k?.startsWith(CACHE_PREFIX)) keys.push(k);
      }
      keys.slice(0, Math.ceil(keys.length / 2)).forEach((k) => localStorage.removeItem(k));
      localStorage.setItem(key, JSON.stringify({ data, timestamp: Date.now() }));
    } catch {
      // Skip cache write silently
    }
  }
}

async function withCache<T>(
  enableCaching: boolean | undefined,
  fnName: string,
  cachePayload: any,
  compute: () => Promise<T>
): Promise<T> {
  if (enableCaching !== false) {
    const key = getCacheKey(fnName, cachePayload);
    const hit = getCachedResponse<T>(key);
    if (hit !== null) return hit;
    const result = await compute();
    setCachedResponse(key, result);
    return result;
  }
  return compute();
}

export function safeParseJson<T = any>(rawText: string | undefined | null, context = "AI response"): T {
  if (!rawText || !rawText.trim()) {
    throw new Error(`${context}: Empty response received from AI.`);
  }

  let cleaned = rawText.trim();
  cleaned = cleaned
    .replace(/^```(?:json)?\s*[\r\n]*/i, "")
    .replace(/[\r\n]*```\s*$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBracket = cleaned.indexOf("[");
    const firstBrace = cleaned.indexOf("{");
    let start = -1;
    let end = -1;

    if (firstBracket !== -1 && (firstBrace === -1 || firstBracket < firstBrace)) {
      start = firstBracket;
      end = cleaned.lastIndexOf("]");
    } else if (firstBrace !== -1) {
      start = firstBrace;
      end = cleaned.lastIndexOf("}");
    }

    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {
        // Fall through
      }
    }

    throw new Error(`${context}: Received incomplete or invalid JSON from AI. Please try again.`);
  }
}

export async function callGeminiApi(
  params: {
    contents: any;
    model?: string;
    config?: any;
    generationConfig?: any;
    taskType?: AiTaskType;
    targetWordCount?: number;
  },
  optimization?: ApiOptimizationSettings
): Promise<{ text: string; usage: any; candidates?: any[]; groundingMetadata?: any }> {
  const opt = mergeOptimizationSettings(optimization || DEFAULT_API_OPTIMIZATION_SETTINGS);

  const result = await unifiedAiCall({
    contents: params.contents,
    model: params.model,
    config: params.generationConfig || params.config,
    optimization: opt,
    taskType: params.taskType || "utility",
    targetWordCount: params.targetWordCount,
  });

  return {
    ...result,
    candidates: result.candidates || [],
    groundingMetadata: result.groundingMetadata || null,
  };
}

const DEFAULT_OPT: ApiOptimizationSettings = DEFAULT_API_OPTIMIZATION_SETTINGS;

function resolveArticleOptions(options?: Partial<ArticleGenerationOptions>): ArticleGenerationOptions {
  return {
    ...DEFAULT_GENERATION_OPTIONS,
    ...(options || {}),
    targetWordCount: Math.max(400, Math.min(5000, Number(options?.targetWordCount || DEFAULT_GENERATION_OPTIONS.targetWordCount))),
  };
}

async function conductEvergreenResearch(
  subject: string,
  purposeLabel: string,
  targetWordCount: number,
  optimization: ApiOptimizationSettings
): Promise<string> {
  const opt = mergeOptimizationSettings(optimization);
  if (opt.level === "cost") return "";
  try {
    const cleanSubject = (subject || "").trim().slice(0, 450);
    if (!cleanSubject) return "";

    return await withCache(
      opt.enableCaching,
      "conductEvergreenResearch_v2",
      { cleanSubject, purposeLabel, targetWordCount },
      async () => {
        const researchPrompt = `Research and compile concise verified factual source notes (RAW_FACTS) for a Kenyan education ${purposeLabel} (~${targetWordCount}w) on: "${cleanSubject}".
Include ONLY verifiable details found via search:
1. Official agency (TSC, KNEC, Ministry of Education, KICD, KUCCPS, HELB/HEF, KNQA) and exact official portal URLs.
2. Verified dates, deadlines, KES figures/fees, T-Scale grades, USSD/SMS/Paybill codes, and circular numbers.
3. Eligibility rules, step-by-step procedures, and verification or employer-check steps.
4. Concrete real-world edge cases (processing delays, ID/name/subject mismatches, rejected uploads, common portal error messages) and 4–5 factual FAQs.
Format concisely as bulleted notes. Never invent unverified dates or URLs.`;

        const res = await callGeminiApi(
          {
            contents: researchPrompt,
            taskType: "research",
            config: {
              tools: [{ googleSearch: {} }],
            },
          },
          opt
        );
        return (res.text || "").trim().slice(0, 5000);
      }
    );
  } catch (err) {
    console.warn("Search-grounded RAW_FACTS pre-pass skipped:", err);
    return "";
  }
}

function normalizeEditorialArticleResult(
  raw: any,
  opts: ArticleGenerationOptions,
  fallbackTopic?: string
) {
  if (raw && typeof raw.error === "string" && raw.error.trim().length > 0) {
    throw new Error(raw.error.trim());
  }

  const title = (raw?.post_h1 || raw?.title || fallbackTopic || "Kenyan Education Update").trim();
  const seoTitle = (raw?.seo_title || title).trim().slice(0, 65);
  const rawSlug = (raw?.url_slug || seoTitle || title)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 75);
  const excerpt = (raw?.meta_description || raw?.excerpt || "").trim();

  const rawMarkdownBody = typeof raw?.article_markdown === "string" ? raw.article_markdown.trim() : "";
  const rawHtmlFallback = typeof raw?.content === "string" ? raw.content.trim() : "";
  if (!rawMarkdownBody && !rawHtmlFallback) {
    throw new Error("Insufficient raw facts provided. Please supply specific dates, figures, or circular details.");
  }

  const publisher = resolvePublisherById(opts.publisherId);
  const postType = mapPurposeToEditorialPostType(opts.purpose, opts.targetWordCount);
  const siteName = opts.siteName || "Teacher.co.ke";

  const combinedMarkdown = rawMarkdownBody
    ? appendPublisherFooterToMarkdown(rawMarkdownBody, publisher, postType, siteName)
    : "";

  const htmlContent = combinedMarkdown
    ? markdownToWpHtml(combinedMarkdown)
    : `${rawHtmlFallback}\n\n${markdownToWpHtml(appendPublisherFooterToMarkdown("", publisher, postType, siteName))}`.trim();

  const faqs: FaqItem[] = Array.isArray(raw?.faqs)
    ? raw.faqs
        .filter((f: any) => f && typeof f.question === "string" && f.question.trim() && typeof f.answer === "string" && f.answer.trim())
        .map((f: any) => ({ question: f.question.trim(), answer: f.answer.trim() }))
    : [];

  const kwSeed = opts.targetKeyword?.trim();
  const rawKeywords = Array.isArray(raw?.seoKeywords) ? raw.seoKeywords.filter((k: any) => typeof k === "string" && k.trim()) : [];
  const seoKeywords = Array.from(new Set([...(kwSeed ? [kwSeed] : []), ...rawKeywords])).slice(0, 10);

  const imageSuggestions =
    Array.isArray(raw?.imageSuggestions) && raw.imageSuggestions.length > 0
      ? raw.imageSuggestions
      : [
          {
            type: "ai" as const,
            description: `Editorial hero illustration for ${title}`,
            prompt: `Clean documentary editorial photograph of a Kenyan secondary school classroom and education administrators, natural daylight, sharp focus`,
          },
          {
            type: "search" as const,
            description: `${kwSeed || title} official Kenyan education portal screenshot`,
          },
          {
            type: "screenshot" as const,
            description: `Official circular or portal verification guide for ${kwSeed || title}`,
          },
        ];

  return {
    title,
    seoTitle,
    urlSlug: rawSlug,
    excerpt,
    content: htmlContent,
    articleMarkdown: combinedMarkdown,
    faqs,
    siteName,
    publisherId: publisher.id,
    publisherName: publisher.display_name,
    seoKeywords,
    tags: Array.isArray(raw?.tags) && raw.tags.length > 0 ? raw.tags : seoKeywords.slice(0, 5),
    categories: Array.isArray(raw?.categories) && raw.categories.length > 0 ? raw.categories : ["Education News"],
    imageSuggestions,
    scores: normalizeContentScores(raw?.scores),
    socialMediaSnippets: Array.isArray(raw?.socialMediaSnippets) ? raw.socialMediaSnippets : [],
  };
}

export async function generateEducationArticle(
  topic?: string,
  personaInstructions?: string,
  optimization: ApiOptimizationSettings = DEFAULT_OPT,
  options?: Partial<ArticleGenerationOptions>
) {
  const opt = mergeOptimizationSettings(optimization);
  const opts = resolveArticleOptions(options);
  const postType =
    opts.postTypeOverride || mapPurposeToEditorialPostType(opts.purpose, opts.targetWordCount);
  const siteName = opts.siteName || "Teacher.co.ke";
  const targetKeyword = (opts.targetKeyword || topic || "Kenyan education updates").trim();
  const providedRawFacts = (opts.rawFacts || "").trim();
  const publisher = resolvePublisherById(opts.publisherId);

  const cachePayload = {
    topic,
    personaInstructions,
    level: opt.level,
    purpose: opts.purpose,
    postType,
    targetWordCount: opts.targetWordCount,
    evergreenResearch: opts.evergreenResearch,
    siteName,
    targetKeyword,
    secondaryKeywords: opts.secondaryKeywords || "",
    faqPrompts: opts.faqPrompts || "",
    internalLinkTarget: opts.internalLinkTarget || "",
    providedRawFacts,
    strictRawFacts: opts.strictRawFacts,
    publisherId: publisher.id,
  };

  return withCache(opt.enableCaching, "generateEducationArticle_v5", cachePayload, async () => {
    let rawFactsPayload = providedRawFacts;
    // Only invoke separate research pre-pass when evergreenResearch is explicitly requested
    // or when evergreenResearch is enabled on very thin notes (< 180 chars)
    if (opts.evergreenResearch && !opts.strictRawFacts && opt.level !== "cost" && providedRawFacts.length < 180) {
      const subject = providedRawFacts
        ? `${topic || targetKeyword} (${providedRawFacts.slice(0, 180)})`
        : topic || targetKeyword || "Trending Kenyan education policies (TSC, CBC, KNEC)";
      const researched = await conductEvergreenResearch(
        subject,
        getPurposeLabel(opts.purpose),
        opts.targetWordCount,
        opt
      );
      if (researched) {
        rawFactsPayload = providedRawFacts
          ? `${providedRawFacts}\n\nADDITIONAL VERIFIED SEARCH NOTES:\n${researched}`
          : researched;
      }
    }

    if (!rawFactsPayload && topic) {
      rawFactsPayload = `- Editorial Topic: ${topic.trim()}\n- Target Keyword: ${targetKeyword}\n- Grounding Note: Do NOT invent specific dates, circular numbers, fees, or URLs, and do NOT emit bracketed placeholders like [Verify latest official circular]. Where a specific detail is not confirmed, state plainly in natural prose what remains unconfirmed and direct readers to the relevant official Kenyan education portal or circular.`;
    }

    const extraNotesParts = [
      opts.secondaryKeywords ? `SECONDARY_KEYWORDS: ${opts.secondaryKeywords}` : "",
    ].filter(Boolean);

    const userPrompt = buildEditorialUserPrompt({
      siteName,
      postType,
      targetKeyword,
      currentDate: formatCurrentDateKenyan(),
      rawFacts: rawFactsPayload,
      targetWordCount: opts.targetWordCount,
      personaInstructions,
      extraNotes: extraNotesParts.join("\n") || undefined,
      publisherName: publisher.display_name,
      publisherExpertise: publisher.expertise_summary,
      faqPrompts: opts.faqPrompts,
      internalLinkTarget: opts.internalLinkTarget,
    });

    const response = await callGeminiApi(
      {
        contents: userPrompt,
        taskType: opts.targetWordCount <= 750 ? "article_short" : "article_long",
        targetWordCount: opts.targetWordCount,
        config: {
          systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
          ...(!opts.strictRawFacts && !opts.evergreenResearch && opt.enableSearchGrounding ? { tools: [{ googleSearch: {} }] } : {}),
          responseMimeType: "application/json",
          responseSchema: EDITORIAL_RESPONSE_SCHEMA,
        },
      },
      opt
    );

    const text = response.text;
    if (!text) throw new Error("No content generated");
    const parsed = safeParseJson(text, "Failed to parse article data");
    return normalizeEditorialArticleResult(parsed, opts, topic || targetKeyword);
  });
}

export async function generateArticleVariation(
  originalArticle: { title: string; content: string },
  brandVoice?: string,
  optimization: ApiOptimizationSettings = DEFAULT_OPT
) {
  const opt = mergeOptimizationSettings(optimization);
  const cleanSnippet = stripHtmlForPrompt(originalArticle.content, Math.max(1200, opt.contextLimit * 2));

  return withCache(
    opt.enableCaching,
    "generateArticleVariation_v2",
    { title: originalArticle.title, cleanSnippet: cleanSnippet.slice(0, 600), brandVoice, level: opt.level },
    async () => {
      const prompt = `Rewrite article V2 preserving verified facts cleanly. Voice: ${brandVoice || "neutral"}. Title: ${originalArticle.title}\nSource text: ${cleanSnippet}`;

      const response = await callGeminiApi(
        {
          contents: prompt,
          taskType: "article_long",
          targetWordCount: 1200,
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                content: { type: Type.STRING, description: "HTML content with natural flow. Only inner tags like <h2>, <p>, <ul>." },
                excerpt: { type: Type.STRING },
                seoKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
                tags: { type: Type.ARRAY, items: { type: Type.STRING } },
                categories: { type: Type.ARRAY, items: { type: Type.STRING } },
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
              required: ["title", "content", "excerpt", "seoKeywords", "tags", "categories", "scores"],
            },
          },
        },
        opt
      );

      const text = response.text;
      if (!text) throw new Error("No variation generated");
      const parsed = safeParseJson(text, "Failed to parse article variation data");
      return {
        ...parsed,
        scores: normalizeContentScores(parsed?.scores),
      };
    }
  );
}

export async function generateInternalLinkSuggestions(
  article: { title: string; content: string },
  allArticles: { title: string; url: string }[],
  optimization: ApiOptimizationSettings = DEFAULT_OPT
) {
  const opt = mergeOptimizationSettings(optimization);
  const cleanSnippet = stripHtmlForPrompt(article.content, opt.contextLimit);
  const candidates = allArticles.slice(0, 35);

  return withCache(
    opt.enableCaching,
    "generateInternalLinkSuggestions_v2",
    { title: article.title, cleanSnippet: cleanSnippet.slice(0, 500), candidatesCount: candidates.length },
    async () => {
      const prompt = `Suggest 3 relevant internal links for:
Title: ${article.title}
Content: ${cleanSnippet}

Available:
${candidates.map((a) => `- ${a.title}: ${a.url}`).join("\n")}

Return exact anchor phrase from content, URL, and short reason.`;

      const response = await callGeminiApi(
        {
          contents: prompt,
          taskType: "utility",
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  text: { type: Type.STRING },
                  url: { type: Type.STRING },
                  reason: { type: Type.STRING },
                },
                required: ["text", "url", "reason"],
              },
            },
          },
        },
        opt
      );

      const text = response.text;
      if (!text) throw new Error("No internal links generated");
      return safeParseJson(text, "Internal link suggestions");
    }
  );
}

function localHeuristicInterlinks(
  title: string,
  allArticles: { id: string; title: string; type: string }[]
): { ids: string[]; topScore: number } {
  const currentWords = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .split(/\s+/)
    .filter((w) => w.length > 3);

  const scored = allArticles.map((art) => {
    const artWords = art.title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, "")
      .split(/\s+/)
      .filter((w) => w.length > 3);

    const intersection = artWords.filter((w) => currentWords.includes(w));
    let score = intersection.length;
    if (
      art.title.toLowerCase().includes(title.toLowerCase()) ||
      title.toLowerCase().includes(art.title.toLowerCase())
    ) {
      score += 5;
    }
    return { id: art.id, score };
  });

  const sorted = scored.sort((a, b) => b.score - a.score).slice(0, 3).filter((x) => x.score > 0);
  return {
    ids: sorted.map((x) => x.id),
    topScore: sorted[0]?.score || 0,
  };
}

export async function generateAutomaticInterlinkSuggestions(
  article: { title: string; content: string },
  allArticles: { id: string; title: string; type: string }[],
  optimization: ApiOptimizationSettings = DEFAULT_OPT
): Promise<string[]> {
  if (!allArticles || allArticles.length === 0) return [];
  const opt = mergeOptimizationSettings(optimization);
  const heuristic = localHeuristicInterlinks(article.title, allArticles);

  // Use zero-token deterministic matching whenever cost-saving or strong local matches exist
  if (opt.level === "cost" || (opt.conserveCredits && heuristic.ids.length >= 2 && heuristic.topScore >= 2)) {
    return heuristic.ids;
  }

  const cleanSnippet = stripHtmlForPrompt(article.content, 800);
  const articlesList = allArticles
    .slice(0, 30)
    .map((a) => `- ${a.id}: "${a.title}"`)
    .join("\n");

  try {
    return await withCache(
      opt.enableCaching,
      "autoInterlinks_v2",
      { title: article.title, count: allArticles.length },
      async () => {
        const prompt = `Pick 2-3 most relevant internal link IDs for "${article.title}" (${cleanSnippet.slice(0, 500)}):
${articlesList}`;

        const response = await callGeminiApi(
          {
            contents: prompt,
            taskType: "utility",
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
          },
          opt
        );

        const text = response.text;
        if (!text) return heuristic.ids;

        const ids = safeParseJson<string[]>(text, "Automated interlinking");
        if (Array.isArray(ids)) {
          const valid = ids.filter((id) => typeof id === "string" && allArticles.some((a) => a.id === id));
          return valid.length > 0 ? valid : heuristic.ids;
        }
        return heuristic.ids;
      }
    );
  } catch (error) {
    console.warn("AI automated interlinking failed, using local heuristic:", error);
    return heuristic.ids;
  }
}

export async function checkContentRefresh(
  article: { title: string; content: string },
  optimization: ApiOptimizationSettings = DEFAULT_OPT
) {
  const opt = mergeOptimizationSettings(optimization);
  const cleanSnippet = stripHtmlForPrompt(article.content, opt.contextLimit);

  return withCache(
    opt.enableCaching,
    "checkContentRefresh_v2",
    { title: article.title, cleanSnippet: cleanSnippet.slice(0, 500) },
    async () => {
      const prompt = `Analyze if this Kenyan education article needs a refresh:
Title: ${article.title}
Content: ${cleanSnippet}`;

      const response = await callGeminiApi(
        {
          contents: prompt,
          taskType: "utility",
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                needsRefresh: { type: Type.BOOLEAN },
                suggestions: { type: Type.STRING },
              },
              required: ["needsRefresh", "suggestions"],
            },
          },
        },
        opt
      );

      const text = response.text;
      if (!text) throw new Error("No refresh analysis generated");
      return safeParseJson(text, "Content refresh analysis");
    }
  );
}

export async function tweakSEOTitle(
  title: string,
  content: string,
  optimization: ApiOptimizationSettings = DEFAULT_OPT
) {
  const opt = mergeOptimizationSettings(optimization);
  const cleanSnippet = stripHtmlForPrompt(content, Math.min(opt.contextLimit, 1200));

  return withCache(
    opt.enableCaching,
    "tweakSEOTitle_v2",
    { title, cleanSnippet: cleanSnippet.slice(0, 400) },
    async () => {
      const prompt = `Suggest 5 concise high-CTR SEO titles (<=60 chars) for "${title}". Summary: ${cleanSnippet}`;

      const response = await callGeminiApi(
        {
          contents: prompt,
          taskType: "utility",
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
        },
        opt
      );

      const text = response.text;
      if (!text) throw new Error("No SEO titles generated");
      return safeParseJson(text, "SEO title suggestions");
    }
  );
}

export async function generateContentRepurposing(
  article: { title: string; content: string },
  platform: string,
  optimization: ApiOptimizationSettings = DEFAULT_OPT
) {
  const opt = mergeOptimizationSettings(optimization);
  const cleanSnippet = stripHtmlForPrompt(article.content, opt.contextLimit);

  return withCache(
    opt.enableCaching,
    "repurpose_v2",
    { title: article.title, platform, cleanSnippet: cleanSnippet.slice(0, 500) },
    async () => {
      const prompt = `Repurpose this article for ${platform} (concise engaging posts):
Title: ${article.title}
Content: ${cleanSnippet}`;

      const response = await callGeminiApi(
        {
          contents: prompt,
          taskType: "utility",
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  content: { type: Type.STRING },
                },
                required: ["content"],
              },
            },
          },
        },
        opt
      );

      const text = response.text;
      if (!text) throw new Error("No repurposed content generated");
      return safeParseJson(text, "Content repurposing");
    }
  );
}

export async function generateImage(prompt: string, optimization?: ApiOptimizationSettings) {
  const response = await withRetry(() =>
    callGeminiApi(
      {
        model: "gemini-3.1-flash-lite-image",
        taskType: "image",
        contents: { parts: [{ text: prompt }] },
        config: {
          imageConfig: {
            aspectRatio: "16:9",
          },
        },
      },
      optimization
    )
  );

  for (const part of response.candidates?.[0]?.content?.parts || []) {
    if (part.inlineData?.data) {
      const mime = part.inlineData.mimeType || "image/png";
      return `data:${mime};base64,${part.inlineData.data}`;
    }
  }
  throw new Error("No image generated");
}

export async function getTrendingTopics(
  filters?: { period: string; location: string; keywords: string; sortBy?: "recent" | "hits" | "traffic" },
  optimization: ApiOptimizationSettings = DEFAULT_OPT
) {
  const opt = mergeOptimizationSettings(optimization);
  const prompt = `List 5 trending Kenyan education topics. Location: ${filters?.location || "Kenya"}. Period: ${filters?.period || "24h"}. Focus: ${filters?.keywords || "TSC, CBC, KNEC, HELB"}.`;

  try {
    return await withCache(
      opt.enableCaching,
      "trendingTopics_v2",
      filters || {},
      async () => {
        const response = await callGeminiApi(
          {
            contents: prompt,
            taskType: "utility",
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    platform: { type: Type.STRING },
                    relevance: { type: Type.STRING },
                    description: { type: Type.STRING },
                  },
                  required: ["title", "platform", "relevance", "description"],
                },
              },
            },
          },
          opt
        );

        const text = response.text;
        if (!text) throw new Error("No trending topics found");
        return safeParseJson(text, "Trending topics");
      }
    );
  } catch (error) {
    console.warn("Gemini Trending Topics Error:", error);
    return [
      {
        title: "TSC Teacher Recruitment & Promotions",
        platform: "News",
        relevance: "High",
        description: "Latest updates on Teachers Service Commission recruitment and JSS deployment.",
      },
      {
        title: "CBC Grade 9 Assessment Guidelines",
        platform: "Google Trends",
        relevance: "High",
        description: "Parents and teachers searching for KNEC guidelines on Junior School assessments.",
      },
      {
        title: "HEF University Funding Model Updates",
        platform: "X (Twitter)",
        relevance: "Medium",
        description: "Scholarship and HELB loan application windows for college and university placements.",
      },
      {
        title: "Ministry of Education Term Dates & Circulars",
        platform: "Government Portal",
        relevance: "Medium",
        description: "Official school calendar updates, exam timetables, and fee guidelines.",
      },
      {
        title: "Digital Literacy Program Rollout",
        platform: "Education Portal",
        relevance: "Low",
        description: "New classroom digital learning resources and teacher ICT training.",
      },
    ];
  }
}

export async function getCompetitorAlerts(
  competitors: { name: string; url: string }[],
  optimization: ApiOptimizationSettings = DEFAULT_OPT
) {
  if (competitors.length === 0) return [];
  const opt = mergeOptimizationSettings(optimization);
  const competitorList = competitors.map((c) => `${c.name} (${c.url})`).join(", ");

  try {
    return await withCache(
      opt.enableCaching,
      "competitorAlerts_v2",
      { competitorList },
      async () => {
        const prompt = `Identify 3 trending Kenyan education topics likely covered by: ${competitorList}, with gap analysis and counter-strategy.`;

        const response = await callGeminiApi(
          {
            contents: prompt,
            taskType: "utility",
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    competitorName: { type: Type.STRING },
                    competitorUrl: { type: Type.STRING },
                    topic: { type: Type.STRING },
                    competitorArticleTitle: { type: Type.STRING },
                    publishedAt: { type: Type.STRING },
                    gapAnalysis: { type: Type.STRING },
                    counterContentStrategy: { type: Type.STRING },
                    suggestedTitle: { type: Type.STRING },
                    impactScore: { type: Type.NUMBER },
                  },
                  required: ["competitorName", "topic", "gapAnalysis", "counterContentStrategy", "suggestedTitle", "impactScore"],
                },
              },
            },
          },
          opt
        );

        const text = response.text;
        if (!text) return [];
        return safeParseJson(text, "Competitor alerts");
      }
    );
  } catch (error) {
    console.warn("Gemini Competitor Alerts Error:", error);
    return [];
  }
}

export async function generateArticleFromUrl(
  urls: string | string[],
  personaInstructions?: string,
  optimization: ApiOptimizationSettings = DEFAULT_OPT,
  options?: Partial<ArticleGenerationOptions>
) {
  const opt = mergeOptimizationSettings(optimization);
  const opts = resolveArticleOptions(options);
  const postType = mapPurposeToEditorialPostType(opts.purpose, opts.targetWordCount);
  const urlList = Array.isArray(urls) ? urls.join(", ") : urls;
  const researchDossier =
    opts.evergreenResearch && opt.level !== "cost"
      ? await conductEvergreenResearch(`Expand and fact-check topics covered in: ${urlList}`, getPurposeLabel(opts.purpose), opts.targetWordCount, opt)
      : "";

  const combinedRawFacts = [
    opts.rawFacts?.trim(),
    `Reference URLs to extract verified facts from: ${urlList}`,
    researchDossier,
  ]
    .filter(Boolean)
    .join("\n\n");

  const publisher = resolvePublisherById(opts.publisherId);
  const userPrompt = buildEditorialUserPrompt({
    siteName: opts.siteName || "Teacher.co.ke",
    postType,
    targetKeyword: opts.targetKeyword || "Kenyan education update",
    currentDate: formatCurrentDateKenyan(),
    rawFacts: combinedRawFacts,
    targetWordCount: opts.targetWordCount,
    personaInstructions,
    extraNotes: `Synthesize strictly verified facts from these URLs: ${urlList}`,
    publisherName: publisher.display_name,
    publisherExpertise: publisher.expertise_summary,
  });

  const response = await callGeminiApi(
    {
      contents: userPrompt,
      taskType: opts.targetWordCount <= 750 ? "article_short" : "article_long",
      targetWordCount: opts.targetWordCount,
      config: {
        systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
        tools: opt.enableSearchGrounding || opts.evergreenResearch ? [{ urlContext: {} }, { googleSearch: {} }] : [{ urlContext: {} }],
        responseMimeType: "application/json",
        responseSchema: EDITORIAL_RESPONSE_SCHEMA,
      },
    },
    opt
  );

  const text = response.text;
  if (!text) throw new Error("No content generated from URL");
  const parsed = safeParseJson(text, "Failed to parse article data");
  return normalizeEditorialArticleResult(parsed, opts, opts.targetKeyword || urlList);
}

export async function generateArticleFromText(
  textSnippet: string,
  personaInstructions?: string,
  optimization: ApiOptimizationSettings = DEFAULT_OPT,
  options?: Partial<ArticleGenerationOptions>
) {
  const opt = mergeOptimizationSettings(optimization);
  const opts = resolveArticleOptions(options);
  const postType = mapPurposeToEditorialPostType(opts.purpose, opts.targetWordCount);
  const researchDossier =
    opts.evergreenResearch && opt.level !== "cost"
      ? await conductEvergreenResearch(textSnippet.slice(0, 400), getPurposeLabel(opts.purpose), opts.targetWordCount, opt)
      : "";

  const combinedRawFacts = [textSnippet.trim(), opts.rawFacts?.trim(), researchDossier].filter(Boolean).join("\n\n");

  const publisher = resolvePublisherById(opts.publisherId);
  const userPrompt = buildEditorialUserPrompt({
    siteName: opts.siteName || "Teacher.co.ke",
    postType,
    targetKeyword: opts.targetKeyword || textSnippet.trim().split(/\s+/).slice(0, 6).join(" "),
    currentDate: formatCurrentDateKenyan(),
    rawFacts: combinedRawFacts,
    targetWordCount: opts.targetWordCount,
    personaInstructions,
    publisherName: publisher.display_name,
    publisherExpertise: publisher.expertise_summary,
  });

  const response = await callGeminiApi(
    {
      contents: userPrompt,
      taskType: opts.targetWordCount <= 750 ? "article_short" : "article_long",
      targetWordCount: opts.targetWordCount,
      config: {
        systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
        ...(!opts.strictRawFacts && !opts.evergreenResearch && opt.enableSearchGrounding ? { tools: [{ googleSearch: {} }] } : {}),
        responseMimeType: "application/json",
        responseSchema: EDITORIAL_RESPONSE_SCHEMA,
      },
    },
    opt
  );

  const text = response.text;
  if (!text) throw new Error("Empty response from Gemini");
  const parsed = safeParseJson(text, "Failed to parse article data");
  return normalizeEditorialArticleResult(parsed, opts, opts.targetKeyword);
}

export async function generateArticleFromImage(
  images: { base64: string; mimeType: string }[],
  personaInstructions?: string,
  optimization: ApiOptimizationSettings = DEFAULT_OPT,
  options?: Partial<ArticleGenerationOptions>
) {
  const opt = mergeOptimizationSettings(optimization);
  const opts = resolveArticleOptions(options);
  const postType = mapPurposeToEditorialPostType(opts.purpose, opts.targetWordCount);

  const publisher = resolvePublisherById(opts.publisherId);
  const userPrompt = buildEditorialUserPrompt({
    siteName: opts.siteName || "Teacher.co.ke",
    postType,
    targetKeyword: opts.targetKeyword || "Kenyan education circular update",
    currentDate: formatCurrentDateKenyan(),
    rawFacts: [
      opts.rawFacts?.trim(),
      "Extract and treat all dates, deadlines, circular numbers, figures, and instructions visible in the attached image(s)/screenshot(s) as RAW_FACTS.",
    ]
      .filter(Boolean)
      .join("\n"),
    targetWordCount: opts.targetWordCount,
    personaInstructions,
    publisherName: publisher.display_name,
    publisherExpertise: publisher.expertise_summary,
  });

  const response = await callGeminiApi(
    {
      contents: {
        parts: [
          ...images.map((img) => ({
            inlineData: {
              data: img.base64,
              mimeType: img.mimeType,
            },
          })),
          { text: userPrompt },
        ],
      },
      taskType: opts.targetWordCount <= 750 ? "article_short" : "article_long",
      targetWordCount: opts.targetWordCount,
      config: {
        systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
        ...(opt.enableSearchGrounding || opts.evergreenResearch ? { tools: [{ googleSearch: {} }] } : {}),
        responseMimeType: "application/json",
        responseSchema: EDITORIAL_RESPONSE_SCHEMA,
      },
    },
    opt
  );

  const text = response.text;
  if (!text) throw new Error("Empty response from Gemini");
  const parsed = safeParseJson(text, "Failed to parse article data");
  return normalizeEditorialArticleResult(parsed, opts, opts.targetKeyword);
}

export async function generateArticleFromDocument(
  documents: { base64: string; mimeType: string }[],
  personaInstructions?: string,
  optimization: ApiOptimizationSettings = DEFAULT_OPT,
  options?: Partial<ArticleGenerationOptions>
) {
  const opt = mergeOptimizationSettings(optimization);
  const opts = resolveArticleOptions(options);
  const postType = mapPurposeToEditorialPostType(opts.purpose, opts.targetWordCount);

  const publisher = resolvePublisherById(opts.publisherId);
  const userPrompt = buildEditorialUserPrompt({
    siteName: opts.siteName || "Teacher.co.ke",
    postType,
    targetKeyword: opts.targetKeyword || "Kenyan education circular guide",
    currentDate: formatCurrentDateKenyan(),
    rawFacts: [
      opts.rawFacts?.trim(),
      "Extract and treat all verified dates, fees, grades, URLs, and guidelines inside the attached reference document(s) as RAW_FACTS.",
    ]
      .filter(Boolean)
      .join("\n"),
    targetWordCount: opts.targetWordCount,
    personaInstructions,
    publisherName: publisher.display_name,
    publisherExpertise: publisher.expertise_summary,
  });

  const response = await callGeminiApi(
    {
      contents: {
        parts: [
          ...documents.map((doc) => ({
            inlineData: {
              data: doc.base64,
              mimeType: doc.mimeType,
            },
          })),
          { text: userPrompt },
        ],
      },
      taskType: opts.targetWordCount <= 750 ? "article_short" : "article_long",
      targetWordCount: opts.targetWordCount,
      config: {
        systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
        ...(opt.enableSearchGrounding || opts.evergreenResearch ? { tools: [{ googleSearch: {} }] } : {}),
        responseMimeType: "application/json",
        responseSchema: EDITORIAL_RESPONSE_SCHEMA,
      },
    },
    opt
  );

  const text = response.text;
  if (!text) throw new Error("Empty response from Gemini");
  const parsed = safeParseJson(text, "Failed to parse article data");
  return normalizeEditorialArticleResult(parsed, opts, opts.targetKeyword);
}

export async function expandAndOptimizeArticle(
  article: {
    title: string;
    content: string;
    seoKeywords?: string[];
    siteName?: string | null;
    liveAudit?: Partial<LiveContentAuditResult>;
  },
  options?: Partial<ArticleGenerationOptions> & {
    liveAudit?: Partial<LiveContentAuditResult>;
  },
  personaInstructions?: string,
  optimization: ApiOptimizationSettings = DEFAULT_OPT
) {
  const opt = mergeOptimizationSettings(optimization);
  const opts = resolveArticleOptions({
    purpose: "evergreen_pillar",
    lengthPreset: "detailed",
    targetWordCount: 1800,
    evergreenResearch: opt.level !== "cost",
    siteName: article.siteName || options?.siteName || "Teacher.co.ke",
    ...(options || {}),
  });

  const auditData = options?.liveAudit || article.liveAudit;
  const auditGaps = Array.isArray(auditData?.competitorGaps)
    ? auditData.competitorGaps.filter((g) => typeof g === "string" && g.trim().length > 0)
    : [];
  const matchedPhrases = Array.isArray(auditData?.matchedPhrases)
    ? auditData.matchedPhrases.filter((p) => typeof p === "string" && p.trim().length > 0)
    : [];
  const auditReport = typeof auditData?.report === "string" ? auditData.report.trim() : "";

  const researchQuery =
    auditGaps.length > 0
      ? `${article.title}. Verify exact Kenyan official status (proposed vs gazetted), portal URLs/steps, fees/KES figures, forms, and edge cases for: ${auditGaps.join("; ")}`
      : article.title;

  const researchDossier =
    opts.evergreenResearch && opt.level !== "cost"
      ? await conductEvergreenResearch(researchQuery, getPurposeLabel(opts.purpose), opts.targetWordCount, opt)
      : "";

  const plainDraft = stripHtmlForPrompt(article.content || "", 4500);
  const combinedRawFacts = [
    `EXISTING DRAFT FACTS & PROSE:\nTitle: ${article.title}\n${plainDraft}`,
    researchDossier ? `ADDITIONAL VERIFIED RESEARCH:\n${researchDossier}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const publisher = resolvePublisherById(opts.publisherId);
  const extraOptimizationNotes = [
    auditGaps.length > 0 || matchedPhrases.length > 0
      ? "Resolve every supplied AUDIT_GAPS item using verified RAW_FACTS (stating clearly when any rule/form is pending official gazettement), rewrite any CLOSE_WEB_MATCHES in fresh human prose, and deepen the draft for top-3 SERP and AI Overview ranking."
      : "Expand and deepen all verified sections for better Google and AI Overview ranking while strictly obeying anti-hallucination and anti-AI writing rules.",
    opts.secondaryKeywords ? `SECONDARY_KEYWORDS: ${opts.secondaryKeywords}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt = buildEditorialUserPrompt({
    siteName: opts.siteName || "Teacher.co.ke",
    postType: opts.postTypeOverride || mapPurposeToEditorialPostType(opts.purpose, opts.targetWordCount),
    targetKeyword: opts.targetKeyword || article.seoKeywords?.[0] || article.title,
    currentDate: formatCurrentDateKenyan(),
    rawFacts: combinedRawFacts,
    targetWordCount: opts.targetWordCount,
    personaInstructions,
    extraNotes: extraOptimizationNotes,
    publisherName: publisher.display_name,
    publisherExpertise: publisher.expertise_summary,
    auditGaps,
    matchedPhrases,
    auditReport,
    faqPrompts: opts.faqPrompts,
    internalLinkTarget: opts.internalLinkTarget,
  });

  const response = await callGeminiApi(
    {
      contents: userPrompt,
      taskType: "article_long",
      targetWordCount: opts.targetWordCount,
      config: {
        systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
        responseMimeType: "application/json",
        responseSchema: EDITORIAL_RESPONSE_SCHEMA,
      },
    },
    opt
  );

  const text = response.text;
  if (!text) throw new Error("No expanded article generated");
  const parsed = safeParseJson(text, "Failed to parse expanded article");
  return normalizeEditorialArticleResult(parsed, opts, article.title);
}

export async function analyzeCompetitorGap(
  siteUrl: string,
  competitors: string[],
  optimization: ApiOptimizationSettings = DEFAULT_OPT
): Promise<string[]> {
  const cleanCompetitors = competitors.map((c) => c.trim()).filter(Boolean);
  if (cleanCompetitors.length === 0) {
    throw new Error("Please enter at least one competitor URL.");
  }

  const opt = mergeOptimizationSettings(optimization);
  const targetSite = siteUrl?.trim() || "Kenyan education & teacher news website";

  return withCache(
    opt.enableCaching,
    "competitorGap_v2",
    { targetSite, cleanCompetitors },
    async () => {
      const prompt = `Perform an SEO content gap analysis comparing "${targetSite}" against: ${cleanCompetitors.join(", ")}.
Return a JSON array of 6 to 8 concise missing article topics or keyword opportunities.`;

      const response = await callGeminiApi(
        {
          contents: prompt,
          taskType: "utility",
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
        },
        opt
      );

      const text = response.text;
      if (!text) throw new Error("No competitor gaps returned by AI.");
      const parsed = safeParseJson<any>(text, "Competitor gap analysis");
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.gaps)
          ? parsed.gaps
          : Array.isArray(parsed?.topics)
            ? parsed.topics
            : null;

      if (!list) {
        throw new Error("Competitor gap analysis returned an unexpected format.");
      }
      return list.filter((item: unknown): item is string => typeof item === "string" && item.trim().length > 0);
    }
  );
}

export async function getPerformanceInsights(
  siteId: string,
  optimization: ApiOptimizationSettings = DEFAULT_OPT,
  siteContext?: { name?: string; url?: string; postCount?: number }
) {
  const opt = mergeOptimizationSettings(optimization);
  const siteLabel = siteContext?.url || siteContext?.name || siteId || "Kenyan education & teacher news website";
  const countNote = typeof siteContext?.postCount === "number" ? ` (${siteContext.postCount} published articles tracked)` : "";

  return withCache(
    opt.enableCaching,
    "performanceInsights_v2",
    { siteLabel, postCount: siteContext?.postCount || 0 },
    async () => {
      const prompt = `Provide 4 concise SEO & traffic performance insights and 4 actionable views/clicks recommendations for "${siteLabel}"${countNote}.`;

      const response = await callGeminiApi(
        {
          contents: prompt,
          taskType: "utility",
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                insights: { type: Type.ARRAY, items: { type: Type.STRING } },
                recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ["insights", "recommendations"],
            },
          },
        },
        opt
      );

      const text = response.text;
      if (!text) throw new Error("No insights returned by AI. Please try again.");
      const parsed = safeParseJson<any>(text, "Performance insights");
      return {
        insights: Array.isArray(parsed?.insights) ? parsed.insights.filter((x: unknown) => typeof x === "string" && x.trim().length > 0) : [],
        recommendations: Array.isArray(parsed?.recommendations) ? parsed.recommendations.filter((x: unknown) => typeof x === "string" && x.trim().length > 0) : [],
      };
    }
  );
}

export async function generateResourceContent(
  resourceData: any,
  optimization: ApiOptimizationSettings = DEFAULT_OPT,
  linkingOptions?: {
    verifiedRelatedLinks?: PublishedCatalogEntry[];
    autoAddRelatedLinks?: boolean;
    linkOrganizationStyle?: RelatedLinksOrganizationStyle;
    siteName?: string;
    communitySocialLinks?: CommunitySocialLinks;
  }
) {
  const opt = mergeOptimizationSettings(optimization);
  const verifiedLinks = (linkingOptions?.verifiedRelatedLinks || []).filter((l) => Boolean(l?.url));
  const shouldIncludeRelated = linkingOptions?.autoAddRelatedLinks !== false && verifiedLinks.length > 0;

  const relatedLinksPromptRule = shouldIncludeRelated
    ? `- Related Resources Rule: ONLY link to these verified live URLs from the site catalog (never invent or alter URLs, and never create '#' placeholder links):\n${verifiedLinks
        .map((l) => `  * ${l.title} -> ${l.url}`)
        .join("\n")}`
    : `- STRICT NO-FAKE-LINKS RULE: Do NOT include a "Related Resources" section or '#' placeholder links. Only output download links for the uploaded files listed above.`;

  const socialLinksRule = formatPromptSocialLinksContext(linkingOptions?.communitySocialLinks);

  const filesListBlock = (resourceData.files || [])
    .map((f: any, idx: number) => `  ${idx + 1}. Title: "${f.name}" | Subject: "${f.subject || "General"}" | Format: ${f.format} | URL: ${f.url || "#"}`)
    .join("\n");

  const prompt = `Generate an SEO-optimized Kenyan education resource page${linkingOptions?.siteName ? ` (${linkingOptions.siteName})` : ""}.
Details: Grade ${resourceData.grade} | ${resourceData.term} | Exam: ${resourceData.examType || "N/A"} | Year ${resourceData.year} | Category ${resourceData.category}
Files (${resourceData.files.length} total):
${filesListBlock}

Requirements:
1. Title: SEO-optimized (e.g., "Download Free ${resourceData.year} ${resourceData.grade} ${resourceData.category} ${resourceData.term} – All Subjects").
2. Content HTML: ~260-word curriculum-aligned intro + clean organized download links table/list including ALL ${resourceData.files.length} uploaded files with their exact file URLs.
${socialLinksRule}
${relatedLinksPromptRule}
3. Meta excerpt (<=160 chars), 10 SEO keywords, tags, categories, and scores.`;

  const response = await callGeminiApi(
    {
      contents: prompt,
      taskType: "article_short",
      targetWordCount: 550,
      config: {
        ...(opt.enableSearchGrounding ? { tools: [{ googleSearch: {} }] } : {}),
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            content: { type: Type.STRING },
            excerpt: { type: Type.STRING },
            seoKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
            tags: { type: Type.ARRAY, items: { type: Type.STRING } },
            categories: { type: Type.ARRAY, items: { type: Type.STRING } },
            scores: {
              type: Type.OBJECT,
              properties: {
                seo: { type: Type.NUMBER },
                plagiarism: { type: Type.NUMBER },
                aiSearch: { type: Type.NUMBER },
              },
              required: ["seo", "plagiarism", "aiSearch"],
            },
            socialMediaSnippets: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  platform: { type: Type.STRING },
                  content: { type: Type.STRING },
                },
                required: ["platform", "content"],
              },
            },
          },
          required: ["title", "content", "excerpt", "seoKeywords", "tags", "categories", "scores", "socialMediaSnippets"],
        },
      },
    },
    opt
  );

  const text = response.text;
  if (!text) throw new Error("No content generated for resource");
  const parsed = safeParseJson(text, "Failed to parse resource data");

  const cardsHtml = buildDownloadCardsHtml(resourceData.files || [], {
    grade: resourceData.grade,
    term: resourceData.term,
    year: resourceData.year,
  });
  const contentWithCards = `${parsed?.content || ""}\n\n${cardsHtml}`.trim();

  const verifiedBlockHtml = shouldIncludeRelated
    ? buildOrganizedRelatedLinksHtml({
        links: verifiedLinks,
        heading: `Related ${resourceData.grade} CBC Teaching Resources`,
        style: linkingOptions?.linkOrganizationStyle || "grouped",
      })
    : "";
  const withRelated = replaceOrInjectRelatedLinksHtml(contentWithCards, verifiedBlockHtml);
  const communityCtaHtml = buildCommunityCtaHtml(
    linkingOptions?.communitySocialLinks,
    linkingOptions?.siteName
  );
  const finalContentHtml = replaceOrInjectCommunityCtaHtml(withRelated, communityCtaHtml);

  return {
    ...parsed,
    content: finalContentHtml,
    scores: normalizeContentScores(parsed?.scores),
  };
}

export async function generateMasterHubIntro(
  params: {
    title: string;
    subjects: string[];
    totalFiles: number;
    siteName?: string;
  },
  optimization: ApiOptimizationSettings = DEFAULT_OPT
): Promise<{ introParagraphs: string[]; excerpt: string }> {
  const opt = mergeOptimizationSettings(optimization);
  const prompt = `Write 2 concise, natural, human-sounding introductory paragraphs (plain text array, no HTML tags, no clichés, no links) for a Kenyan education directory page titled "${params.title}"${
    params.siteName ? ` on ${params.siteName}` : ""
  }.
Subjects covered (${params.subjects.length}): ${params.subjects.join(", ")}.
Total downloadable files across subjects: ${params.totalFiles}.
Also return a 1-sentence SEO meta excerpt (<= 155 chars).`;

  const response = await callGeminiApi(
    {
      contents: prompt,
      taskType: "utility",
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            introParagraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
            excerpt: { type: Type.STRING },
          },
          required: ["introParagraphs", "excerpt"],
        },
      },
    },
    opt
  );

  const parsed = safeParseJson(response.text || "", "Failed to parse master hub intro");
  return {
    introParagraphs: Array.isArray(parsed?.introParagraphs)
      ? parsed.introParagraphs.map((p: any) => String(p || "").trim()).filter(Boolean)
      : [],
    excerpt: String(parsed?.excerpt || "").trim(),
  };
}

export async function generateKeywordSuggestions(
  topic: string,
  optimization: ApiOptimizationSettings = DEFAULT_OPT
) {
  const opt = mergeOptimizationSettings(optimization);
  return withCache(
    opt.enableCaching,
    "keywordSuggestions_v2",
    { topic: topic.trim().toLowerCase() },
    async () => {
      const prompt = `Suggest 10 high-volume, low-competition keywords for: ${topic}. Include search volume and difficulty (1-100).`;

      const response = await callGeminiApi(
        {
          contents: prompt,
          taskType: "utility",
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  keyword: { type: Type.STRING },
                  volume: { type: Type.STRING },
                  difficulty: { type: Type.NUMBER },
                },
                required: ["keyword", "volume", "difficulty"],
              },
            },
          },
        },
        opt
      );

      return safeParseJson(response.text, "Keyword suggestions");
    }
  );
}

export interface AutoImageMetadata {
  alt: string;
  caption: string;
  description: string;
  tags: string[];
  seoFileName: string;
}

export function buildFallbackImageMetadata(params: {
  fileName?: string;
  articleTitle?: string;
  articleTopic?: string;
  seoKeywords?: string[];
}): AutoImageMetadata {
  const rawName = (params.fileName || "")
    .replace(/\.[^/.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b(img|image|screenshot|photo|dsc|pxl)\b/gi, "")
    .trim();
  const isGenericFileName = !rawName || /^\d+$/.test(rawName) || rawName.length < 3;
  const contextLabel = (params.articleTitle || params.articleTopic || (isGenericFileName ? "Education Article Illustration" : rawName)).trim();
  const cleanContext = contextLabel.slice(0, 115);

  const alt = !isGenericFileName && params.articleTitle
    ? `${rawName} — ${params.articleTitle}`.slice(0, 125)
    : cleanContext;
  const caption = params.articleTitle
    ? `${params.articleTitle}${!isGenericFileName ? ` (${rawName})` : ""}`.slice(0, 160)
    : cleanContext;
  const tags = Array.from(
    new Set([
      ...(params.seoKeywords || []).map((k) => k.trim()).filter(Boolean),
      ...cleanContext
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length > 3),
    ])
  ).slice(0, 6);
  const description = `${caption}. Visual illustration optimized for search engines and accessibility.${tags.length > 0 ? ` Keywords: ${tags.join(", ")}.` : ""}`;
  const seoFileName = (params.articleTitle || cleanContext)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56) || "education-article-image";

  return { alt, caption, description, tags, seoFileName };
}

export async function generateAutoImageMetadata(
  params: {
    base64?: string;
    mimeType?: string;
    fileName?: string;
    articleTitle?: string;
    articleTopic?: string;
    seoKeywords?: string[];
    forceVision?: boolean;
  },
  optimization?: ApiOptimizationSettings
): Promise<AutoImageMetadata> {
  const opt = mergeOptimizationSettings(optimization);
  const fallback = buildFallbackImageMetadata(params);

  // Zero-token fast path when optimizing cost OR when full article/keyword context is already known
  if (
    opt.level === "cost" ||
    (!params.forceVision && opt.conserveCredits && Boolean(params.articleTitle?.trim()))
  ) {
    return fallback;
  }

  try {
    return await withCache(
      opt.enableCaching,
      "autoImageMeta_v2",
      {
        fileName: params.fileName,
        articleTitle: params.articleTitle,
        articleTopic: params.articleTopic,
        seoKeywords: (params.seoKeywords || []).slice(0, 5),
      },
      async () => {
        const cleanBase64 = params.base64?.includes(",") ? params.base64.split(",")[1] : params.base64;
        // Only send Vision payload when explicitly requested AND no descriptive article context exists
        const canSendVision = Boolean(params.forceVision && cleanBase64 && cleanBase64.length < 2_500_000);
        const contextPrompt = `Generate concise SEO & accessibility metadata for an editorial image.
Article Context: "${params.articleTitle || params.articleTopic || "Kenyan Education Update"}"
Keywords: ${(params.seoKeywords || []).slice(0, 6).join(", ") || "Education, Kenya, Teachers"}
File Name: "${params.fileName || "uploaded-image"}"
Return JSON with alt (<125 chars), caption (1 sentence), description (1-2 sentences), tags (4-6), seoFileName (lowercase hyphenated slug).`;

        const contents = canSendVision
          ? {
              parts: [
                {
                  inlineData: {
                    data: cleanBase64!,
                    mimeType: params.mimeType || "image/webp",
                  },
                },
                { text: contextPrompt },
              ],
            }
          : contextPrompt;

        const response = await callGeminiApi(
          {
            contents,
            taskType: "utility",
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  alt: { type: Type.STRING },
                  caption: { type: Type.STRING },
                  description: { type: Type.STRING },
                  tags: { type: Type.ARRAY, items: { type: Type.STRING } },
                  seoFileName: { type: Type.STRING },
                },
                required: ["alt", "caption", "description", "tags", "seoFileName"],
              },
            },
          },
          opt
        );

        const parsed = safeParseJson<Partial<AutoImageMetadata>>(response.text, "Auto image metadata");
        return {
          alt: (parsed.alt || fallback.alt).trim().slice(0, 140),
          caption: (parsed.caption || fallback.caption).trim(),
          description: (parsed.description || fallback.description).trim(),
          tags: Array.isArray(parsed.tags) && parsed.tags.length > 0 ? parsed.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 8) : fallback.tags,
          seoFileName:
            (parsed.seoFileName || fallback.seoFileName)
              .toLowerCase()
              .replace(/[^a-z0-9-]+/g, "-")
              .replace(/^-+|-+$/g, "")
              .slice(0, 60) || fallback.seoFileName,
        };
      }
    );
  } catch (err) {
    console.warn("AI auto image metadata failed, using deterministic SEO fallback:", err);
    return fallback;
  }
}

export async function generateImageMetadataAI(
  imageDescription: string,
  topic: string,
  optimization?: ApiOptimizationSettings
) {
  const opt = mergeOptimizationSettings(optimization);
  return withCache(
    opt.enableCaching,
    "imageMetaAI_v2",
    { imageDescription, topic },
    async () => {
      const prompt = `Generate SEO-rich metadata for an image described as: "${imageDescription}". Context: ${topic}.`;

      const response = await callGeminiApi(
        {
          contents: prompt,
          taskType: "utility",
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                alt: { type: Type.STRING },
                caption: { type: Type.STRING },
                description: { type: Type.STRING },
                tags: { type: Type.ARRAY, items: { type: Type.STRING } },
                seoFileName: { type: Type.STRING },
              },
              required: ["alt", "caption", "description", "tags"],
            },
          },
        },
        opt
      );

      return safeParseJson(response.text, "Image metadata");
    }
  );
}

export async function analyzeContentIntent(
  title: string,
  content: string,
  optimization?: ApiOptimizationSettings
) {
  const opt = mergeOptimizationSettings(optimization);
  const cleanSnippet = stripHtmlForPrompt(content, Math.min(opt.contextLimit, 1200));

  return withCache(
    opt.enableCaching,
    "analyzeIntent_v2",
    { title, cleanSnippet: cleanSnippet.slice(0, 450) },
    async () => {
      const prompt = `Analyze search intent (Informational, Transactional, Navigational) and improvements for:
Title: ${title}
Content: ${cleanSnippet}`;

      const response = await withRetry(() =>
        callGeminiApi(
          {
            contents: prompt,
            taskType: "utility",
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  intent: { type: Type.STRING },
                  confidence: { type: Type.NUMBER },
                  suggestions: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ["intent", "confidence", "suggestions"],
              },
            },
          },
          opt
        )
      );

      return safeParseJson(response.text, "Content intent analysis");
    }
  );
}

export async function suggestContentRefresh(
  article: { title: string; content: string; createdAt: number },
  optimization?: ApiOptimizationSettings
) {
  const opt = mergeOptimizationSettings(optimization);
  const cleanSnippet = stripHtmlForPrompt(article.content, Math.min(opt.contextLimit, 1200));

  return withCache(
    opt.enableCaching,
    "suggestRefresh_v2",
    { title: article.title, createdAt: article.createdAt, cleanSnippet: cleanSnippet.slice(0, 400) },
    async () => {
      const prompt = `Suggest updates for article published on ${new Date(article.createdAt).toLocaleDateString()}:
Title: ${article.title}
Content: ${cleanSnippet}`;

      const response = await withRetry(() =>
        callGeminiApi(
          {
            contents: prompt,
            taskType: "utility",
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    section: { type: Type.STRING },
                    suggestion: { type: Type.STRING },
                    priority: { type: Type.STRING, enum: ["low", "medium", "high"] },
                  },
                  required: ["section", "suggestion", "priority"],
                },
              },
            },
          },
          opt
        )
      );

      return safeParseJson(response.text, "Content refresh suggestions");
    }
  );
}

export async function suggestAffiliateLinks(
  content: string,
  optimization?: ApiOptimizationSettings
) {
  const opt = mergeOptimizationSettings(optimization);
  const cleanSnippet = stripHtmlForPrompt(content, Math.min(opt.contextLimit, 1600));

  return withCache(
    opt.enableCaching,
    "affiliateLinks_v2",
    { cleanSnippet: cleanSnippet.slice(0, 500) },
    async () => {
      const prompt = `Identify 4 relevant keywords and educational products/books/software for affiliate links in: ${cleanSnippet}`;

      const response = await withRetry(() =>
        callGeminiApi(
          {
            contents: prompt,
            taskType: "utility",
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    keyword: { type: Type.STRING },
                    suggestedProduct: { type: Type.STRING },
                    reason: { type: Type.STRING },
                  },
                  required: ["keyword", "suggestedProduct", "reason"],
                },
              },
            },
          },
          opt
        )
      );

      return safeParseJson(response.text, "Affiliate link suggestions");
    }
  );
}

export async function suggestProductRecommendations(
  content: string,
  optimization?: ApiOptimizationSettings
) {
  const opt = mergeOptimizationSettings(optimization);
  const cleanSnippet = stripHtmlForPrompt(content, Math.min(opt.contextLimit, 1600));

  return withCache(
    opt.enableCaching,
    "productRecs_v2",
    { cleanSnippet: cleanSnippet.slice(0, 500) },
    async () => {
      const prompt = `Suggest 3 relevant educational products to feature in this content: ${cleanSnippet}`;

      const response = await withRetry(() =>
        callGeminiApi(
          {
            contents: prompt,
            taskType: "utility",
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    productName: { type: Type.STRING },
                    description: { type: Type.STRING },
                    whyFeature: { type: Type.STRING },
                  },
                  required: ["productName", "description", "whyFeature"],
                },
              },
            },
          },
          opt
        )
      );

      return safeParseJson(response.text, "Product recommendations");
    }
  );
}

export async function generateLeadMagnet(
  title: string,
  content: string,
  optimization?: ApiOptimizationSettings
) {
  const opt = mergeOptimizationSettings(optimization);
  const cleanSnippet = stripHtmlForPrompt(content, Math.min(opt.contextLimit, 1200));

  return withCache(
    opt.enableCaching,
    "leadMagnet_v2",
    { title, cleanSnippet: cleanSnippet.slice(0, 400) },
    async () => {
      const prompt = `Create a concise Lead Magnet (Checklist, Template, or Summary) for: ${title}. Content: ${cleanSnippet}`;

      const response = await callGeminiApi(
        {
          contents: prompt,
          taskType: "utility",
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                type: { type: Type.STRING },
                title: { type: Type.STRING },
                content: { type: Type.STRING },
              },
              required: ["type", "title", "content"],
            },
          },
        },
        opt
      );

      return safeParseJson(response.text, "Lead magnet");
    }
  );
}

export async function generateSEOAnalysis(
  article: { title: string; content: string },
  optimization: ApiOptimizationSettings = DEFAULT_OPT
) {
  const opt = mergeOptimizationSettings(optimization);
  const cleanSnippet = stripHtmlForPrompt(article.content, opt.contextLimit);

  return withCache(
    opt.enableCaching,
    "seoAnalysis_v2",
    { title: article.title, cleanSnippet: cleanSnippet.slice(0, 600) },
    async () => {
      const prompt = `Analyze the SEO for this article concisely:
Title: ${article.title}
Content: ${cleanSnippet}

Provide overall SEO score (0-100), readabilityScore (0-100), optimized metaDescription (<=155 chars), top 4 suggestions, and 6 target keywords.`;

      const response = await callGeminiApi(
        {
          contents: prompt,
          taskType: "utility",
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                score: { type: Type.NUMBER },
                readabilityScore: { type: Type.NUMBER },
                metaDescription: { type: Type.STRING },
                suggestions: { type: Type.ARRAY, items: { type: Type.STRING } },
                keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ["score", "readabilityScore", "metaDescription", "suggestions", "keywords"],
            },
          },
        },
        opt
      );

      const text = response.text;
      if (!text) throw new Error("No SEO analysis generated");
      const parsed = safeParseJson<any>(text, "SEO analysis");
      return {
        score: typeof parsed?.score === "number" ? parsed.score : 80,
        readabilityScore: typeof parsed?.readabilityScore === "number" ? parsed.readabilityScore : typeof parsed?.score === "number" ? parsed.score : 80,
        metaDescription: typeof parsed?.metaDescription === "string" ? parsed.metaDescription : "",
        suggestions: Array.isArray(parsed?.suggestions) ? parsed.suggestions : [],
        keywords: Array.isArray(parsed?.keywords) ? parsed.keywords : [],
      };
    }
  );
}

export async function findSponsoredOpportunities(
  topic: string,
  optimization?: ApiOptimizationSettings
) {
  const opt = mergeOptimizationSettings(optimization);
  return withCache(
    opt.enableCaching,
    "sponsoredOps_v2",
    { topic: topic.trim().toLowerCase() },
    async () => {
      const prompt = `Find 4 potential sponsored content partners or Kenyan education brands for: ${topic}`;

      const response = await withRetry(() =>
        callGeminiApi(
          {
            contents: prompt,
            taskType: "utility",
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    brandName: { type: Type.STRING },
                    relevance: { type: Type.STRING },
                    contactStrategy: { type: Type.STRING },
                  },
                  required: ["brandName", "relevance", "contactStrategy"],
                },
              },
            },
          },
          opt
        )
      );

      return safeParseJson(response.text, "Sponsored opportunities");
    }
  );
}
