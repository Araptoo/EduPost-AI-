import { callGeminiApi, withRetry, logApiUsage } from "./gemini";
import { Type } from "@google/genai";
import { ApiOptimizationSettings } from "../types";

export async function checkPlagiarism(content: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.autoFlashForUtilities ? "gemini-3-flash-preview" : (optimization.level === "quality" ? "gemini-3.1-pro-preview" : "gemini-3-flash-preview");

  const prompt = `Check for plagiarism and AI traces in this content:
  ${content.substring(0, optimization.contextLimit)}
  
  Provide a report.`;

  const response = await withRetry(() => callGeminiApi({
    model,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      maxOutputTokens: optimization.maxUtilityTokens,
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          plagiarismScore: { type: Type.NUMBER },
          aiScore: { type: Type.NUMBER },
          report: { type: Type.STRING },
        },
        required: ["plagiarismScore", "aiScore", "report"],
      },
    },
  }));

  await logApiUsage(model, response.usage);

  const text = response.text;
  if (!text) throw new Error("No plagiarism report generated");
  const cleanText = text.replace(/^```json\n/, "").replace(/\n```$/, "");
  return JSON.parse(cleanText);
}
