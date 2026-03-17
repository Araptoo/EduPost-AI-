import { GoogleGenAI, Type } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

async function withRetry<T>(fn: () => Promise<T>, retries = 3, delay = 1000): Promise<T> {
  try {
    return await fn();
  } catch (error: any) {
    if (retries === 0) throw error;
    const isRateLimit = error?.status === 429 || error?.message?.includes("429") || error?.message?.includes("RESOURCE_EXHAUSTED");
    const isServerError = error?.status >= 500 || error?.message?.includes("500") || error?.message?.includes("xhr error");
    
    if (isRateLimit || isServerError) {
      await new Promise(resolve => setTimeout(resolve, delay));
      return withRetry(fn, retries - 1, delay * 2);
    }
    throw error;
  }
}

export async function generateEducationArticle(topic?: string) {
  const prompt = topic
    ? `Research the latest news in Kenya regarding: ${topic}. 
       Write a comprehensive, SEO-optimized, and 100% unique article suitable for Kenyan education blogs. 
       
       CRITICAL INSTRUCTIONS:
       1. HUMAN-LIKE WRITING: Use a natural, engaging, and authoritative tone. Avoid common AI patterns like "In conclusion," "Furthermore," or overly repetitive sentence structures. Write like a professional Kenyan journalist.
       2. JOURNALISTIC FORMATTING: Use short paragraphs (2-3 sentences max). Use clear, descriptive H2 and H3 headings. Start with a strong lead paragraph.
       3. NO AI TRACES: Ensure the content passes AI detection with >95% human score. Use varied vocabulary and natural transitions.
       4. UNIQUENESS: Provide fresh perspectives and deep insights.
       5. EXTERNAL LINKS: Include natural, helpful external links to: teacher.co.ke, education.co.ke, teacher.ac.
       6. METADATA: Suggest 3-5 relevant categories and 5-10 tags.
       7. IMAGES: Provide EXACTLY 3 image suggestions (one AI, one Search, one Screenshot) with detailed descriptions and prompts.`
    : `Search for the latest trending news regarding education in Kenya (TSC, KNEC, CBC). Identify a high-impact topic.
       
       CRITICAL INSTRUCTIONS:
       1. HUMAN-LIKE WRITING: Use a natural, engaging, and authoritative tone. Avoid common AI patterns. Write like a professional Kenyan journalist.
       2. JOURNALISTIC FORMATTING: Use short paragraphs (2-3 sentences max). Use clear, descriptive H2 and H3 headings. Start with a strong lead paragraph.
       3. NO AI TRACES: Ensure the content passes AI detection with >95% human score.
       4. UNIQUENESS: Provide fresh perspectives.
       5. EXTERNAL LINKS: Include natural, helpful external links to: teacher.co.ke, education.co.ke, teacher.ac.
       6. METADATA: Suggest 3-5 relevant categories and 5-10 tags.
       7. IMAGES: Provide EXACTLY 3 image suggestions (one AI, one Search, one Screenshot) with detailed descriptions and prompts.`;

  const response = await withRetry(() => ai.models.generateContent({
    model: "gemini-3.1-pro-preview",
    contents: prompt,
    config: {
      tools: [{ googleSearch: {} }],
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          content: { type: Type.STRING, description: "HTML content with natural flow and external links." },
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
        },
        required: ["title", "content", "excerpt", "seoKeywords", "tags", "categories", "imageSuggestions", "scores"],
      },
    },
  }));

  const text = response.text;
  if (!text) throw new Error("No content generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function generateArticleVariation(originalArticle: { title: string; content: string }, brandVoice?: string) {
  const prompt = `Rewrite the following article to be a completely new version (Version 2). 
  Maintain the core facts but change the entire structure, tone, and vocabulary.
  
  Brand Voice: ${brandVoice || "neutral"}
  
  CRITICAL: 
  - Must be >95% humanized. 
  - JOURNALISTIC FORMATTING: Use short paragraphs (2-3 sentences max). Use clear, descriptive H2 and H3 headings.
  - No AI-typical transitions. 
  - Include external links to teacher.co.ke, education.co.ke, or teacher.ac.
  
  Original: ${originalArticle.title} - ${originalArticle.content}`;

  const response = await withRetry(() => ai.models.generateContent({
    model: "gemini-3.1-pro-preview",
    contents: prompt,
    config: {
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
        },
        required: ["title", "content", "excerpt", "seoKeywords", "tags", "categories", "scores"],
      },
    },
  }));

  const text = response.text;
  if (!text) throw new Error("No variation generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function generateInternalLinkSuggestions(article: { title: string; content: string }, allArticles: { title: string; url: string }[]) {
  const prompt = `Suggest internal links for the following article:
  Title: ${article.title}
  Content: ${article.content}
  
  Available Articles:
  ${allArticles.map(a => `- ${a.title}: ${a.url}`).join("\n")}
  
  Suggest up to 3 relevant internal links.`;

  const response = await withRetry(() => ai.models.generateContent({
    model: "gemini-3.1-pro-preview",
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            text: { type: Type.STRING },
            url: { type: Type.STRING },
          },
          required: ["text", "url"],
        },
      },
    },
  }));

  const text = response.text;
  if (!text) throw new Error("No internal links generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function generateSEOAnalysis(article: { title: string; content: string }) {
  const prompt = `Analyze the following article for SEO:
  Title: ${article.title}
  Content: ${article.content}
  
  Provide keyword suggestions, meta description, and readability score.`;

  const response = await withRetry(() => ai.models.generateContent({
    model: "gemini-3.1-pro-preview",
    contents: prompt,
    config: {
      responseMimeType: "application/json",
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

  const text = response.text;
  if (!text) throw new Error("No SEO analysis generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function generateSocialMediaSnippets(article: { title: string; content: string }) {
  const prompt = `Generate social media snippets for the following article:
  Title: ${article.title}
  Content: ${article.content}
  
  Generate one snippet each for Twitter (max 280 chars), LinkedIn (professional, engaging), and Facebook (conversational).`;

  const response = await withRetry(() => ai.models.generateContent({
    model: "gemini-3.1-pro-preview",
    contents: prompt,
    config: {
      responseMimeType: "application/json",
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

  const text = response.text;
  if (!text) throw new Error("No snippets generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function generateImage(prompt: string) {
  const response = await withRetry(() => ai.models.generateContent({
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

export async function getTrendingTopics(filters?: { period: string; location: string; keywords: string }) {
  const prompt = `Research and suggest 5-8 trending education topics right now. 
  ${filters?.location ? `Focus on location: ${filters.location}.` : "Focus on Kenya."}
  ${filters?.period ? `Period: last ${filters.period}.` : "Period: last 24h."}
  ${filters?.keywords ? `Specific keywords/interests: ${filters.keywords}.` : ""}
  Include topics from various platforms (Twitter/X, Google Trends, News Sites).
  For each topic, provide:
  1. Title
  2. Platform where it's trending
  3. Relevance score/reason
  4. Brief description of why it's trending.`;

  try {
    const response = await withRetry(() => ai.models.generateContent({
      model: "gemini-3.1-pro-preview",
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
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
    }));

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

export async function generateArticleFromUrl(url: string) {
  const prompt = `Research the content at this URL: ${url}. 
  Rewrite it into a completely new, comprehensive, SEO-optimized, and 100% unique article suitable for Kenyan education blogs.
  
  CRITICAL INSTRUCTIONS:
  1. HUMAN-LIKE WRITING: Use a natural, engaging, and authoritative tone. Avoid common AI patterns. Write like a professional Kenyan journalist.
  2. JOURNALISTIC FORMATTING: Use short paragraphs (2-3 sentences max). Use clear, descriptive H2 and H3 headings. Start with a strong lead paragraph.
  3. NO AI TRACES: Ensure the content passes AI detection with >95% human score.
  4. PLAGIARISM FREE: Do not copy sentences. Rephrase everything while maintaining facts.
  5. EXTERNAL LINKS: Include natural, helpful external links to: teacher.co.ke, education.co.ke, teacher.ac.
  6. METADATA: Suggest 3-5 relevant categories and 5-10 tags.
  7. IMAGES: Provide EXACTLY 3 image suggestions (one AI, one Search, one Screenshot) with detailed descriptions and prompts.`;

  const response = await withRetry(() => ai.models.generateContent({
    model: "gemini-3.1-pro-preview",
    contents: prompt,
    config: {
      tools: [{ urlContext: {} }],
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
        },
        required: ["title", "content", "excerpt", "seoKeywords", "tags", "categories", "imageSuggestions", "scores"],
      },
    },
  }));

  const text = response.text;
  if (!text) throw new Error("No content generated from URL");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function analyzeCompetitorGap(siteUrl: string, competitors: string[]) {
  const prompt = `Analyze the content gap between ${siteUrl} and the following competitors: ${competitors.join(", ")}.
  Identify key topics they cover that ${siteUrl} is missing.`;

  const response = await withRetry(() => ai.models.generateContent({
    model: "gemini-3.1-pro-preview",
    contents: prompt,
    config: {
      tools: [{ googleSearch: {} }],
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
  }));

  const text = response.text;
  if (!text) throw new Error("No gaps found");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}

export async function getPerformanceInsights(siteId: string) {
  const prompt = `Analyze performance metrics for site ${siteId} and provide actionable insights to improve views and clicks.`;

  const response = await withRetry(() => ai.models.generateContent({
    model: "gemini-3.1-pro-preview",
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
  }));

  const text = response.text;
  if (!text) throw new Error("No insights found");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}
