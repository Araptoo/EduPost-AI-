import { callGeminiApi, withRetry, logApiUsage, safeParseJson } from "./gemini";
import { Type } from "@google/genai";
import { ApiOptimizationSettings } from "../types";

export async function checkPlagiarism(content: string, optimization: ApiOptimizationSettings = { level: "balanced", dailyTokenBudget: 0, autoFlashForUtilities: true, enableCaching: true, maxArticleTokens: 1500, maxUtilityTokens: 300, contextLimit: 2000 }) {
  const model = optimization.autoFlashForUtilities ? "gemini-4-hydrogen" : (optimization.level === "cost" ? "gemini-3.1-flash-lite" : "gemini-4-hydrogen");

  const prompt = `Check for plagiarism and AI traces in this content:
  ${content.substring(0, optimization.contextLimit)}
  
  Provide a concise report.`;

  const response = await withRetry(() => callGeminiApi({
    model,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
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
  }, optimization));

  await logApiUsage(model, response.usage);

  const text = response.text;
  if (!text) throw new Error("No plagiarism report generated");
  return safeParseJson(text, "Plagiarism check");
}
