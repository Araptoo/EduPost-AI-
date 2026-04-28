import { callGeminiApi, withRetry, logApiUsage } from "./gemini";
import { ApiOptimizationSettings } from "../types";

export async function generateNewsletter(articles: { title: string; excerpt: string }[], optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.autoFlashForUtilities ? "gemini-3-flash-preview" : (optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview");

  const prompt = `Curate a newsletter from these articles:
  ${articles.map(a => `- ${a.title}: ${a.excerpt}`).join("\n")}
  
  Format it nicely.`;

  const response = await withRetry(() => callGeminiApi({
    model,
    contents: prompt,
    config: {
      maxOutputTokens: optimization.maxArticleTokens,
    },
  }));

  await logApiUsage(model, response.usage);

  const text = response.text;
  if (!text) throw new Error("No newsletter generated");
  return text;
}
