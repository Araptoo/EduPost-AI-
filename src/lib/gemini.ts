import { Type, GoogleGenAI } from "@google/genai";
import { collection, addDoc, query, where, getDocs, Timestamp } from "firebase/firestore";
import { db, auth, handleFirestoreError, OperationType } from "./firebase";
import { ApiUsage, ApiOptimizationSettings } from "../types";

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

// Optimization 2: Daily Budget Enforcement
async function checkBudget(limit: number) {
  if (limit <= 0) return true;
  
  const user = auth.currentUser;
  if (!user) return false;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  
  try {
    const q = query(
      collection(db, "api_usage"),
      where("userId", "==", user.uid),
      where("timestamp", ">=", today.getTime())
    );
    const snap = await getDocs(q);
    const totalToday = snap.docs.reduce((sum, doc) => sum + (doc.data().totalTokens || 0), 0);
    
    return totalToday < limit;
  } catch (error) {
    console.error("Budget check failed", error);
    return true; // Fail open
  }
}

async function logApiUsage(model: string, usageData: any) {
  const user = auth.currentUser;
  if (!user) return;

  try {
    const usage: Omit<ApiUsage, "id"> = {
      userId: user.uid,
      userEmail: user.email || "unknown",
      model,
      promptTokens: usageData?.promptTokens || 0,
      candidatesTokens: usageData?.candidatesTokens || 0,
      totalTokens: usageData?.totalTokens || 0,
      timestamp: Date.now(),
    };
    await addDoc(collection(db, "api_usage"), usage);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, "api_usage");
  }
}

async function callGeminiApi(params: any): Promise<{ text: string; usage: any; candidates?: any[] }> {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || process.env.API_KEY });
  
  const response = await ai.models.generateContent(params);
  
  const usage = {
    promptTokens: response.usageMetadata?.promptTokenCount || 0,
    candidatesTokens: response.usageMetadata?.candidatesTokenCount || 0,
    totalTokens: response.usageMetadata?.totalTokenCount || 0,
  };

  return {
    text: response.text || "",
    usage,
    candidates: response.candidates,
  };
}

async function withRetry<T>(fn: () => Promise<T>, retries = 5, delay = 2000): Promise<T> {
  try {
    return await fn();
  } catch (error: any) {
    if (retries === 0) throw error;
    
    // Check for rate limit errors (429) or server errors (5xx)
    const isRateLimit = error?.status === 429 || 
                       error?.message?.includes("429") || 
                       error?.message?.includes("RESOURCE_EXHAUSTED") ||
                       error?.message?.includes("quota");
                       
    const isServerError = error?.status >= 500 || 
                         error?.message?.includes("500") || 
                         error?.message?.includes("xhr error") ||
                         error?.message?.includes("Internal Server Error");
    
    if (isRateLimit || isServerError) {
      // For rate limits, use a longer initial delay and more aggressive backoff
      const backoffDelay = isRateLimit ? delay * 2 : delay;
      console.warn(`Gemini API Error (${isRateLimit ? 'Rate Limit' : 'Server Error'}). Retrying in ${backoffDelay}ms... (${retries} retries left)`);
      await new Promise(resolve => setTimeout(resolve, backoffDelay));
      return withRetry(fn, retries - 1, backoffDelay * 1.5);
    }
    throw error;
  }
}

export async function generateEducationArticle(topic?: string, personaInstructions?: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  // Optimization 1: Caching
  const cacheKey = getCacheKey("generateEducationArticle", { topic, personaInstructions, level: optimization.level });
  if (optimization.enableCaching) {
    const cached = getCachedResponse(cacheKey);
    if (cached) return cached;
  }

  // Optimization 2: Budget
  if (!(await checkBudget(optimization.dailyTokenBudget))) {
    throw new Error("Daily AI budget exceeded. Please increase your limit in Settings.");
  }

  // Optimization 3: Dynamic Routing
  const model = optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview";
  
  // Optimization 4: Prompt Compression
  const baseInstructions = personaInstructions || `Natural, authoritative Kenyan journalist style. No cliches.`;

  const prompt = topic
    ? `Write SEO article for Kenyan education: ${topic}. 
       RULES: ${baseInstructions}. Short paras. H2/H3. Links: teacher.co.ke, education.co.ke. 3 image prompts. JSON format.`
    : `Trending Kenyan education news (TSC, CBC). High-impact article.
       RULES: ${baseInstructions}. Short paras. H2/H3. Links: teacher.co.ke, education.co.ke. 3 image prompts. JSON format.`;

  const response = await withRetry(() => callGeminiApi({
    model,
    contents: prompt,
    config: {
      ...(optimization.enableSearchGrounding ? { tools: [{ googleSearch: {} }] } : {}),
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
          imageSuggestions: {
            type: Type.ARRAY,
            minItems: 3,
            maxItems: 3,
            items: {
              type: Type.OBJECT,
              properties: {
                type: { type: Type.STRING, enum: ["ai", "search", "screenshot"] },
                description: { type: Type.STRING },
                prompt: { type: Type.STRING },
              },
              required: ["type", "description"],
            },
          },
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
        required: ["title", "content", "excerpt", "seoKeywords", "tags", "categories", "imageSuggestions", "scores", "socialMediaSnippets"],
      },
    },
  }));

  await logApiUsage(model, response.usage);

  const text = response.text;
  if (!text) throw new Error("No content generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  
  let result;
  try {
    result = JSON.parse(cleanText);
  } catch (e) {
    console.error("Failed to parse JSON from Gemini:", cleanText);
    throw new Error("Failed to parse article data");
  }
  
  if (optimization.enableCaching) {
    setCachedResponse(cacheKey, result);
  }
  
  return result;
}

export async function generateArticleVariation(originalArticle: { title: string; content: string }, brandVoice?: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview";

  // Optimization 6: Context Truncation
  const truncatedContent = originalArticle.content.substring(0, optimization.contextLimit);

  const prompt = `Rewrite article V2. Voice: ${brandVoice || "neutral"}. Original: ${originalArticle.title} - ${truncatedContent}`;

  const response = await withRetry(() => callGeminiApi({
    model,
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
  }));

  await logApiUsage(model, response.usage);

  const text = response.text;
  if (!text) throw new Error("No variation generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  
  try {
    return JSON.parse(cleanText);
  } catch (e) {
    console.error("Failed to parse JSON from Gemini:", cleanText);
    throw new Error("Failed to parse article variation data");
  }
}

export async function generateInternalLinkSuggestions(article: { title: string; content: string }, allArticles: { title: string; url: string }[], optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  // Optimization 7: Auto-Flash for Utilities
  const model = optimization.autoFlashForUtilities ? "gemini-3-flash-preview" : (optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview");

  const truncatedContent = article.content.substring(0, optimization.contextLimit);

  const prompt = `Suggest internal links for:
  Title: ${article.title}
  Content: ${truncatedContent}
  
  Available:
  ${allArticles.slice(0, 50).map(a => `- ${a.title}: ${a.url}`).join("\n")}
  
  Suggest 3 relevant links. Provide: exact text to link, URL, and reason.`;

  const response = await withRetry(() => callGeminiApi({
    model,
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
  }));

  await logApiUsage(model, response.usage);

  const text = response.text;
  if (!text) throw new Error("No internal links generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function generateSEOAnalysis(article: { title: string; content: string }, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.autoFlashForUtilities ? "gemini-3-flash-preview" : (optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview");

  const truncatedContent = article.content.substring(0, optimization.contextLimit);

  const prompt = `SEO Analysis for:
  Title: ${article.title}
  Content: ${truncatedContent}`;

  const response = await withRetry(() => callGeminiApi({
    model,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      maxOutputTokens: optimization.maxUtilityTokens,
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
          metaDescription: { type: Type.STRING },
          readabilityScore: { type: Type.NUMBER },
          suggestions: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ["keywords", "metaDescription", "readabilityScore", "suggestions"],
      },
    },
  }));

  await logApiUsage(model, response.usage);

  const text = response.text;
  if (!text) throw new Error("No SEO analysis generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function tweakSEOTitle(title: string, content: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.autoFlashForUtilities ? "gemini-3-flash-preview" : (optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview");

  const prompt = `SEO titles for: ${title}. Content: ${content.substring(0, optimization.contextLimit)}`;

  const response = await withRetry(() => callGeminiApi({
    model,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      maxOutputTokens: optimization.maxUtilityTokens,
      responseSchema: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
  }));

  await logApiUsage(model, response.usage);

  const text = response.text;
  if (!text) throw new Error("No SEO titles generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function generateSocialMediaSnippets(article: { title: string; content: string }, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.autoFlashForUtilities ? "gemini-3-flash-preview" : (optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview");

  const prompt = `Social snippets for: ${article.title}. Content: ${article.content.substring(0, optimization.contextLimit)}`;

  const response = await withRetry(() => callGeminiApi({
    model,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      maxOutputTokens: optimization.maxUtilityTokens,
      responseSchema: {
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
  }));

  await logApiUsage(model, response.usage);

  const text = response.text;
  if (!text) throw new Error("No snippets generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function generateImage(prompt: string) {
  const response = await withRetry(() => callGeminiApi({
    model: "gemini-2.5-flash-image",
    contents: [{ text: prompt }],
  }));

  for (const part of response.candidates?.[0]?.content?.parts || []) {
    if (part.inlineData) {
      return `data:image/png;base64,${part.inlineData.data}`;
    }
  }
  throw new Error("No image generated");
}

export async function getTrendingTopics(filters?: { period: string; location: string; keywords: string; sortBy?: "recent" | "hits" | "traffic" }, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = "gemini-3-flash-preview"; // Always Flash for research

  const prompt = `Trending Kenyan education topics. ${filters?.location || ""} ${filters?.period || ""} ${filters?.keywords || ""}`;

  try {
    const response = await withRetry(() => callGeminiApi({
      model,
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        maxOutputTokens: optimization.maxUtilityTokens,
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
    }));

    await logApiUsage(model, response.usage);

    const text = response.text;
    if (!text) throw new Error("No trending topics found");
    const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
    return JSON.parse(cleanText);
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

  const model = "gemini-3-flash-preview"; // Always Flash for research
  
  const competitorList = competitors.map(c => `${c.name} (${c.url})`).join(", ");
  
  const prompt = `Search latest from: ${competitorList}. 3 topics. Strategy.`;

  try {
    const response = await withRetry(() => callGeminiApi({
      model,
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        maxOutputTokens: optimization.maxUtilityTokens,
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
    }));

    await logApiUsage(model, response.usage);
    const text = response.text;
    if (!text) return [];
    const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
    return JSON.parse(cleanText);
  } catch (error) {
    console.warn("Gemini Competitor Alerts Error:", error);
    return [];
  }
}

export async function generateArticleFromUrl(url: string, personaInstructions?: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview";

  const baseInstructions = personaInstructions || `Professional Kenyan journalist style. No AI traces.`;

  const prompt = `Rewrite URL: ${url}. 
  RULES: ${baseInstructions}. Short paras. H2/H3. Links: teacher.co.ke. 3 image prompts. JSON format.`;

  const response = await withRetry(() => callGeminiApi({
    model,
    contents: prompt,
    config: {
      tools: optimization.enableSearchGrounding ? [{ urlContext: {} }, { googleSearch: {} }] : [{ urlContext: {} }],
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
          imageSuggestions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                type: { type: Type.STRING, enum: ["ai", "search", "screenshot"] },
                description: { type: Type.STRING },
                prompt: { type: Type.STRING },
              },
              required: ["type", "description"],
            },
          },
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
        required: ["title", "content", "excerpt", "seoKeywords", "tags", "categories", "imageSuggestions", "scores", "socialMediaSnippets"],
      },
    },
  }));

  await logApiUsage(model, response.usage);

  const text = response.text;
  if (!text) throw new Error("No content generated from URL");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  
  try {
    return JSON.parse(cleanText);
  } catch (e) {
    console.error("Failed to parse JSON from Gemini:", cleanText);
    throw new Error("Failed to parse article data");
  }
}

export async function generateArticleFromText(textSnippet: string, personaInstructions?: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview";

  const baseInstructions = personaInstructions || `Professional Kenyan journalist style. No AI traces.`;

  const prompt = `Write an article based on the following text/snippet:
  
  "${textSnippet}"
  
  RULES: ${baseInstructions}. Short paras. H2/H3. Links: teacher.co.ke. 3 image prompts. JSON format.`;

  const response = await withRetry(() => callGeminiApi({
    model,
    contents: prompt,
    config: {
      ...(optimization.enableSearchGrounding ? { tools: [{ googleSearch: {} }] } : {}),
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
          imageSuggestions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                type: { type: Type.STRING, enum: ["ai", "search", "screenshot"] },
                description: { type: Type.STRING },
                prompt: { type: Type.STRING },
              },
              required: ["type", "description"],
            },
          },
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
        required: ["title", "content", "excerpt", "seoKeywords", "tags", "categories", "imageSuggestions", "scores", "socialMediaSnippets"],
      },
    },
  }));

  const text = response.text;
  if (!text) throw new Error("Empty response from Gemini");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  
  try {
    return JSON.parse(cleanText);
  } catch (e) {
    console.error("Failed to parse JSON from Gemini:", cleanText);
    throw new Error("Failed to parse article data");
  }
}

export async function generateArticleFromImage(imageBase64: string, mimeType: string, personaInstructions?: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview";

  const baseInstructions = personaInstructions || `Professional Kenyan journalist style. No AI traces.`;

  const prompt = `Write an article based on this image/screenshot. 
  RULES: ${baseInstructions}. Short paras. H2/H3. Links: teacher.co.ke. 3 image prompts. JSON format.`;

  const response = await withRetry(() => callGeminiApi({
    model,
    contents: {
      parts: [
        {
          inlineData: {
            data: imageBase64,
            mimeType: mimeType,
          },
        },
        {
          text: prompt,
        },
      ],
    },
    config: {
      ...(optimization.enableSearchGrounding ? { tools: [{ googleSearch: {} }] } : {}),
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
          imageSuggestions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                type: { type: Type.STRING, enum: ["ai", "search", "screenshot"] },
                description: { type: Type.STRING },
                prompt: { type: Type.STRING },
              },
              required: ["type", "description"],
            },
          },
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
        required: ["title", "content", "excerpt", "seoKeywords", "tags", "categories", "imageSuggestions", "scores", "socialMediaSnippets"],
      },
    },
  }));

  const text = response.text;
  if (!text) throw new Error("Empty response from Gemini");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  
  try {
    return JSON.parse(cleanText);
  } catch (e) {
    console.error("Failed to parse JSON from Gemini:", cleanText);
    throw new Error("Failed to parse article data");
  }
}

export async function analyzeCompetitorGap(siteUrl: string, competitors: string[], optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.autoFlashForUtilities ? "gemini-3-flash-preview" : (optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview");

  const prompt = `Gap analysis: ${siteUrl} vs ${competitors.join(", ")}. Missing topics.`;

  try {
    const response = await withRetry(() => callGeminiApi({
      model,
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        maxOutputTokens: optimization.maxUtilityTokens,
        responseSchema: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
      },
    }));

    await logApiUsage(model, response.usage);

    const text = response.text;
    if (!text) throw new Error("No gaps found");
    const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
    return JSON.parse(cleanText);
  } catch (error) {
    console.error("Gemini Competitor Gap Analysis Error:", error);
    return [];
  }
}

export async function getPerformanceInsights(siteId: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.autoFlashForUtilities ? "gemini-3-flash-preview" : (optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview");

  const prompt = `Insights for site ${siteId}. Actionable views/clicks recommendations.`;

  const response = await withRetry(() => callGeminiApi({
    model,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      maxOutputTokens: optimization.maxUtilityTokens,
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          insights: { type: Type.ARRAY, items: { type: Type.STRING } },
          recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ["insights", "recommendations"],
      },
    },
  }));

  await logApiUsage(model, response.usage);
  const text = response.text;
  if (!text) throw new Error("No insights found");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function generateResourceContent(resourceData: any, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview";

  const prompt = `Generate a high-quality, SEO-optimized resource page for Kenyan education.
  
  Details:
  - Grade: ${resourceData.grade}
  - Term: ${resourceData.term}
  - Exam Type: ${resourceData.examType || 'N/A'}
  - Year: ${resourceData.year}
  - Category: ${resourceData.category}
  - Subjects included: ${resourceData.files.map((f: any) => f.subject).join(", ")}
  
  Requirements:
  1. Title: Catchy, SEO-optimized title (e.g., "Download Free 2026 Grade 10 Assessment Exams End Term 1 – All Subjects").
  2. Intro: 300-word SEO-optimized introduction explaining the importance of these resources and how they align with the CBC or 8-4-4 curriculum.
  3. Content: HTML content that includes:
     - The intro text.
     - A "Join Our Telegram Group" call-to-action banner (HTML/CSS).
     - A structured list or grid of the resources with download links (use placeholders for URLs).
     - An "Interlinks" section with 3 suggested internal links to related resources (e.g., other terms for the same grade).
  4. Excerpt: A 160-character meta description.
  5. SEO Keywords: 10 relevant keywords.
  6. Tags & Categories: Relevant WordPress tags and categories.
  
  JSON format.`;

  const response = await withRetry(() => callGeminiApi({
    model,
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
  }));

  await logApiUsage(model, response.usage);

  const text = response.text;
  if (!text) throw new Error("No content generated for resource");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  
  try {
    return JSON.parse(cleanText);
  } catch (e) {
    console.error("Failed to parse JSON from Gemini:", cleanText);
    throw new Error("Failed to parse resource data");
  }
}
