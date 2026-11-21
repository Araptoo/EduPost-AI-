import fs from "fs";
import path from "path";
import { GoogleGenAI } from "@google/genai";
import {
  ApiOptimizationSettings,
  ArticleGenerationOptions,
  BackgroundBulkArticlePayload,
  BackgroundBulkJob,
  PublisherProfile,
} from "../src/types";
import {
  EDITORIAL_RESPONSE_SCHEMA,
  EDITORIAL_SYSTEM_INSTRUCTION,
  buildEditorialUserPrompt,
  formatCurrentDateKenyan,
  mapPurposeToEditorialPostType,
  markdownToWpHtml,
} from "../src/lib/editorialConfig";
import {
  DEFAULT_PUBLISHERS,
  appendPublisherFooterToMarkdown,
  normalizePublisherProfile,
} from "../src/lib/publishers";
import { isValidUserId } from "./securityPin";

interface InternalJobRecord extends BackgroundBulkJob {
  personaInstructions?: string;
  publisherProfile?: PublisherProfile;
  optimization?: ApiOptimizationSettings;
  customGeminiApiKey?: string;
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
  const { customGeminiApiKey: _k, personaInstructions: _p, ...rest } = job;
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

async function generateBackgroundArticle(
  topic: string,
  job: InternalJobRecord
): Promise<{ article: BackgroundBulkArticlePayload; estCost: number }> {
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
    httpOptions: {
      headers: { "User-Agent": "aistudio-build" },
    },
  });

  const opts = sanitizeOptions(job.generationOptions);
  const postType = mapPurposeToEditorialPostType(opts.purpose, opts.targetWordCount);
  const siteName = opts.siteName || "Teacher.co.ke";
  const targetKeyword = (opts.targetKeyword || topic).trim();
  const publisher = job.publisherProfile
    ? normalizePublisherProfile(job.publisherProfile)
    : DEFAULT_PUBLISHERS[0];

  const isQuality = job.optimization?.level === "quality";
  const isCost = job.optimization?.level === "cost";
  const researchModel = "gemini-3.1-flash-lite";
  const writerModel = isCost ? "gemini-3.1-flash-lite" : "gemini-4-hydrogen";

  let rawFacts = (opts.rawFacts || "").trim();
  if (!rawFacts && !opts.strictRawFacts) {
    try {
      const researchPrompt = `Research and compile verified, factual source notes (RAW_FACTS) for a Kenyan education ${opts.purpose} targeting ~${opts.targetWordCount} words on: "${topic}".
Include ONLY verifiable details found via search:
1. Official announcing body/agencies (TSC, KNEC, Ministry of Education, KICD, KUCCPS, HELB).
2. Exact dates, deadlines, KES figures, T-Scale grades, USSD/SMS codes, Paybills, circular numbers, and official portal URLs where verified.
3. Eligibility requirements, step-by-step procedures, and 3 common reader FAQs.
Format cleanly as bulleted factual notes.`;

      const researchRes = await genAI.models.generateContent({
        model: researchModel,
        contents: researchPrompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
      });
      rawFacts = (researchRes.text || "").trim().slice(0, 6500);
    } catch (e: any) {
      console.warn(`[BG Bulk] Research pre-pass skipped for "${topic}":`, e?.message || e);
    }
  }

  if (!rawFacts) {
    rawFacts = `- Editorial Topic: ${topic}\n- Target Keyword: ${targetKeyword}\n- Note: Mark any unverified specific dates, circular numbers, fees, or URLs as [Verify latest official circular].`;
  }

  const userPrompt = buildEditorialUserPrompt({
    siteName,
    postType,
    targetKeyword,
    currentDate: formatCurrentDateKenyan(),
    rawFacts,
    targetWordCount: opts.targetWordCount,
    personaInstructions: job.personaInstructions,
    publisherName: publisher.display_name,
    publisherExpertise: publisher.expertise_summary,
  });

  const config: any = {
    systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
    responseMimeType: "application/json",
    responseSchema: EDITORIAL_RESPONSE_SCHEMA,
  };

  if (!opts.strictRawFacts && !opts.evergreenResearch && job.optimization?.enableSearchGrounding) {
    config.tools = [{ googleSearch: {} }];
  }

  const response = await genAI.models.generateContent({
    model: writerModel,
    contents: userPrompt,
    config,
  });

  const text = response.text || "";
  if (!text.trim()) {
    throw new Error("Empty article response received from Gemini.");
  }

  const parsed = safeParseAiJson(text);
  if (parsed?.error && typeof parsed.error === "string" && parsed.error.trim()) {
    throw new Error(parsed.error.trim());
  }

  const title = (parsed?.post_h1 || parsed?.title || topic).trim();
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
        .map((f: any) => ({ question: String(f.question).trim(), answer: String(f.answer).trim() }))
    : [];

  const seoKeywords = Array.isArray(parsed?.seoKeywords)
    ? parsed.seoKeywords.filter((k: any) => typeof k === "string" && k.trim()).slice(0, 10)
    : [targetKeyword];

  const promptTokens = response.usageMetadata?.promptTokenCount || 1500;
  const candidateTokens = response.usageMetadata?.candidatesTokenCount || Math.round(opts.targetWordCount * 1.4);
  const estCost =
    (promptTokens * (isQuality ? 3.5 : 0.075) + candidateTokens * (isQuality ? 10.5 : 0.3)) / 1_000_000;

  return {
    estCost,
    article: {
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
      scores:
        parsed?.scores && typeof parsed.scores.seo === "number"
          ? parsed.scores
          : { seo: 92, plagiarism: 99, aiSearch: 94 },
      socialMediaSnippets: Array.isArray(parsed?.socialMediaSnippets) ? parsed.socialMediaSnippets : [],
      wordCount: countWords(contentHtml),
    },
  };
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

    for (let i = 0; i < job.topics.length; i++) {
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

      updateJobInStore(jobId, (j) => {
        j.currentTopicIndex = i;
        if (j.results[i]) j.results[i].status = "processing";
      });

      try {
        const { article, estCost } = await generateBackgroundArticle(latest.topics[i], latest);
        updateJobInStore(jobId, (j) => {
          j.estimatedCost = Number(((j.estimatedCost || 0) + estCost).toFixed(5));
          j.results[i] = {
            index: i,
            topic: j.topics[i],
            status: "done",
            article,
            articleTitle: article.title,
            wordCount: article.wordCount,
            siteName: article.siteName,
            publisherName: article.publisherName,
            seoScore: article.scores?.seo,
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
  const cleanTopics = (Array.isArray(params.topics) ? params.topics : [])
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
    status: "pending",
    progress: 0,
    currentTopicIndex: 0,
    results: cleanTopics.map((topic, index) => ({
      index,
      topic,
      status: "pending",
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
