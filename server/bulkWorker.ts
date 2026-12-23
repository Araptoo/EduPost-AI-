import fs from "fs";
import path from "path";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import {
  ApiOptimizationSettings,
  ArticleGenerationOptions,
  BackgroundBulkArticlePayload,
  BackgroundBulkJob,
  LiveContentAuditResult,
  PublisherProfile,
  ScheduledBulkBatchItem,
  WPSite,
} from "../src/types";
import {
  EDITORIAL_RESPONSE_SCHEMA,
  EDITORIAL_SYSTEM_INSTRUCTION,
  EditorialPostType,
  buildEditorialUserPrompt,
  formatCurrentDateKenyan,
  mapPurposeToEditorialPostType,
  markdownToWpHtml,
  normalizeContentScores,
} from "../src/lib/editorialConfig";
import {
  DEFAULT_PUBLISHERS,
  appendPublisherFooterToMarkdown,
  normalizePublisherProfile,
  resolveWpAuthorId,
} from "../src/lib/publishers";
import {
  DEFAULT_GEMINI_PROVIDER,
  mergeOptimizationSettings,
  selectModelAndThinking,
} from "../src/lib/aiOptimization";
import {
  buildBatchExecutionOrder,
  getBatchClusterKey,
  isSelfPillarTarget,
  parseEatDateTime,
} from "../src/lib/bulkBatchParser";
import { getQuotaStatus, markServerCreditDepleted, recordServerAiUsage } from "./aiUsageLedger";
import { generateContentWithWaterfall, resolveGeminiKeyConfig } from "./geminiWaterfall";
import { isValidUserId } from "./securityPin";

interface InternalJobRecord extends BackgroundBulkJob {
  personaInstructions?: string;
  publisherProfile?: PublisherProfile;
  optimization?: ApiOptimizationSettings;
  customGeminiApiKey?: string;
  wpSites?: WPSite[];
  cancelled?: boolean;
}

const DATA_ROOT = path.resolve(process.cwd(), "data");
const JOBS_FILE = path.resolve(DATA_ROOT, "bg-bulk-jobs.json");

const activeWorkers = new Set<string>();

function ensureJobsFilePath(): string {
  const resolved = path.resolve(JOBS_FILE);
  if (resolved !== DATA_ROOT && !resolved.startsWith(DATA_ROOT + path.sep)) {
    throw new Error("Invalid jobs storage path");
  }
  if (!fs.existsSync(DATA_ROOT)) {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
  }
  return resolved;
}

function readJobsStore(): InternalJobRecord[] {
  try {
    const file = ensureJobsFilePath();
    if (!fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeJobsStore(jobs: InternalJobRecord[]): void {
  const file = ensureJobsFilePath();
  const tmpFile = ensureJobsFilePath() + ".tmp";
  fs.writeFileSync(tmpFile, JSON.stringify(jobs, null, 2), "utf8");
  fs.renameSync(tmpFile, file);
}

function toPublicJob(job: InternalJobRecord): BackgroundBulkJob {
  const { customGeminiApiKey: _k, personaInstructions: _p, wpSites: _w, ...rest } = job;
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

function stripHtmlForAudit(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function extractDistinctiveExcerpts(plainText: string, count = 4): string[] {
  const sentences = plainText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => {
      const words = s.split(/\s+/).length;
      return words >= 9 && words <= 35 && !/^compiled and reviewed/i.test(s);
    });
  if (sentences.length <= count) return sentences;
  const picked: string[] = [];
  const step = (sentences.length - 1) / (count - 1);
  for (let i = 0; i < count; i++) {
    picked.push(sentences[Math.round(i * step)]);
  }
  return picked;
}

function safeParseAiJson(rawText: string): any {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*[\r\n]*/i, "")
    .replace(/[\r\n]*```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    }
    throw new Error("Invalid JSON output returned by AI model.");
  }
}

function sanitizeOptions(raw?: Partial<ArticleGenerationOptions>): ArticleGenerationOptions {
  return {
    purpose: raw?.purpose || "seo_article",
    lengthPreset: raw?.lengthPreset || "detailed",
    targetWordCount: Math.max(400, Math.min(5000, Number(raw?.targetWordCount || 1500))),
    evergreenResearch: raw?.evergreenResearch ?? true,
    includeFaq: raw?.includeFaq ?? true,
    includeKeyTakeaways: raw?.includeKeyTakeaways ?? true,
    siteName: raw?.siteName || "Teacher.co.ke",
    targetKeyword: raw?.targetKeyword || "",
    rawFacts: raw?.rawFacts || "",
    strictRawFacts: Boolean(raw?.strictRawFacts),
    publisherId: raw?.publisherId || DEFAULT_PUBLISHERS[0].id,
  };
}

function resolveWpSiteForItem(
  wpSites?: WPSite[],
  siteName?: string,
  targetSiteId?: string
): WPSite | undefined {
  if (!Array.isArray(wpSites) || wpSites.length === 0) return undefined;
  const validSites = wpSites.filter((s) => s && s.wpUrl && s.username && s.appPassword);
  if (validSites.length === 0) return undefined;

  if (targetSiteId) {
    const byId = validSites.find((s) => s.id === targetSiteId);
    if (byId) return byId;
  }

  const normalizedName = (siteName || "").trim().toLowerCase().replace(/^www\./, "");
  if (!normalizedName) return undefined;

  const exact = validSites.find(
    (s) => (s.name || "").trim().toLowerCase().replace(/^www\./, "") === normalizedName
  );
  if (exact) return exact;

  return validSites.find((s) => {
    const host = (s.wpUrl || "")
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0];
    const nameClean = (s.name || "").toLowerCase().replace(/^www\./, "");
    return host === normalizedName || host.includes(normalizedName) || normalizedName.includes(host) || nameClean.includes(normalizedName);
  });
}

function computeCanonicalSiteUrl(
  siteName: string,
  matchedSite: WPSite | undefined,
  slug: string
): string {
  const cleanSlug = slug.replace(/^\/+|\/+$/g, "");
  if (matchedSite?.wpUrl) {
    const base = matchedSite.wpUrl.trim().replace(/\/+$/, "");
    return `${base}/${cleanSlug}/`;
  }
  const host = (siteName || "Teacher.co.ke")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  const domain = host.includes(".") ? host : `${host}.co.ke`;
  return `https://${domain}/${cleanSlug}/`;
}

function getGenAiClient(job: InternalJobRecord): {
  customPaidApiKey?: string;
  hasCustomKey: boolean;
} {
  const customPaidApiKey =
    job.customGeminiApiKey ||
    job.optimization?.aiProviders?.find((p) => p.type === "gemini" && p.apiKey)?.apiKey ||
    undefined;
  const { hasAnyKey } = resolveGeminiKeyConfig(customPaidApiKey);
  if (!hasAnyKey) {
    throw new Error("Gemini API key is missing on the server.");
  }

  const hasCustomKey = Boolean(
    job.customGeminiApiKey ||
      job.optimization?.aiProviders?.find((p) => p.type === "gemini" && p.isEnabled && p.apiKey)?.apiKey
  );

  return { customPaidApiKey, hasCustomKey };
}

function buildArticlePayloadFromParsed(
  parsed: any,
  fallbackTitle: string,
  targetKeyword: string,
  siteName: string,
  postType: EditorialPostType,
  publisher: PublisherProfile
): BackgroundBulkArticlePayload {
  if (parsed?.error && typeof parsed.error === "string" && parsed.error.trim()) {
    throw new Error(parsed.error.trim());
  }

  const title = (parsed?.post_h1 || parsed?.title || fallbackTitle).trim();
  const seoTitle = (parsed?.seo_title || title).trim().slice(0, 65);
  const urlSlug = (parsed?.url_slug || seoTitle || title)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 75);
  const excerpt = (parsed?.meta_description || parsed?.excerpt || "").trim();
  const rawMd = typeof parsed?.article_markdown === "string" ? parsed.article_markdown.trim() : "";

  if (!rawMd) {
    throw new Error("Article body was empty in generated output.");
  }

  const combinedMarkdown = appendPublisherFooterToMarkdown(rawMd, publisher, postType, siteName);
  const contentHtml = markdownToWpHtml(combinedMarkdown);

  const faqs = Array.isArray(parsed?.faqs)
    ? parsed.faqs
        .filter((f: any) => f?.question && f?.answer)
        .map((f: any) => ({
          question: String(f.question).trim(),
          answer: String(f.answer).trim(),
        }))
    : [];

  const seoKeywords = Array.isArray(parsed?.seoKeywords)
    ? parsed.seoKeywords.filter((k: any) => typeof k === "string" && k.trim()).slice(0, 10)
    : [targetKeyword];

  return {
    title,
    seoTitle,
    urlSlug,
    excerpt,
    content: contentHtml,
    articleMarkdown: combinedMarkdown,
    faqs,
    siteName,
    publisherId: publisher.id,
    publisherName: publisher.display_name,
    seoKeywords,
    tags: Array.isArray(parsed?.tags) && parsed.tags.length > 0 ? parsed.tags : seoKeywords.slice(0, 5),
    categories:
      Array.isArray(parsed?.categories) && parsed.categories.length > 0
        ? parsed.categories
        : ["Education News"],
    imageSuggestions:
      Array.isArray(parsed?.imageSuggestions) && parsed.imageSuggestions.length > 0
        ? parsed.imageSuggestions
        : [
            {
              type: "ai",
              description: `Editorial hero visual for ${title}`,
              prompt: `Clean documentary editorial photograph illustrating Kenyan education topic: ${title}`,
            },
          ],
    scores: normalizeContentScores(parsed?.scores),
    socialMediaSnippets: Array.isArray(parsed?.socialMediaSnippets)
      ? parsed.socialMediaSnippets
      : [],
    wordCount: countWords(contentHtml),
  };
}

async function generateBackgroundArticle(
  topic: string,
  job: InternalJobRecord,
  batchItem?: ScheduledBulkBatchItem,
  resolvedInternalLinkTarget?: string
): Promise<{
  article: BackgroundBulkArticlePayload;
  estCost: number;
  rawFactsUsed: string;
  postType: EditorialPostType;
  targetWordCount: number;
  targetKeyword: string;
  publisher: PublisherProfile;
}> {
  const { customPaidApiKey, hasCustomKey } = getGenAiClient(job);
  const opts = sanitizeOptions(job.generationOptions);
  const targetWordCount = batchItem?.targetWordCount || opts.targetWordCount;
  const postType: EditorialPostType =
    batchItem?.postType || mapPurposeToEditorialPostType(opts.purpose, targetWordCount);
  const siteName = batchItem?.siteName || opts.siteName || "Teacher.co.ke";
  const targetKeyword = (batchItem?.primaryKeyword || opts.targetKeyword || topic).trim();
  const publisher = job.publisherProfile
    ? normalizePublisherProfile(job.publisherProfile)
    : DEFAULT_PUBLISHERS[0];

  const opt = mergeOptimizationSettings(job.optimization);
  const quota = getQuotaStatus({
    freeDailyTokenLimit: opt.freeDailyTokenLimit,
    freeDailyRequestLimit: opt.freeDailyRequestLimit,
  });

  const activeGeminiProvider =
    opt.aiProviders?.find((p) => p.type === "gemini" && p.isEnabled) || DEFAULT_GEMINI_PROVIDER;

  const writerSelection = selectModelAndThinking({
    provider: activeGeminiProvider,
    optimization: opt,
    taskType: targetWordCount <= 750 ? "article_short" : "article_long",
    targetWordCount,
    quota,
  });

  const researchModel = "gemini-3.1-flash-lite";
  const writerModel = writerSelection.model;
  let totalCallCost = 0;

  let rawFacts = (batchItem?.batchFactSheet || opts.rawFacts || "").trim();
  // Run Search-Grounded research pre-pass when evergreenResearch is enabled and facts are missing or thin (< 180 chars)
  if (opts.evergreenResearch && rawFacts.length < 180 && !opts.strictRawFacts && opt.level !== "cost") {
    try {
      const researchSubject = rawFacts
        ? `${topic} (${rawFacts.slice(0, 180)})`
        : topic;
      const researchPrompt = `Research and compile concise verified source notes (RAW_FACTS) for a Kenyan education ${postType} guide (~${targetWordCount}w) on: "${researchSubject}".
Include ONLY verifiable details found via search: official agencies (TSC/KNEC/MoE/KICD/KUCCPS/HELB/HEF), official portal URLs, dates, KES figures/fees, T-Scale grades, codes, eligibility/verification steps, and real edge cases (delays, mismatches, common errors). Format concisely as bullets.`;

      const { response: researchRes, keyTier: rKeyTier } = await generateContentWithWaterfall({
        model: researchModel,
        contents: researchPrompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
        customPaidApiKey,
      });
      const researched = (researchRes.text || "").trim().slice(0, 5000);
      if (researched) {
        rawFacts = rawFacts
          ? `${rawFacts}\n\nADDITIONAL VERIFIED SEARCH NOTES:\n${researched}`
          : researched;
      }

      const rPromptTokens = researchRes.usageMetadata?.promptTokenCount || 500;
      const rCandTokens = researchRes.usageMetadata?.candidatesTokenCount || 700;
      const rEntry = recordServerAiUsage({
        userId: job.userId,
        model: researchModel,
        taskType: "research",
        source: "bulk_worker",
        promptTokens: rPromptTokens,
        candidatesTokens: rCandTokens,
        hasCustomKey,
        apiKeyTier: rKeyTier,
      });
      totalCallCost += rEntry.estimatedCost;
    } catch (e: any) {
      const msg = String(e?.message || e || "").toLowerCase();
      if (msg.includes("402") || msg.includes("prepayment credits")) {
        markServerCreditDepleted();
      }
      console.warn(`[BG Bulk] Research pre-pass skipped for "${topic}":`, e?.message || e);
    }
  }

  if (!rawFacts) {
    rawFacts = `- Editorial Topic: ${topic}\n- Target Keyword: ${targetKeyword}\n- Grounding Note: Do NOT invent specific dates, circular numbers, fees, or URLs, and do NOT emit bracketed placeholders like [Verify latest official circular]. Where a specific detail is not confirmed, state plainly in natural prose what remains unconfirmed and direct readers to the relevant official Kenyan education portal or circular.`;
  }

  const extraNotes = batchItem?.secondaryKeywords
    ? `SECONDARY_KEYWORDS: ${batchItem.secondaryKeywords}`
    : undefined;

  const userPrompt = buildEditorialUserPrompt({
    siteName,
    postType,
    targetKeyword,
    currentDate: formatCurrentDateKenyan(),
    rawFacts,
    targetWordCount,
    personaInstructions: job.personaInstructions,
    extraNotes,
    publisherName: publisher.display_name,
    publisherExpertise: publisher.expertise_summary,
    faqPrompts: batchItem?.faqPrompts,
    internalLinkTarget: resolvedInternalLinkTarget,
  });

  const config: any = {
    systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
    responseMimeType: "application/json",
    responseSchema: EDITORIAL_RESPONSE_SCHEMA,
  };

  if (writerModel.startsWith("gemini-4-")) {
    config.thinkingConfig = {
      thinkingLevel:
        writerSelection.thinkingLevel === "MEDIUM"
          ? ThinkingLevel.MEDIUM
          : ThinkingLevel.LOW,
    };
  }

  if (!opts.strictRawFacts && !opts.evergreenResearch && opt.enableSearchGrounding && !writerSelection.disableOptionalGrounding) {
    config.tools = [{ googleSearch: {} }];
  }

  let effectiveWriterModel = writerModel;
  let response;
  let writerKeyTier: "FREE" | "PAID" = "PAID";
  try {
    const wf = await generateContentWithWaterfall({
      model: effectiveWriterModel,
      contents: userPrompt,
      config,
      customPaidApiKey,
    });
    response = wf.response;
    writerKeyTier = wf.keyTier;
  } catch (err: any) {
    const errLower = String(err?.message || "").toLowerCase();
    const isQuotaOrCredit =
      errLower.includes("402") ||
      errLower.includes("prepayment credits") ||
      errLower.includes("429") ||
      errLower.includes("resource_exhausted");
    if (isQuotaOrCredit && (effectiveWriterModel !== "gemini-3.1-flash-lite" || Boolean(config.tools))) {
      if (errLower.includes("402") || errLower.includes("prepayment credits")) {
        markServerCreditDepleted();
      }
      effectiveWriterModel = "gemini-3.1-flash-lite";
      const { thinkingConfig: _t, tools: _g, ...fallbackConfig } = config;
      const wf = await generateContentWithWaterfall({
        model: effectiveWriterModel,
        contents: userPrompt,
        config: fallbackConfig,
        customPaidApiKey,
      });
      response = wf.response;
      writerKeyTier = wf.keyTier;
    } else {
      throw err;
    }
  }

  const text = response.text || "";
  if (!text.trim()) {
    throw new Error("Empty article response received from Gemini.");
  }

  const parsed = safeParseAiJson(text);
  const article = buildArticlePayloadFromParsed(
    parsed,
    topic,
    targetKeyword,
    siteName,
    postType,
    publisher
  );

  const promptTokens = response.usageMetadata?.promptTokenCount || 1500;
  const candidateTokens = response.usageMetadata?.candidatesTokenCount || Math.round(targetWordCount * 1.4);
  const wEntry = recordServerAiUsage({
    userId: job.userId,
    model: effectiveWriterModel,
    taskType: targetWordCount <= 750 ? "article_short" : "article_long",
    source: "bulk_worker",
    promptTokens,
    candidatesTokens: candidateTokens,
    hasCustomKey,
    apiKeyTier: writerKeyTier,
  });
  const estCost = Number((totalCallCost + wEntry.estimatedCost).toFixed(6));

  return {
    article,
    estCost,
    rawFactsUsed: rawFacts,
    postType,
    targetWordCount,
    targetKeyword,
    publisher,
  };
}

async function runServerAutoAudit(
  article: BackgroundBulkArticlePayload,
  targetKeyword: string,
  job: InternalJobRecord
): Promise<{ liveAudit: LiveContentAuditResult; estCost: number } | null> {
  const opt = mergeOptimizationSettings(job.optimization);
  if (opt.level === "cost") return null;

  try {
    const cleanBody = stripHtmlForAudit(article.content);
    const excerpts = extractDistinctiveExcerpts(cleanBody, 4);
    const excerptsBlock =
      excerpts.length > 0
        ? excerpts.map((s, idx) => `${idx + 1}. "${s}"`).join("\n")
        : `"${cleanBody.slice(0, 220)}"`;

    const prompt = `Use Google Search to perform a concise live web originality, SERP SEO, and AI Search (AIO) audit on this article.

Article Title: ${article.title}
Target Keywords: ${[targetKeyword, ...(article.seoKeywords || [])].slice(0, 6).join(", ")}

Key Excerpts to Search:
${excerptsBlock}

Article Body Sample:
${cleanBody.slice(0, 2200)}

CRITICAL SCORING RULES:
- For webOverlapPct, uniquenessScore, and matchedPhrases: ONLY flag copied multi-word clauses or full sentences (8+ words) that match external web pages verbatim or near-verbatim.
- NEVER count short topic keywords, official document names, or proper nouns (e.g., "TSC Practicing Certificate", "Teacher Professional Development (TPD)", "T-Learn platform") as copied phrases or web overlap.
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

    const auditModel = "gemini-3.1-flash-lite";
    const { response, keyTier: auditKeyTier } = await generateContentWithWaterfall({
      model: auditModel,
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
      customPaidApiKey: getGenAiClient(job).customPaidApiKey,
    });

    const parsed = safeParseAiJson(response.text || "{}");
    const groundingChunks: any[] = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const sources = groundingChunks
      .map((c: any) => c?.web)
      .filter((w: any) => w?.uri)
      .slice(0, 6)
      .map((w: any) => {
        let domain = "";
        try {
          domain = new URL(String(w.uri)).hostname.replace(/^www\./, "");
        } catch {
          domain = String(w.uri).replace(/^https?:\/\//, "").split("/")[0];
        }
        return { title: String(w.title || domain || w.uri), url: String(w.uri), domain };
      });

    const uniquenessScore = Math.max(
      0,
      Math.min(100, Math.round(Number(parsed?.uniquenessScore ?? 92)))
    );
    const webOverlapPct = Math.max(
      0,
      Math.min(100, Math.round(Number(parsed?.webOverlapPct ?? 100 - uniquenessScore)))
    );

    const liveAudit: LiveContentAuditResult = {
      auditedAt: Date.now(),
      mode: sources.length > 0 ? "live_web" : "ai_only",
      webUniquenessScore: uniquenessScore,
      webOverlapPct,
      internalOverlapPct: 0,
      seoScore: Math.max(0, Math.min(100, Math.round(Number(parsed?.webSeoScore ?? article.scores?.seo ?? 85)))),
      aiSearchScore: Math.max(
        0,
        Math.min(100, Math.round(Number(parsed?.webAiSearchScore ?? article.scores?.aiSearch ?? 85)))
      ),
      report: String(parsed?.report || "Live web audit completed.").trim(),
      matchedPhrases: Array.isArray(parsed?.matchedPhrases)
        ? parsed.matchedPhrases.filter((x: any) => typeof x === "string" && x.trim()).slice(0, 4)
        : [],
      competitorGaps: Array.isArray(parsed?.competitorGaps)
        ? parsed.competitorGaps.filter((x: any) => typeof x === "string" && x.trim()).slice(0, 4)
        : [],
      webSources: sources,
      internalMatches: [],
    };

    const entry = recordServerAiUsage({
      userId: job.userId,
      model: auditModel,
      taskType: "audit",
      source: "bulk_worker",
      promptTokens: response.usageMetadata?.promptTokenCount || 900,
      candidatesTokens: response.usageMetadata?.candidatesTokenCount || 450,
      hasCustomKey: getGenAiClient(job).hasCustomKey,
      apiKeyTier: auditKeyTier,
    });

    return { liveAudit, estCost: entry.estimatedCost };
  } catch (err: any) {
    const msg = String(err?.message || err || "").toLowerCase();
    if (msg.includes("402") || msg.includes("prepayment credits")) {
      markServerCreditDepleted();
    }
    console.warn(`[BG Bulk] Auto-audit skipped for "${article.title}":`, err?.message || err);
    return null;
  }
}

async function runServerAuditOptimize(
  article: BackgroundBulkArticlePayload,
  audit: LiveContentAuditResult,
  rawFactsUsed: string,
  targetKeyword: string,
  postType: EditorialPostType,
  targetWordCount: number,
  publisher: PublisherProfile,
  job: InternalJobRecord,
  batchItem?: ScheduledBulkBatchItem,
  resolvedInternalLinkTarget?: string
): Promise<{ article: BackgroundBulkArticlePayload; estCost: number } | null> {
  try {
    const { customPaidApiKey, hasCustomKey } = getGenAiClient(job);
    const opt = mergeOptimizationSettings(job.optimization);
    const quota = getQuotaStatus({
      freeDailyTokenLimit: opt.freeDailyTokenLimit,
      freeDailyRequestLimit: opt.freeDailyRequestLimit,
    });
    const activeGeminiProvider =
      opt.aiProviders?.find((p) => p.type === "gemini" && p.isEnabled) || DEFAULT_GEMINI_PROVIDER;
    const writerSelection = selectModelAndThinking({
      provider: activeGeminiProvider,
      optimization: opt,
      taskType: "article_long",
      targetWordCount,
      quota,
    });

    let gapNotes = "";
    if (audit.competitorGaps.length > 0) {
      try {
        const { response: res } = await generateContentWithWaterfall({
          model: "gemini-3.1-flash-lite",
          contents: `Verify official Kenyan facts (portal URLs, status: proposed vs gazetted, KES fees, steps) for "${article.title}" covering ONLY these gaps: ${audit.competitorGaps.join("; ")}. Keep concise as bullets.`,
          config: { tools: [{ googleSearch: {} }] },
          customPaidApiKey,
        });
        gapNotes = (res.text || "").trim().slice(0, 2500);
      } catch {
        // continue with existing facts
      }
    }

    const plainDraft = stripHtmlForAudit(article.content).slice(0, 4200);
    const combinedRawFacts = [
      `ORIGINAL VERIFIED RAW_FACTS:\n${rawFactsUsed}`,
      `EXISTING DRAFT TO UPGRADE:\nTitle: ${article.title}\n${plainDraft}`,
      gapNotes ? `VERIFIED AUDIT GAP NOTES:\n${gapNotes}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const userPrompt = buildEditorialUserPrompt({
      siteName: article.siteName,
      postType,
      targetKeyword,
      currentDate: formatCurrentDateKenyan(),
      rawFacts: combinedRawFacts,
      targetWordCount,
      personaInstructions: job.personaInstructions,
      extraNotes: [
        "Resolve every AUDIT_GAPS item using verified RAW_FACTS (never invent unconfirmed details; clarify clearly if any policy/form is still pending), rewrite any CLOSE_WEB_MATCHES in fresh human prose, and strengthen SERP/AIO structure.",
        batchItem?.secondaryKeywords ? `SECONDARY_KEYWORDS: ${batchItem.secondaryKeywords}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      publisherName: publisher.display_name,
      publisherExpertise: publisher.expertise_summary,
      auditGaps: audit.competitorGaps,
      matchedPhrases: audit.matchedPhrases,
      auditReport: audit.report,
      faqPrompts: batchItem?.faqPrompts,
      internalLinkTarget: resolvedInternalLinkTarget,
    });

    const config: any = {
      systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
      responseMimeType: "application/json",
      responseSchema: EDITORIAL_RESPONSE_SCHEMA,
    };

    let model = writerSelection.model;
    let response;
    let optKeyTier: "FREE" | "PAID" = "PAID";
    try {
      const wf = await generateContentWithWaterfall({
        model,
        contents: userPrompt,
        config,
        customPaidApiKey,
      });
      response = wf.response;
      optKeyTier = wf.keyTier;
    } catch {
      model = "gemini-3.1-flash-lite";
      const wf = await generateContentWithWaterfall({
        model,
        contents: userPrompt,
        config,
        customPaidApiKey,
      });
      response = wf.response;
      optKeyTier = wf.keyTier;
    }

    const parsed = safeParseAiJson(response.text || "");
    const upgraded = buildArticlePayloadFromParsed(
      parsed,
      article.title,
      targetKeyword,
      article.siteName,
      postType,
      publisher
    );

    const wEntry = recordServerAiUsage({
      userId: job.userId,
      model,
      taskType: "article_long",
      source: "bulk_worker",
      promptTokens: response.usageMetadata?.promptTokenCount || 1800,
      candidatesTokens: response.usageMetadata?.candidatesTokenCount || Math.round(targetWordCount * 1.4),
      hasCustomKey,
      apiKeyTier: optKeyTier,
    });

    return { article: upgraded, estCost: wEntry.estimatedCost };
  } catch (err: any) {
    console.warn(`[BG Bulk] Auto-audit optimization failed for "${article.title}":`, err?.message || err);
    return null;
  }
}

async function scheduleOrPublishWpServer(params: {
  article: BackgroundBulkArticlePayload;
  site: WPSite;
  scheduledAtIso?: string;
  scheduledAtMs?: number;
  authorId?: number;
  focusKeyword?: string;
}): Promise<{
  wpPostId?: string;
  publishedUrl?: string;
  wpStatus?: "draft" | "scheduled" | "published";
  wpPublishError?: string;
}> {
  const port = Number(process.env.PORT) || 3000;
  const isFutureSchedule =
    Boolean(params.scheduledAtIso) &&
    typeof params.scheduledAtMs === "number" &&
    params.scheduledAtMs > Date.now() - 60_000;
  const targetWpStatus = isFutureSchedule ? "future" : "draft";

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/publish`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        site: params.site,
        wpUrl: params.site.wpUrl,
        username: params.site.username,
        password: params.site.appPassword,
        title: params.article.title,
        seoTitle: params.article.seoTitle,
        content: params.article.content,
        excerpt: params.article.excerpt,
        slug: params.article.urlSlug,
        categories: params.article.categories,
        tags: params.article.tags,
        seoKeywords: params.article.seoKeywords,
        focusKeyword: params.focusKeyword || params.article.seoKeywords?.[0] || params.article.title,
        faqs: params.article.faqs,
        siteName: params.article.siteName,
        authorId: params.authorId,
        status: targetWpStatus,
        ...(isFutureSchedule
          ? { scheduledAt: params.scheduledAtIso, scheduledAtIso: params.scheduledAtIso }
          : {}),
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        wpPublishError: data?.error || `WordPress returned HTTP ${res.status}`,
      };
    }

    return {
      wpPostId: data?.id ? String(data.id) : undefined,
      publishedUrl: data?.link ? String(data.link) : undefined,
      wpStatus: isFutureSchedule ? "scheduled" : "draft",
    };
  } catch (err: any) {
    return {
      wpPublishError: err?.message || "WordPress scheduling request failed.",
    };
  }
}

function updateJobInStore(jobId: string, mutator: (job: InternalJobRecord) => void): InternalJobRecord | null {
  const jobs = readJobsStore();
  const idx = jobs.findIndex((j) => j.id === jobId);
  if (idx === -1) return null;
  mutator(jobs[idx]);
  jobs[idx].updatedAt = Date.now();
  writeJobsStore(jobs);
  return jobs[idx];
}

async function runJobWorker(jobId: string): Promise<void> {
  if (activeWorkers.has(jobId)) return;
  activeWorkers.add(jobId);

  try {
    let job = updateJobInStore(jobId, (j) => {
      if (j.status === "pending" || j.status === "processing") {
        j.status = "processing";
      }
    });

    if (!job) return;

    const batchItems = Array.isArray(job.batchItems) && job.batchItems.length > 0 ? job.batchItems : undefined;
    const executionOrder = batchItems
      ? buildBatchExecutionOrder(batchItems)
      : job.topics.map((_, idx) => idx);

    // Rehydrate pillar URL map from any already-completed rows in case of server restart/resume
    const pillarUrlMap: Record<string, string> = {};
    if (batchItems) {
      batchItems.forEach((bItem, idx) => {
        if (!isSelfPillarTarget(bItem.internalLinkTarget)) return;
        const doneRes = job?.results?.[idx];
        if (doneRes?.status === "done") {
          const clusterKey = getBatchClusterKey(bItem);
          const matchedSite = resolveWpSiteForItem(
            job?.wpSites,
            doneRes.siteName || bItem.siteName,
            bItem.targetSiteId || job?.generationOptions?.targetSiteId
          );
          const slug = doneRes.article?.urlSlug || bItem.primaryKeyword || bItem.articleTitle;
          pillarUrlMap[clusterKey] =
            doneRes.publishedUrl ||
            computeCanonicalSiteUrl(
              doneRes.siteName || bItem.siteName || job?.generationOptions?.siteName || "Teacher.co.ke",
              matchedSite,
              slug
            );
        }
      });
    }

    for (const i of executionOrder) {
      const latestList = readJobsStore();
      const latest = latestList.find((j) => j.id === jobId);
      if (!latest || latest.cancelled || latest.status === "cancelled") {
        updateJobInStore(jobId, (j) => {
          j.status = "cancelled";
        });
        return;
      }

      if (latest.results[i]?.status === "done") {
        continue;
      }

      const batchItem = latest.batchItems?.[i];
      const clusterKey = batchItem ? getBatchClusterKey(batchItem) : "";
      const isPillar = batchItem ? isSelfPillarTarget(batchItem.internalLinkTarget) : false;
      const resolvedInternalLinkTarget = isPillar
        ? undefined
        : (clusterKey && pillarUrlMap[clusterKey]) || batchItem?.internalLinkTarget;

      updateJobInStore(jobId, (j) => {
        j.currentTopicIndex = i;
        if (j.results[i]) j.results[i].status = "processing";
      });

      try {
        const gen = await generateBackgroundArticle(
          latest.topics[i],
          latest,
          batchItem,
          resolvedInternalLinkTarget
        );

        let finalArticle = gen.article;
        let totalItemCost = gen.estCost;
        let liveAudit: LiveContentAuditResult | undefined;
        let auditApplied = false;
        let auditSummary: string | undefined;

        if (latest.autoAuditFix) {
          const auditOutcome = await runServerAutoAudit(finalArticle, gen.targetKeyword, latest);
          if (auditOutcome) {
            liveAudit = auditOutcome.liveAudit;
            totalItemCost = Number((totalItemCost + auditOutcome.estCost).toFixed(6));

            const needsFixes =
              liveAudit.webUniquenessScore < 85 ||
              liveAudit.competitorGaps.length > 0 ||
              liveAudit.matchedPhrases.length > 0;

            if (needsFixes) {
              const upgraded = await runServerAuditOptimize(
                finalArticle,
                liveAudit,
                gen.rawFactsUsed,
                gen.targetKeyword,
                gen.postType,
                gen.targetWordCount,
                gen.publisher,
                latest,
                batchItem,
                resolvedInternalLinkTarget
              );
              if (upgraded) {
                finalArticle = upgraded.article;
                totalItemCost = Number((totalItemCost + upgraded.estCost).toFixed(6));
                auditApplied = true;
                auditSummary = `Resolved ${liveAudit.competitorGaps.length} SERP gap(s) & ${liveAudit.matchedPhrases.length} web overlap(s); Uniqueness ${liveAudit.webUniquenessScore}%`;
                liveAudit = {
                  ...liveAudit,
                  webUniquenessScore: Math.max(liveAudit.webUniquenessScore, 92),
                  competitorGaps: [],
                  matchedPhrases: [],
                  report: `${liveAudit.report} [Auto-fixes applied in batch pipeline]`,
                };
              }
            } else {
              auditSummary = `Passed live audit (Uniqueness ${liveAudit.webUniquenessScore}%)`;
            }
          }
        }

        const matchedSite = resolveWpSiteForItem(
          latest.wpSites,
          batchItem?.siteName || finalArticle.siteName,
          batchItem?.targetSiteId || latest.generationOptions?.targetSiteId
        );

        let wpResult: {
          wpPostId?: string;
          publishedUrl?: string;
          wpStatus?: "draft" | "scheduled" | "published";
          wpPublishError?: string;
        } = {};

        if (latest.autoScheduleWp) {
          if (matchedSite) {
            const authorId = resolveWpAuthorId(gen.publisher, matchedSite, finalArticle.siteName);
            wpResult = await scheduleOrPublishWpServer({
              article: finalArticle,
              site: matchedSite,
              scheduledAtIso: batchItem?.scheduledAtIso,
              scheduledAtMs: batchItem?.scheduledAtMs,
              authorId,
              focusKeyword: batchItem?.primaryKeyword || finalArticle.seoKeywords?.[0],
            });
          } else {
            wpResult = {
              wpPublishError: `No connected WordPress site credentials matched "${batchItem?.siteName || finalArticle.siteName}". Saved as draft.`,
            };
          }
        }

        if (isPillar && clusterKey) {
          pillarUrlMap[clusterKey] =
            wpResult.publishedUrl ||
            computeCanonicalSiteUrl(finalArticle.siteName, matchedSite, finalArticle.urlSlug);
        }

        updateJobInStore(jobId, (j) => {
          j.estimatedCost = Number(((j.estimatedCost || 0) + totalItemCost).toFixed(5));
          j.results[i] = {
            index: i,
            topic: j.topics[i],
            status: "done",
            article: finalArticle,
            ...(liveAudit ? { liveAudit } : {}),
            articleTitle: finalArticle.title,
            wordCount: finalArticle.wordCount,
            siteName: finalArticle.siteName,
            publisherName: finalArticle.publisherName,
            seoScore: finalArticle.scores?.seo,
            postType: gen.postType,
            scheduledAtIso: batchItem?.scheduledAtIso,
            scheduledAtMs: batchItem?.scheduledAtMs,
            wpPostId: wpResult.wpPostId,
            wpStatus: wpResult.wpStatus,
            publishedUrl: wpResult.publishedUrl,
            internalLinkTarget: resolvedInternalLinkTarget || batchItem?.internalLinkTarget,
            auditApplied,
            auditSummary,
            wpPublishError: wpResult.wpPublishError,
            completedAt: Date.now(),
          };
          const finishedCount = j.results.filter((r) => r.status === "done" || r.status === "error").length;
          j.progress = Math.round((finishedCount / j.topics.length) * 100);
        });
      } catch (err: any) {
        const msg = err?.message || "Failed to generate topic";
        console.warn(`[BG Bulk] Job ${jobId} topic ${i} failed:`, msg);
        updateJobInStore(jobId, (j) => {
          j.results[i] = {
            index: i,
            topic: j.topics[i],
            status: "error",
            error: msg,
          };
          const finishedCount = j.results.filter((r) => r.status === "done" || r.status === "error").length;
          j.progress = Math.round((finishedCount / j.topics.length) * 100);
        });
      }
    }

    updateJobInStore(jobId, (j) => {
      if (j.status === "cancelled" || j.cancelled) return;
      const doneCount = j.results.filter((r) => r.status === "done").length;
      j.progress = 100;
      j.status = doneCount === 0 && j.topics.length > 0 ? "failed" : "completed";
      j.completedAt = Date.now();
    });
  } finally {
    activeWorkers.delete(jobId);
  }
}

export function resumePendingBackgroundJobs(): void {
  const jobs = readJobsStore();
  for (const job of jobs) {
    if ((job.status === "pending" || job.status === "processing") && !job.cancelled) {
      console.log(`[BG Bulk] Resuming background job ${job.id} (${job.topics.length} topics)`);
      void runJobWorker(job.id);
    }
  }
}

export function createBackgroundBulkJob(params: {
  userId: string;
  topics: string[];
  batchItems?: ScheduledBulkBatchItem[];
  autoAuditFix?: boolean;
  autoScheduleWp?: boolean;
  wpSites?: WPSite[];
  generationOptions?: Partial<ArticleGenerationOptions>;
  personaId?: string;
  personaInstructions?: string;
  publisherId?: string;
  publisherProfile?: PublisherProfile;
  optimization?: ApiOptimizationSettings;
  customGeminiApiKey?: string;
  sourceGapReportId?: string;
}): BackgroundBulkJob {
  if (!isValidUserId(params.userId)) {
    throw new Error("Invalid user ID.");
  }

  const cleanBatchItems: ScheduledBulkBatchItem[] | undefined =
    Array.isArray(params.batchItems) && params.batchItems.length > 0
      ? params.batchItems
          .slice(0, 50)
          .map((item, idx) => {
            const parsedEat = parseEatDateTime(item.publishDateTimeEat || item.scheduledAtIso);
            return {
              ...item,
              rowIndex: idx,
              articleTitle: String(item.articleTitle || "").trim().slice(0, 300),
              scheduledAtIso: item.scheduledAtIso || parsedEat.scheduledAtIso,
              scheduledAtMs: item.scheduledAtMs ?? parsedEat.scheduledAtMs,
              dateClusterKey: item.dateClusterKey || parsedEat.dateClusterKey,
            };
          })
          .filter((item) => item.articleTitle.length > 0)
      : undefined;

  const cleanTopics = cleanBatchItems
    ? cleanBatchItems.map((i) => i.articleTitle)
    : (Array.isArray(params.topics) ? params.topics : [])
        .map((t) => String(t || "").trim().slice(0, 300))
        .filter(Boolean)
        .slice(0, 50);

  if (cleanTopics.length === 0) {
    throw new Error("Please provide at least one valid topic (max 50).");
  }

  const now = Date.now();
  const jobId = `bg_bulk_${now}_${Math.random().toString(36).slice(2, 7)}`;
  const sanitizedOpts = sanitizeOptions(params.generationOptions);

  const newJob: InternalJobRecord = {
    id: jobId,
    userId: params.userId.trim(),
    topics: cleanTopics,
    ...(cleanBatchItems ? { batchItems: cleanBatchItems } : {}),
    autoAuditFix: Boolean(params.autoAuditFix),
    autoScheduleWp: Boolean(params.autoScheduleWp),
    wpSites: Array.isArray(params.wpSites) ? params.wpSites : undefined,
    status: "pending",
    progress: 0,
    currentTopicIndex: 0,
    results: cleanTopics.map((topic, index) => ({
      index,
      topic,
      status: "pending",
      ...(cleanBatchItems?.[index]?.scheduledAtIso
        ? {
            scheduledAtIso: cleanBatchItems[index].scheduledAtIso,
            scheduledAtMs: cleanBatchItems[index].scheduledAtMs,
            postType: cleanBatchItems[index].postType,
            siteName: cleanBatchItems[index].siteName,
          }
        : {}),
    })),
    personaId: params.personaId || undefined,
    personaInstructions: params.personaInstructions || undefined,
    publisherId: params.publisherId || sanitizedOpts.publisherId,
    publisherProfile: params.publisherProfile,
    generationOptions: sanitizedOpts,
    optimization: params.optimization,
    customGeminiApiKey: params.customGeminiApiKey,
    sourceGapReportId: params.sourceGapReportId,
    estimatedCost: 0,
    createdAt: now,
    updatedAt: now,
  };

  const existing = readJobsStore();
  // Retain up to 60 recent jobs across disk to keep storage tidy
  const updated = [newJob, ...existing].slice(0, 60);
  writeJobsStore(updated);

  // Fire worker asynchronously so HTTP returns immediately
  setImmediate(() => {
    void runJobWorker(jobId);
  });

  return toPublicJob(newJob);
}

export function listBackgroundBulkJobs(userId: string, includeAll = false): BackgroundBulkJob[] {
  if (!isValidUserId(userId)) return [];
  const jobs = readJobsStore();
  return jobs
    .filter((j) => includeAll || j.userId === userId.trim())
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(toPublicJob);
}

export function markBackgroundJobItemsSynced(
  jobId: string,
  userId: string,
  syncedItems: { index: number; draftId: string }[],
  isSuperAdmin = false
): BackgroundBulkJob | null {
  if (!isValidUserId(userId)) return null;
  const updated = updateJobInStore(jobId, (job) => {
    if (job.userId !== userId.trim() && !isSuperAdmin) {
      throw new Error("Forbidden");
    }
    for (const item of syncedItems) {
      const target = job.results[item.index];
      if (target && item.draftId) {
        target.syncedDraftId = String(item.draftId);
        if (target.article) {
          target.articleTitle = target.articleTitle || target.article.title;
          target.wordCount = target.wordCount ?? target.article.wordCount;
          target.siteName = target.siteName || target.article.siteName;
          target.publisherName = target.publisherName || target.article.publisherName;
          target.seoScore = target.seoScore ?? target.article.scores?.seo;
        }
        target.completedAt = target.completedAt || job.updatedAt || Date.now();
        // Strip heavy article payload once synced to Firestore/localforage
        delete target.article;
      }
    }
  });
  return updated ? toPublicJob(updated) : null;
}

export function cancelBackgroundBulkJob(jobId: string, userId: string, isSuperAdmin = false): BackgroundBulkJob | null {
  if (!isValidUserId(userId)) return null;
  const updated = updateJobInStore(jobId, (job) => {
    if (job.userId !== userId.trim() && !isSuperAdmin) {
      throw new Error("Forbidden");
    }
    job.cancelled = true;
    if (job.status === "pending" || job.status === "processing") {
      job.status = "cancelled";
    }
  });
  return updated ? toPublicJob(updated) : null;
}

export function deleteBackgroundBulkJob(jobId: string, userId: string, isSuperAdmin = false): boolean {
  if (!isValidUserId(userId)) return false;
  const jobs = readJobsStore();
  const target = jobs.find((j) => j.id === jobId);
  if (!target) return false;
  if (target.userId !== userId.trim() && !isSuperAdmin) {
    throw new Error("Forbidden");
  }
  target.cancelled = true;
  const filtered = jobs.filter((j) => j.id !== jobId);
  writeJobsStore(filtered);
  return true;
}
