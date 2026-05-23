import { ApiOptimizationSettings, AiType as Type } from "../types";
import { unifiedAiCall, logApiUsage, withRetry, checkBudget } from "./ai";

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

export async function callGeminiApi(params: any, optimization?: ApiOptimizationSettings): Promise<{ text: string; usage: any; candidates?: any[] }> {
  // Map Gemini specific params to unified params if necessary
  // For backward compatibility, we ensure optimization is passed
  const opt = optimization || { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 };
  
  const result = await unifiedAiCall({
    contents: params.contents,
    config: params.generationConfig || params.config,
    optimization: opt
  });

  return {
    ...result,
    candidates: [] // Candidates not supported in unified yet
  };
}

export async function generateEducationArticle(topic?: string, personaInstructions?: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  // Optimization 1: Caching
  const cacheKey = getCacheKey("generateEducationArticle", { topic, personaInstructions, level: optimization.level });
  if (optimization.enableCaching) {
    const cached = getCachedResponse(cacheKey);
    if (cached) return cached;
  }
  
  // Optimization 4: Prompt Compression
  const baseInstructions = personaInstructions || `Natural, authoritative Kenyan journalist style. No cliches.`;

  const prompt = topic
    ? `Write SEO article for Kenyan education: ${topic}. 
       RULES: ${baseInstructions}. Short paras. H2/H3. Links: teacher.co.ke, education.co.ke. 3 image prompts. JSON format.`
    : `Trending Kenyan education news (TSC, CBC). High-impact article.
       RULES: ${baseInstructions}. Short paras. H2/H3. Links: teacher.co.ke, education.co.ke. 3 image prompts. JSON format.`;

  const response = await callGeminiApi({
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
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No content generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  
  let result;
  try {
    result = JSON.parse(cleanText);
  } catch (e) {
    console.error("Failed to parse JSON from AI:", cleanText);
    throw new Error("Failed to parse article data");
  }
  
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
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No variation generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  
  try {
    return JSON.parse(cleanText);
  } catch (e) {
    console.error("Failed to parse JSON from AI:", cleanText);
    throw new Error("Failed to parse article variation data");
  }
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
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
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

    const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "").trim();
    const ids = JSON.parse(cleanText);
    if (Array.isArray(ids)) {
      return ids.filter(id => typeof id === "string" && allArticles.some(a => a.id === id));
    }
    return [];
  } catch (error) {
    console.error("AI automated interlinking suggestion failed, falling back to local term heuristic:", error);
    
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
      maxOutputTokens: optimization.maxUtilityTokens,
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
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function tweakSEOTitle(title: string, content: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const prompt = `SEO titles for: ${title}. Content: ${content.substring(0, optimization.contextLimit)}`;

  const response = await callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      maxOutputTokens: optimization.maxUtilityTokens,
      responseSchema: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No SEO titles generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function generateContentRepurposing(article: { title: string; content: string }, platform: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const prompt = `Repurpose this article for ${platform}:
  Title: ${article.title}
  Content: ${article.content.substring(0, optimization.contextLimit)}
  
  Create a series of posts/threads suitable for ${platform}.`;

  const response = await callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      maxOutputTokens: optimization.maxArticleTokens,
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
  const prompt = `Trending Kenyan education topics. ${filters?.location || ""} ${filters?.period || ""} ${filters?.keywords || ""}`;

  try {
    const response = await callGeminiApi({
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
    }, optimization);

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
  
  const competitorList = competitors.map(c => `${c.name} (${c.url})`).join(", ");
  
  const prompt = `Search latest from: ${competitorList}. 3 topics. Strategy.`;

  try {
    const response = await callGeminiApi({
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
    }, optimization);

    const text = response.text;
    if (!text) return [];
    const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
    return JSON.parse(cleanText);
  } catch (error) {
    console.warn("Gemini Competitor Alerts Error:", error);
    return [];
  }
}

export async function generateArticleFromUrl(urls: string | string[], personaInstructions?: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const baseInstructions = personaInstructions || `Professional Kenyan journalist style. No AI traces.`;
  const urlList = Array.isArray(urls) ? urls.join(", ") : urls;

  const prompt = `Rewrite content from these URLs: ${urlList}. 
  RULES: ${baseInstructions}. Short paras. H2/H3. Links: teacher.co.ke. 3 image prompts. JSON format.`;

  const response = await callGeminiApi({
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
  }, optimization);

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
  const baseInstructions = personaInstructions || `Professional Kenyan journalist style. No AI traces.`;

  const prompt = `Write an article based on the following text/snippet:
  
  "${textSnippet}"
  
  RULES: ${baseInstructions}. Short paras. H2/H3. Links: teacher.co.ke. 3 image prompts. JSON format.`;

  const response = await callGeminiApi({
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
  }, optimization);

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

export async function generateArticleFromImage(images: { base64: string; mimeType: string }[], personaInstructions?: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const baseInstructions = personaInstructions || `Professional Kenyan journalist style. No AI traces.`;

  const prompt = `Write an article based on these images/screenshots. 
  RULES: ${baseInstructions}. Short paras. H2/H3. Links: teacher.co.ke. 3 image prompts. JSON format.`;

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
  }, optimization);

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

export async function generateArticleFromDocument(documents: { base64: string; mimeType: string }[], personaInstructions?: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const baseInstructions = personaInstructions || `Professional Kenyan journalist style. No AI traces.`;

  const prompt = `Write a high-quality article based on the attached documents. 
  RULES: ${baseInstructions}. Short paras. H2/H3. Links: teacher.co.ke. 3 image prompts. JSON format.`;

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
  }, optimization);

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
  const prompt = `Gap analysis: ${siteUrl} vs ${competitors.join(", ")}. Missing topics.`;

  try {
    const response = await callGeminiApi({
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        maxOutputTokens: optimization.maxUtilityTokens,
        responseSchema: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
      },
    }, optimization);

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
  const prompt = `Insights for site ${siteId}. Actionable views/clicks recommendations.`;

  const response = await callGeminiApi({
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
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No insights found");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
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
  }, optimization);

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

  const cleanText = response.text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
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
          description: { type: Type.STRING }
        },
        required: ["alt", "caption", "description"]
      }
    }
  }, optimization);

  const cleanText = response.text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function analyzeContentIntent(title: string, content: string) {
  const model = "gemini-3-flash-preview";
  const prompt = `Analyze search intent (Informational, Transactional, Navigational) and suggest improvements for: 
  Title: ${title}
  Content: ${content.substring(0, 1000)}`;

  const response = await withRetry(() => callGeminiApi({
    model,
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
  }));

  const cleanText = response.text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function suggestContentRefresh(article: { title: string; content: string; createdAt: number }) {
  const model = "gemini-3-flash-preview";
  const prompt = `Suggest updates for this article published on ${new Date(article.createdAt).toLocaleDateString()}:
  Title: ${article.title}
  Content: ${article.content.substring(0, 1000)}`;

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
            section: { type: Type.STRING },
            suggestion: { type: Type.STRING },
            priority: { type: Type.STRING, enum: ["low", "medium", "high"] }
          },
          required: ["section", "suggestion", "priority"]
        }
      }
    }
  }));

  const cleanText = response.text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function suggestAffiliateLinks(content: string) {
  const model = "gemini-3-flash-preview";
  const prompt = `Identify keywords for affiliate links in this content: ${content.substring(0, 2000)}`;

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
            keyword: { type: Type.STRING },
            suggestedProduct: { type: Type.STRING },
            reason: { type: Type.STRING }
          },
          required: ["keyword", "suggestedProduct", "reason"]
        }
      }
    }
  }));

  const cleanText = response.text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function suggestProductRecommendations(content: string) {
  const model = "gemini-3-flash-preview";
  const prompt = `Suggest 3 products to feature in this article: ${content.substring(0, 2000)}`;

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
            productName: { type: Type.STRING },
            description: { type: Type.STRING },
            whyFeature: { type: Type.STRING }
          },
          required: ["productName", "description", "whyFeature"]
        }
      }
    }
  }));

  const cleanText = response.text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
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

  const cleanText = response.text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function generateSEOAnalysis(article: { title: string; content: string }, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const prompt = `Analyze the SEO for this article:
  Title: ${article.title}
  Content: ${article.content.substring(0, optimization.contextLimit)}
  
  Provide SEO analysis.`;

  const response = await callGeminiApi({
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      maxOutputTokens: optimization.maxUtilityTokens,
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          score: { type: Type.NUMBER },
          suggestions: { type: Type.ARRAY, items: { type: Type.STRING } },
          keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ["score", "suggestions", "keywords"],
      },
    },
  }, optimization);

  const text = response.text;
  if (!text) throw new Error("No SEO analysis generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function findSponsoredOpportunities(topic: string) {
  const model = "gemini-3-flash-preview";
  const prompt = `Find potential sponsored content opportunities or brands for: ${topic}`;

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
            brandName: { type: Type.STRING },
            relevance: { type: Type.STRING },
            contactStrategy: { type: Type.STRING }
          },
          required: ["brandName", "relevance", "contactStrategy"]
        }
      }
    }
  }));

  const cleanText = response.text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}
