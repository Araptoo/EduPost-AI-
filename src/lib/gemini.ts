import { ApiOptimizationSettings, AiType as Type, ArticleGenerationOptions, FaqItem } from "../types";
import { unifiedAiCall, logApiUsage, withRetry, checkBudget } from "./ai";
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

export { logApiUsage, withRetry, checkBudget };

// Optimization 1: Local Caching
const getCacheKey = (fnName: string, params: any) => `gemini_cache_${fnName}_${JSON.stringify(params)}`;

function getCachedResponse(key: string) {
  const cached = localStorage.getItem(key);
  if (cached) {
    const { data, timestamp } = JSON.parse(cached);
    // Cache valid for 24 hours
    if (Date.now() - timestamp < 24 * 60 * 60 * 1000) {
      return data;
    }
  }
  return null;
}

function setCachedResponse(key: string, data: any) {
  localStorage.setItem(key, JSON.stringify({ data, timestamp: Date.now() }));
}

export function safeParseJson<T = any>(rawText: string | undefined | null, context = "AI response"): T {
  if (!rawText || !rawText.trim()) {
    throw new Error(`${context}: Empty response received from AI.`);
  }

  let cleaned = rawText.trim();
  // Strip wrapping markdown code fences (```json ... ``` or ``` ... ```)
  cleaned = cleaned
    .replace(/^```(?:json)?\s*[\r\n]*/i, "")
    .replace(/[\r\n]*```\s*$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Attempt to extract the outermost JSON object or array if surrounded by extra text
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
        // Fall through to descriptive error below
      }
    }

    throw new Error(`${context}: Received incomplete or invalid JSON from AI. Please try again.`);
  }
}

export async function callGeminiApi(params: any, optimization?: ApiOptimizationSettings): Promise<{ text: string; usage: any; candidates?: any[]; groundingMetadata?: any }> {
  // Map Gemini specific params to unified params if necessary
  // For backward compatibility, we ensure optimization is passed
  const opt = optimization || { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 };
  
  const result = await unifiedAiCall({
    contents: params.contents,
    model: params.model,
    config: params.generationConfig || params.config,
    optimization: opt
  });

  return {
    ...result,
    candidates: result.candidates || [],
    groundingMetadata: result.groundingMetadata || null,
  };
}

const DEFAULT_OPT: ApiOptimizationSettings = {
  level: "balanced",
  dailyTokenBudget: 0,
  autoFlashForUtilities: true,
  enableCaching: true,
  maxArticleTokens: 4000,
  maxUtilityTokens: 500,
  contextLimit: 2500,
};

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
  try {
    const cleanSubject = (subject || "").trim().slice(0, 600);
    if (!cleanSubject) return "";
    const researchPrompt = `Research and compile verified, factual source notes (RAW_FACTS) for a Kenyan education ${purposeLabel} targeting ~${targetWordCount} words on: "${cleanSubject}".

Include ONLY verifiable details found via search:
1. Official announcing body/agencies (e.g., Teachers Service Commission (TSC), KNEC, Ministry of Education, KICD, KUCCPS, HELB).
2. Exact dates, deadlines, KES fee/salary figures, T-Scale grades, USSD/SMS codes, Paybills, circular numbers, and official portal URLs where verified.
3. Eligibility requirements, step-by-step application procedures, or structured comparison points.
4. 3 to 5 common factual questions readers ask and verified answers.

Format cleanly as bulleted factual notes. Do not invent unverified dates or URLs.`;

    const res = await callGeminiApi({
      contents: researchPrompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    }, optimization);
    return (res.text || "").trim().slice(0, 6500);
  } catch (err) {
    console.warn("Search-grounded RAW_FACTS pre-pass skipped/failed:", err);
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
  const opts = resolveArticleOptions(options);
  const postType = mapPurposeToEditorialPostType(opts.purpose, opts.targetWordCount);
  const siteName = opts.siteName || "Teacher.co.ke";
  const targetKeyword = (opts.targetKeyword || topic || "Kenyan education updates").trim();
  const providedRawFacts = (opts.rawFacts || "").trim();

  const publisher = resolvePublisherById(opts.publisherId);

  // Optimization 1: Caching (keyed by length, purpose, siteName, targetKeyword, rawFacts, publisherId)
  const cacheKey = getCacheKey("generateEducationArticle_v3", {
    topic,
    personaInstructions,
    level: optimization.level,
    purpose: opts.purpose,
    targetWordCount: opts.targetWordCount,
    evergreenResearch: opts.evergreenResearch,
    siteName,
    targetKeyword,
    providedRawFacts,
    strictRawFacts: opts.strictRawFacts,
    publisherId: publisher.id,
  });
  if (optimization.enableCaching) {
    const cached = getCachedResponse(cacheKey);
    if (cached) return cached;
  }

  let rawFactsPayload = providedRawFacts;
  if (!rawFactsPayload && !opts.strictRawFacts) {
    const researched = await conductEvergreenResearch(
      topic || targetKeyword || "Trending Kenyan education policies (TSC, CBC, KNEC)",
      getPurposeLabel(opts.purpose),
      opts.targetWordCount,
      optimization
    );
    rawFactsPayload = researched || (topic ? `- Editorial Topic: ${topic.trim()}\n- Target Keyword: ${targetKeyword}\n- Note: Mark any unverified specific dates, circular numbers, fees, or URLs as [Verify latest official circular].` : "");
  } else if (providedRawFacts && opts.evergreenResearch && topic) {
    const researched = await conductEvergreenResearch(
      `${topic} (${providedRawFacts.slice(0, 200)})`,
      getPurposeLabel(opts.purpose),
      opts.targetWordCount,
      optimization
    );
    if (researched) {
      rawFactsPayload = `${providedRawFacts}\n\nADDITIONAL VERIFIED SEARCH NOTES:\n${researched}`;
    }
  }

  const userPrompt = buildEditorialUserPrompt({
    siteName,
    postType,
    targetKeyword,
    currentDate: formatCurrentDateKenyan(),
    rawFacts: rawFactsPayload,
    targetWordCount: opts.targetWordCount,
    personaInstructions,
    publisherName: publisher.display_name,
    publisherExpertise: publisher.expertise_summary,
  });

  const response = await callGeminiApi({
    contents: userPrompt,
    config: {
      systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
      ...(!opts.strictRawFacts && !opts.evergreenResearch && optimization.enableSearchGrounding ? { tools: [{ googleSearch: {} }] } : {}),
      responseMimeType: "application/json",
      responseSchema: EDITORIAL_RESPONSE_SCHEMA,
    },
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No content generated");
  const parsed = safeParseJson(text, "Failed to parse article data");
  const result = normalizeEditorialArticleResult(parsed, opts, topic || targetKeyword);
  
  if (optimization.enableCaching) {
    setCachedResponse(cacheKey, result);
  }
  
  return result;
}

export async function generateArticleVariation(originalArticle: { title: string; content: string }, brandVoice?: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  // Optimization 6: Context Truncation
  const truncatedContent = originalArticle.content.substring(0, optimization.contextLimit);

  const prompt = `Rewrite article V2. Voice: ${brandVoice || "neutral"}. Original: ${originalArticle.title} - ${truncatedContent}`;

  const response = await callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          content: { type: Type.STRING, description: "HTML content with natural flow. Do NOT wrap in <html> or <body> tags. Only use inner tags like <h2>, <p>, <ul>, etc." },
          excerpt: { type: Type.STRING },
          seoKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
          tags: { type: Type.ARRAY, items: { type: Type.STRING } },
          categories: { type: Type.ARRAY, items: { type: Type.STRING } },
          scores: {
            type: Type.OBJECT,
            description: "Content quality scores from 0 to 100 where higher is better.",
            properties: {
              seo: { type: Type.NUMBER, description: "SEO score from 0 to 100." },
              plagiarism: {
                type: Type.NUMBER,
                description: "Uniqueness/originality % from 0 to 100 (95-100 = highly unique). Never return 0 for original text.",
              },
              aiSearch: { type: Type.NUMBER, description: "AI Search readiness score from 0 to 100." },
            },
            required: ["seo", "plagiarism", "aiSearch"],
          },
        },
        required: ["title", "content", "excerpt", "seoKeywords", "tags", "categories", "scores"],
      },
    },
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No variation generated");
  const parsed = safeParseJson(text, "Failed to parse article variation data");
  return {
    ...parsed,
    scores: normalizeContentScores(parsed?.scores),
  };
}

export async function generateInternalLinkSuggestions(article: { title: string; content: string }, allArticles: { title: string; url: string }[], optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const truncatedContent = article.content.substring(0, optimization.contextLimit);

  const prompt = `Suggest internal links for:
  Title: ${article.title}
  Content: ${truncatedContent}
  
  Available:
  ${allArticles.slice(0, 50).map(a => `- ${a.title}: ${a.url}`).join("\n")}
  
  Suggest 3 relevant links. Provide: exact text to link, URL, and reason.`;

  const response = await callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            text: { type: Type.STRING, description: "The exact text from the article to be linked" },
            url: { type: Type.STRING, description: "The URL to link to" },
            reason: { type: Type.STRING, description: "Why this link is relevant" }
          },
          required: ["text", "url", "reason"],
        },
      },
    },
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No internal links generated");
  return safeParseJson(text, "Internal link suggestions");
}

export async function generateAutomaticInterlinkSuggestions(
  article: { title: string; content: string },
  allArticles: { id: string; title: string; type: string }[],
  optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }
): Promise<string[]> {
  if (!allArticles || allArticles.length === 0) return [];

  const truncatedContent = article.content.substring(0, optimization.contextLimit || 2000);
  
  // Format articles list for Gemini - up to 40 most relevant ones
  const articlesList = allArticles.slice(0, 40).map(a => `- ID: ${a.id} | Title: "${a.title}" | Type: ${a.type}`).join("\n");

  const prompt = `You are an expert SEO optimizer. Your task is to analyze the current article's titles and content context and select 2 to 3 most relevant internal links (interlinks) from the list of available items.

Current Article Info:
Title: "${article.title}"
Content snippet: "${truncatedContent.substring(0, 1000)}"

Available Posts & Resource Pages (Pick top 2-3 most relevant ones):
${articlesList}

Provide your recommendation as a JSON array containing ONLY the selected IDs. Do not include markdown code block, explanation, or any other keys. 
Example Output:
["draft_id_123", "draft_id_456"]`;

  try {
    const response = await callGeminiApi({
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.STRING,
            description: "An ID of the selected article"
          }
        }
      }
    }, optimization);

    const text = response.text;
    if (!text) return [];

    const ids = safeParseJson<string[]>(text, "Automated interlinking");
    if (Array.isArray(ids)) {
      return ids.filter(id => typeof id === "string" && allArticles.some(a => a.id === id));
    }
    return [];
  } catch (error) {
    console.warn("AI automated interlinking suggestion failed, falling back to local term heuristic:", error);
    
    // Heuristic fallback: Score items by common significant words in title
    const currentWords = article.title.toLowerCase()
      .replace(/[^a-z0-9\s]/g, "")
      .split(/\s+/)
      .filter(w => w.length > 3);

    const scored = allArticles.map(art => {
      const artWords = art.title.toLowerCase()
        .replace(/[^a-z0-9\s]/g, "")
        .split(/\s+/)
        .filter(w => w.length > 3);
      
      const intersection = artWords.filter(w => currentWords.includes(w));
      let score = intersection.length;
      
      // Bonus content/type relevance
      if (art.title.toLowerCase().includes(article.title.toLowerCase()) || article.title.toLowerCase().includes(art.title.toLowerCase())) {
        score += 5;
      }
      
      return { id: art.id, score };
    });

    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .filter(x => x.score > 0)
      .map(x => x.id);
  }
}

export async function checkContentRefresh(article: { title: string; content: string }, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const prompt = `Analyze if this article needs a refresh based on recent trends:
  Title: ${article.title}
  Content: ${article.content.substring(0, optimization.contextLimit)}
  
  Suggest updates if necessary.`;

  const response = await callGeminiApi({
    contents: prompt,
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
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No refresh analysis generated");
  return safeParseJson(text, "Content refresh analysis");
}

export async function tweakSEOTitle(title: string, content: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const prompt = `Suggest 5 concise, high-CTR SEO titles for: ${title}. Content: ${content.substring(0, optimization.contextLimit)}`;

  const response = await callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No SEO titles generated");
  return safeParseJson(text, "SEO title suggestions");
}

export async function generateContentRepurposing(article: { title: string; content: string }, platform: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const prompt = `Repurpose this article for ${platform}:
  Title: ${article.title}
  Content: ${article.content.substring(0, optimization.contextLimit)}
  
  Create a concise series of posts/threads suitable for ${platform}.`;

  const response = await callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            content: { type: Type.STRING, description: "The post content" },
          },
          required: ["content"],
        },
      },
    },
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No repurposed content generated");
  return safeParseJson(text, "Content repurposing");
}

export async function generateImage(prompt: string, optimization?: ApiOptimizationSettings) {
  const response = await withRetry(() => callGeminiApi({
    model: "gemini-3.1-flash-lite-image",
    contents: { parts: [{ text: prompt }] },
    config: {
      imageConfig: {
        aspectRatio: "16:9",
      },
    },
  }, optimization));

  for (const part of response.candidates?.[0]?.content?.parts || []) {
    if (part.inlineData?.data) {
      const mime = part.inlineData.mimeType || "image/png";
      return `data:${mime};base64,${part.inlineData.data}`;
    }
  }
  throw new Error("No image generated");
}

export async function getTrendingTopics(filters?: { period: string; location: string; keywords: string; sortBy?: "recent" | "hits" | "traffic" }, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const prompt = `Trending Kenyan education topics. ${filters?.location || ""} ${filters?.period || ""} ${filters?.keywords || ""}`;

  try {
    const response = await callGeminiApi({
      contents: prompt,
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
    }, optimization);

    const text = response.text;
    if (!text) throw new Error("No trending topics found");
    return safeParseJson(text, "Trending topics");
  } catch (error) {
    console.warn("Gemini Trending Topics Error:", error);
    // Fallback to default topics if API fails
    return [
      {
        title: "TSC Teacher Recruitment 2026",
        platform: "News",
        relevance: "High",
        description: "Latest updates on Teachers Service Commission recruitment drive for junior secondary schools."
      },
      {
        title: "CBC Grade 9 Assessment",
        platform: "Google Trends",
        relevance: "High",
        description: "Parents and teachers searching for KNEC guidelines on the upcoming Grade 9 national assessments."
      },
      {
        title: "University Funding Model Changes",
        platform: "X (Twitter)",
        relevance: "Medium",
        description: "Ongoing debate regarding the new Higher Education Funding (HEF) model and student classifications."
      },
      {
        title: "Kenyatta University Strike Updates",
        platform: "News",
        relevance: "Medium",
        description: "Reports on student and staff union activities regarding CBA implementations."
      },
      {
        title: "Digital Literacy Program Phase 2",
        platform: "Government Portal",
        relevance: "Low",
        description: "Rollout of new devices and internet connectivity to rural primary schools."
      }
    ];
  }
}

export async function getCompetitorAlerts(competitors: { name: string; url: string }[], optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  if (competitors.length === 0) return [];
  
  const competitorList = competitors.map(c => `${c.name} (${c.url})`).join(", ");
  
  const prompt = `Search latest from: ${competitorList}. 3 topics. Strategy.`;

  try {
    const response = await callGeminiApi({
      contents: prompt,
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
              gapAnalysis: { type: Type.STRING, description: "What is missing or weak in their article." },
              counterContentStrategy: { type: Type.STRING, description: "How to make our article better." },
              suggestedTitle: { type: Type.STRING },
              impactScore: { type: Type.NUMBER, description: "1-10 score of how important this is to counter." }
            },
            required: ["competitorName", "topic", "gapAnalysis", "counterContentStrategy", "suggestedTitle", "impactScore"]
          }
        }
      }
    }, optimization);

    const text = response.text;
    if (!text) return [];
    return safeParseJson(text, "Competitor alerts");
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
  const opts = resolveArticleOptions(options);
  const postType = mapPurposeToEditorialPostType(opts.purpose, opts.targetWordCount);
  const urlList = Array.isArray(urls) ? urls.join(", ") : urls;
  const researchDossier = opts.evergreenResearch
    ? await conductEvergreenResearch(`Expand and fact-check topics covered in: ${urlList}`, getPurposeLabel(opts.purpose), opts.targetWordCount, optimization)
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

  const response = await callGeminiApi({
    contents: userPrompt,
    config: {
      systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
      tools: optimization.enableSearchGrounding || opts.evergreenResearch ? [{ urlContext: {} }, { googleSearch: {} }] : [{ urlContext: {} }],
      responseMimeType: "application/json",
      responseSchema: EDITORIAL_RESPONSE_SCHEMA,
    },
  }, optimization);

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
  const opts = resolveArticleOptions(options);
  const postType = mapPurposeToEditorialPostType(opts.purpose, opts.targetWordCount);
  const researchDossier = opts.evergreenResearch
    ? await conductEvergreenResearch(textSnippet.slice(0, 400), getPurposeLabel(opts.purpose), opts.targetWordCount, optimization)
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

  const response = await callGeminiApi({
    contents: userPrompt,
    config: {
      systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
      ...(!opts.strictRawFacts && !opts.evergreenResearch && optimization.enableSearchGrounding ? { tools: [{ googleSearch: {} }] } : {}),
      responseMimeType: "application/json",
      responseSchema: EDITORIAL_RESPONSE_SCHEMA,
    },
  }, optimization);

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

  const response = await callGeminiApi({
    contents: {
      parts: [
        ...images.map(img => ({
          inlineData: {
            data: img.base64,
            mimeType: img.mimeType,
          },
        })),
        {
          text: userPrompt,
        },
      ],
    },
    config: {
      systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
      ...(optimization.enableSearchGrounding || opts.evergreenResearch ? { tools: [{ googleSearch: {} }] } : {}),
      responseMimeType: "application/json",
      responseSchema: EDITORIAL_RESPONSE_SCHEMA,
    },
  }, optimization);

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

  const response = await callGeminiApi({
    contents: {
      parts: [
        ...documents.map(doc => ({
          inlineData: {
            data: doc.base64,
            mimeType: doc.mimeType,
          },
        })),
        {
          text: userPrompt,
        },
      ],
    },
    config: {
      systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
      ...(optimization.enableSearchGrounding || opts.evergreenResearch ? { tools: [{ googleSearch: {} }] } : {}),
      responseMimeType: "application/json",
      responseSchema: EDITORIAL_RESPONSE_SCHEMA,
    },
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("Empty response from Gemini");
  const parsed = safeParseJson(text, "Failed to parse article data");
  return normalizeEditorialArticleResult(parsed, opts, opts.targetKeyword);
}

export async function expandAndOptimizeArticle(
  article: { title: string; content: string; seoKeywords?: string[]; siteName?: string | null },
  options?: Partial<ArticleGenerationOptions>,
  personaInstructions?: string,
  optimization: ApiOptimizationSettings = DEFAULT_OPT
) {
  const opts = resolveArticleOptions({
    purpose: "evergreen_pillar",
    lengthPreset: "detailed",
    targetWordCount: 1800,
    evergreenResearch: true,
    siteName: article.siteName || options?.siteName || "Teacher.co.ke",
    ...(options || {}),
  });

  const researchDossier = opts.evergreenResearch
    ? await conductEvergreenResearch(article.title, getPurposeLabel(opts.purpose), opts.targetWordCount, optimization)
    : "";

  const plainDraft = (article.content || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 6000);
  const combinedRawFacts = [
    `EXISTING DRAFT FACTS & PROSE:\nTitle: ${article.title}\n${plainDraft}`,
    researchDossier ? `ADDITIONAL VERIFIED RESEARCH:\n${researchDossier}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const publisher = resolvePublisherById(opts.publisherId);
  const userPrompt = buildEditorialUserPrompt({
    siteName: opts.siteName || "Teacher.co.ke",
    postType: mapPurposeToEditorialPostType(opts.purpose, opts.targetWordCount),
    targetKeyword: opts.targetKeyword || article.seoKeywords?.[0] || article.title,
    currentDate: formatCurrentDateKenyan(),
    rawFacts: combinedRawFacts,
    targetWordCount: opts.targetWordCount,
    personaInstructions,
    extraNotes: "Expand and deepen all verified sections for better Google and AI Overview ranking while strictly obeying anti-hallucination and anti-AI writing rules.",
    publisherName: publisher.display_name,
    publisherExpertise: publisher.expertise_summary,
  });

  const response = await callGeminiApi({
    contents: userPrompt,
    config: {
      systemInstruction: EDITORIAL_SYSTEM_INSTRUCTION,
      responseMimeType: "application/json",
      responseSchema: EDITORIAL_RESPONSE_SCHEMA,
    },
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No expanded article generated");
  const parsed = safeParseJson(text, "Failed to parse expanded article");
  return normalizeEditorialArticleResult(parsed, opts, article.title);
}

export async function analyzeCompetitorGap(siteUrl: string, competitors: string[], optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }): Promise<string[]> {
  const cleanCompetitors = competitors.map(c => c.trim()).filter(Boolean);
  if (cleanCompetitors.length === 0) {
    throw new Error("Please enter at least one competitor URL.");
  }

  const targetSite = siteUrl?.trim() || "Kenyan education & teacher news website";
  const prompt = `Perform an SEO content gap analysis comparing "${targetSite}" against these competitors: ${cleanCompetitors.join(", ")}.
Return a JSON array of 6 to 8 concise, high-impact missing article topics or keyword opportunities that competitors likely cover that "${targetSite}" should publish.`;

  const response = await callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
  }, optimization);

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

export async function getPerformanceInsights(
  siteId: string,
  optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 },
  siteContext?: { name?: string; url?: string; postCount?: number }
) {
  const siteLabel = siteContext?.url || siteContext?.name || siteId || "Kenyan education & teacher news website";
  const countNote = typeof siteContext?.postCount === "number" ? ` (${siteContext.postCount} published articles tracked)` : "";
  const prompt = `Provide 4 concise SEO & traffic performance insights and 4 actionable views/clicks recommendations for "${siteLabel}"${countNote}.`;

  const response = await callGeminiApi({
    contents: prompt,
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
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No insights returned by AI. Please try again.");
  const parsed = safeParseJson<any>(text, "Performance insights");
  return {
    insights: Array.isArray(parsed?.insights) ? parsed.insights.filter((x: unknown) => typeof x === "string" && x.trim().length > 0) : [],
    recommendations: Array.isArray(parsed?.recommendations) ? parsed.recommendations.filter((x: unknown) => typeof x === "string" && x.trim().length > 0) : [],
  };
}

export async function generateResourceContent(resourceData: any, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const prompt = `Generate a high-quality, SEO-optimized resource page for Kenyan education.
  
  Details:
  - Grade: ${resourceData.grade}
  - Term: ${resourceData.term}
  - Exam Type: ${resourceData.examType || 'N/A'}
  - Year: ${resourceData.year}
  - Category: ${resourceData.category}
  - Files included: ${resourceData.files.map((f: any) => `${f.name} (${f.format}) - Subject: ${f.subject} - URL: ${f.url || '#'}`).join(", ")}
  
  Requirements:
  1. Title: Catchy, SEO-optimized title (e.g., "Download Free 2026 Grade 10 Assessment Exams End Term 1 – All Subjects").
  2. Intro: 300-word SEO-optimized introduction explaining the importance of these resources and how they align with the CBC or 8-4-4 curriculum.
  3. Content: HTML content that includes:
     - The intro text.
     - A "Join Our Telegram Group" call-to-action banner (HTML/CSS).
     - A structured list or grid of all the resources listed above. For each resource, provide a download button/link using the exact URL provided in the details. Do not use placeholders if a URL is provided.
     - An "Interlinks" section with 3 suggested internal links to related resources (e.g., other terms for the same grade).
  4. Excerpt: A 160-character meta description.
  5. SEO Keywords: 10 relevant keywords.
  6. Tags & Categories: Relevant WordPress tags and categories.
  
  JSON format.`;

  const response = await callGeminiApi({
    contents: prompt,
    config: {
      ...(optimization.enableSearchGrounding ? { tools: [{ googleSearch: {} }] } : {}),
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
            description: "Content quality scores from 0 to 100 where higher is better.",
            properties: {
              seo: { type: Type.NUMBER, description: "SEO score from 0 to 100." },
              plagiarism: {
                type: Type.NUMBER,
                description: "Uniqueness/originality % from 0 to 100 (95-100 = highly unique). Never return 0 for original text.",
              },
              aiSearch: { type: Type.NUMBER, description: "AI Search readiness score from 0 to 100." },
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
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No content generated for resource");
  const parsed = safeParseJson(text, "Failed to parse resource data");
  return {
    ...parsed,
    scores: normalizeContentScores(parsed?.scores),
  };
}

export async function generateKeywordSuggestions(topic: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const prompt = `Suggest 10 high-volume, low-competition keywords for: ${topic}. Include search volume and difficulty (1-100).`;

  const response = await callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            keyword: { type: Type.STRING },
            volume: { type: Type.STRING },
            difficulty: { type: Type.NUMBER }
          },
          required: ["keyword", "volume", "difficulty"]
        }
      }
    }
  }, optimization);

  return safeParseJson(response.text, "Keyword suggestions");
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
      ...(params.seoKeywords || []).map(k => k.trim()).filter(Boolean),
      ...cleanContext
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter(w => w.length > 3),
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
  },
  optimization?: ApiOptimizationSettings
): Promise<AutoImageMetadata> {
  const fallback = buildFallbackImageMetadata(params);

  try {
    const cleanBase64 = params.base64?.includes(",") ? params.base64.split(",")[1] : params.base64;
    const canSendVision = Boolean(cleanBase64 && cleanBase64.length < 3_500_000);
    const contextPrompt = `Generate SEO and accessibility metadata for an uploaded editorial image.
Article Context Title: "${params.articleTitle || params.articleTopic || "Kenyan Education Update"}"
Target Keywords: ${(params.seoKeywords || []).slice(0, 8).join(", ") || "Education, Kenya, Teachers"}
Original File Name: "${params.fileName || "uploaded-image"}"

Return JSON with:
- alt: Descriptive accessibility alt text under 125 characters incorporating relevant subject context.
- caption: Concise reader-facing image caption (1 sentence).
- description: Detailed WordPress media library SEO description (1-2 sentences).
- tags: 4 to 6 concise SEO image tags/keywords.
- seoFileName: lowercase hyphenated SEO slug without extension (3-6 words, e.g. "tsc-teacher-promotions-kenya").`;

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
      optimization
    );

    const parsed = safeParseJson<Partial<AutoImageMetadata>>(response.text, "Auto image metadata");
    return {
      alt: (parsed.alt || fallback.alt).trim().slice(0, 140),
      caption: (parsed.caption || fallback.caption).trim(),
      description: (parsed.description || fallback.description).trim(),
      tags: Array.isArray(parsed.tags) && parsed.tags.length > 0 ? parsed.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 8) : fallback.tags,
      seoFileName: (parsed.seoFileName || fallback.seoFileName)
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60) || fallback.seoFileName,
    };
  } catch (err) {
    console.warn("AI auto image metadata failed, using deterministic SEO fallback:", err);
    return fallback;
  }
}

export async function generateImageMetadataAI(imageDescription: string, topic: string, optimization?: ApiOptimizationSettings) {
  const prompt = `Generate SEO-rich metadata for an image described as: "${imageDescription}". Context: ${topic}.`;

  const response = await callGeminiApi({
    contents: prompt,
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
        required: ["alt", "caption", "description", "tags"]
      }
    }
  }, optimization);

  return safeParseJson(response.text, "Image metadata");
}

export async function analyzeContentIntent(title: string, content: string, optimization?: ApiOptimizationSettings) {
  const prompt = `Analyze search intent (Informational, Transactional, Navigational) and suggest improvements for: 
  Title: ${title}
  Content: ${content.substring(0, 1000)}`;

  const response = await withRetry(() => callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          intent: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
          suggestions: { type: Type.ARRAY, items: { type: Type.STRING } }
        },
        required: ["intent", "confidence", "suggestions"]
      }
    }
  }, optimization));

  return safeParseJson(response.text, "Content intent analysis");
}

export async function suggestContentRefresh(article: { title: string; content: string; createdAt: number }, optimization?: ApiOptimizationSettings) {
  const prompt = `Suggest updates for this article published on ${new Date(article.createdAt).toLocaleDateString()}:
  Title: ${article.title}
  Content: ${article.content.substring(0, 1000)}`;

  const response = await withRetry(() => callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            section: { type: Type.STRING },
            suggestion: { type: Type.STRING },
            priority: { type: Type.STRING, enum: ["low", "medium", "high"] }
          },
          required: ["section", "suggestion", "priority"]
        }
      }
    }
  }, optimization));

  return safeParseJson(response.text, "Content refresh suggestions");
}

export async function suggestAffiliateLinks(content: string, optimization?: ApiOptimizationSettings) {
  const prompt = `Identify keywords for affiliate links in this content: ${content.substring(0, 2000)}`;

  const response = await withRetry(() => callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            keyword: { type: Type.STRING },
            suggestedProduct: { type: Type.STRING },
            reason: { type: Type.STRING }
          },
          required: ["keyword", "suggestedProduct", "reason"]
        }
      }
    }
  }, optimization));

  return safeParseJson(response.text, "Affiliate link suggestions");
}

export async function suggestProductRecommendations(content: string, optimization?: ApiOptimizationSettings) {
  const prompt = `Suggest 3 products to feature in this article: ${content.substring(0, 2000)}`;

  const response = await withRetry(() => callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            productName: { type: Type.STRING },
            description: { type: Type.STRING },
            whyFeature: { type: Type.STRING }
          },
          required: ["productName", "description", "whyFeature"]
        }
      }
    }
  }, optimization));

  return safeParseJson(response.text, "Product recommendations");
}

export async function generateLeadMagnet(title: string, content: string, optimization?: ApiOptimizationSettings) {
  const prompt = `Create a Lead Magnet (Checklist, Template, or Summary) for: ${title}. Content: ${content.substring(0, 1000)}`;

  const response = await callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          type: { type: Type.STRING },
          title: { type: Type.STRING },
          content: { type: Type.STRING, description: "Markdown or HTML content for the lead magnet" }
        },
        required: ["type", "title", "content"]
      }
    }
  }, optimization);

  return safeParseJson(response.text, "Lead magnet");
}

export async function generateSEOAnalysis(article: { title: string; content: string }, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const prompt = `Analyze the SEO for this article concisely:
  Title: ${article.title}
  Content: ${article.content.substring(0, optimization.contextLimit)}
  
  Provide an overall SEO score (0-100), readabilityScore (0-100), an optimized metaDescription (<= 155 characters), top suggestions, and target keywords.`;

  const response = await callGeminiApi({
    contents: prompt,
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
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No SEO analysis generated");
  const parsed = safeParseJson<any>(text, "SEO analysis");
  return {
    score: typeof parsed?.score === "number" ? parsed.score : 80,
    readabilityScore: typeof parsed?.readabilityScore === "number" ? parsed.readabilityScore : (typeof parsed?.score === "number" ? parsed.score : 80),
    metaDescription: typeof parsed?.metaDescription === "string" ? parsed.metaDescription : "",
    suggestions: Array.isArray(parsed?.suggestions) ? parsed.suggestions : [],
    keywords: Array.isArray(parsed?.keywords) ? parsed.keywords : [],
  };
}

export async function findSponsoredOpportunities(topic: string, optimization?: ApiOptimizationSettings) {
  const prompt = `Find potential sponsored content opportunities or brands for: ${topic}`;

  const response = await withRetry(() => callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            brandName: { type: Type.STRING },
            relevance: { type: Type.STRING },
            contactStrategy: { type: Type.STRING }
          },
          required: ["brandName", "relevance", "contactStrategy"]
        }
      }
    }
  }, optimization));

  return safeParseJson(response.text, "Sponsored opportunities");
}
