import { AiProvider, ApiOptimizationSettings, ApiUsage } from "../types";
import { auth, db } from "./firebase";
import { collection, addDoc, query, where, getDocs } from "firebase/firestore";
import {
  AiTaskType,
  BillableTier,
  DEFAULT_API_OPTIMIZATION_SETTINGS,
  QuotaSnapshot,
  calculateTokenCost,
  mergeOptimizationSettings,
  rankProvidersForCall,
  selectModelAndThinking,
} from "./aiOptimization";

let cachedQuotaSnapshot: QuotaSnapshot | null = null;
let cachedQuotaFetchedAt = 0;

export function getCachedQuotaSnapshot(): QuotaSnapshot | null {
  return cachedQuotaSnapshot;
}

export async function refreshQuotaSnapshot(force = false): Promise<QuotaSnapshot | null> {
  const now = Date.now();
  if (!force && cachedQuotaSnapshot && now - cachedQuotaFetchedAt < 20_000) {
    return cachedQuotaSnapshot;
  }
  try {
    const res = await fetch("/api/ai/check-allowance");
    if (res.ok) {
      const data = await res.json();
      cachedQuotaSnapshot = data;
      cachedQuotaFetchedAt = now;
      return data;
    }
  } catch {
    // Non-critical offline fallback
  }
  return cachedQuotaSnapshot;
}

// Budget check (combines client Firestore logs and server quota ledger)
export async function checkBudget(limit: number): Promise<boolean> {
  if (limit <= 0) return true;

  const user = auth.currentUser;
  if (!user) return false;

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  let firestoreTotalToday = 0;
  try {
    const q = query(
      collection(db, "api_usage"),
      where("userId", "==", user.uid),
      where("timestamp", ">=", today.getTime())
    );
    const snap = await getDocs(q);
    firestoreTotalToday = snap.docs.reduce((sum, doc) => sum + (doc.data().totalTokens || 0), 0);
  } catch (error) {
    console.warn("Firestore budget check skipped:", error);
  }

  const serverTotalToday = cachedQuotaSnapshot?.freeDailyTokensUsed || 0;
  const effectiveToday = Math.max(firestoreTotalToday, serverTotalToday);
  return effectiveToday < limit;
}

export async function withRetry<T>(fn: () => Promise<T>, retries = 3, delay = 2000): Promise<T> {
  try {
    return await fn();
  } catch (error: any) {
    if (retries === 0) throw error;

    const message = error.message || String(error);

    // Do NOT blindly retry 402 credit depletion on the exact same paid call; let provider/tier fallback handle it immediately
    const isCreditDepleted =
      error?.status === 402 ||
      error?.isCreditDepleted ||
      message.includes("402") ||
      message.toLowerCase().includes("prepayment credits are depleted");
    if (isCreditDepleted) {
      throw error;
    }

    // Retry transient rate limits (429) or server errors (5xx)
    const isRateLimit =
      error?.status === 429 ||
      message.includes("429") ||
      message.includes("RESOURCE_EXHAUSTED") ||
      message.toLowerCase().includes("quota") ||
      message.toLowerCase().includes("budget exceeded");

    const isServerError =
      (error?.status >= 500 && error?.status <= 599) ||
      message.includes("500") ||
      message.toLowerCase().includes("internal server error") ||
      message.toLowerCase().includes("service unavailable");

    if (isRateLimit || isServerError) {
      const backoffDelay = isRateLimit ? delay * 2 : delay;
      console.warn(`AI API Error (Retryable). Retrying in ${backoffDelay}ms... (${retries} retries left). Error: ${message}`);
      await new Promise((resolve) => setTimeout(resolve, backoffDelay));
      return withRetry(fn, retries - 1, backoffDelay * 2);
    }
    throw error;
  }
}

export async function logApiUsage(
  model: string,
  usageData: any,
  meta?: {
    providerId?: string;
    taskType?: string;
    billableTier?: BillableTier;
  }
) {
  const user = auth.currentUser;
  if (!user) return;

  try {
    const promptTokens = usageData?.promptTokens || 0;
    const candidatesTokens = usageData?.candidatesTokens || 0;
    const billableTier: BillableTier = meta?.billableTier || usageData?.billableTier || "paid_credit";
    const computed = calculateTokenCost({
      model,
      promptTokens,
      candidatesTokens,
      billableTier,
    });
    const estimatedCost =
      typeof usageData?.estimatedCost === "number" ? usageData.estimatedCost : computed.actualCost;
    const listCost =
      typeof usageData?.listCost === "number" ? usageData.listCost : computed.listCost;

    const usage: Omit<ApiUsage, "id"> = {
      userId: user.uid,
      userEmail: user.email || "unknown",
      model,
      providerId: meta?.providerId || "gemini-default",
      taskType: meta?.taskType || "utility",
      billableTier,
      source: "client",
      promptTokens,
      candidatesTokens,
      totalTokens: usageData?.totalTokens || promptTokens + candidatesTokens,
      estimatedCost,
      listCost,
      timestamp: Date.now(),
    };
    await addDoc(collection(db, "api_usage"), usage);
  } catch (error) {
    console.warn("Non-critical background API usage log write failed:", error);
  }
}

export async function callAiApi(params: {
  contents: any;
  model?: string;
  config?: any;
  provider?: AiProvider;
  taskType?: AiTaskType;
  thinkingLevel?: "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";
}): Promise<{ text: string; usage: any; candidates?: any[]; groundingMetadata?: any; model?: string; quotaStatus?: QuotaSnapshot }> {
  const { provider, contents, model: requestedModel, config, taskType, thinkingLevel } = params;

  if (!provider) throw new Error("No AI provider specified.");

  const user = auth.currentUser;
  let response: Response | undefined;
  const maxRetries = 3;
  let attempt = 0;
  while (attempt < maxRetries) {
    try {
      response = await fetch("/api/ai", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          provider,
          contents,
          model: requestedModel,
          config,
          taskType,
          thinkingLevel,
          userId: user?.uid || undefined,
          userEmail: user?.email || undefined,
        }),
      });
      break;
    } catch (fetchErr: any) {
      attempt++;
      if (attempt >= maxRetries) {
        console.warn("AI API Fetch Error (Network) after retries:", fetchErr);
        throw new Error(`Failed to connect to AI server. Please check if the server is running. (Error: ${fetchErr.message})`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  if (!response) {
    throw new Error("No response received from AI server.");
  }

  if (!response.ok) {
    let err: any = null;
    try {
      err = await response.json();
    } catch {
      const text = await response.text().catch(() => "");
      err = { error: text ? `AI API Error (${response.status}): ${text.substring(0, 150)}` : response.statusText };
    }
    const errMessage = err?.error || `AI API Error: ${response.statusText}`;
    const apiError: any = new Error(errMessage);
    apiError.status = err?.code || response.status;
    apiError.isCreditDepleted = err?.isCreditDepleted || response.status === 402;
    apiError.isRateLimited = err?.isRateLimited || response.status === 429;
    if (apiError.isCreditDepleted && cachedQuotaSnapshot) {
      cachedQuotaSnapshot = { ...cachedQuotaSnapshot, paidCreditDepleted: true };
    }
    throw apiError;
  }

  const contentType = response.headers.get("content-type");
  if (!contentType || !contentType.includes("application/json")) {
    const text = await response.text().catch(() => "");
    throw new Error(`Expected JSON response from AI server, but got "${contentType}". Response: ${text.substring(0, 150)}`);
  }

  const data = await response.json();
  if (data?.quotaStatus) {
    cachedQuotaSnapshot = data.quotaStatus;
    cachedQuotaFetchedAt = Date.now();
  }
  return data;
}

export async function unifiedAiCall(params: {
  contents: any;
  model?: string;
  config?: any;
  optimization?: ApiOptimizationSettings;
  taskType?: AiTaskType;
  targetWordCount?: number;
}): Promise<{ text: string; usage: any; candidates?: any[]; groundingMetadata?: any }> {
  const { contents, model: requestedModel, config, taskType = "utility", targetWordCount } = params;
  const optimization = mergeOptimizationSettings(params.optimization || DEFAULT_API_OPTIMIZATION_SETTINGS);

  if (!(await checkBudget(optimization.dailyTokenBudget))) {
    throw new Error("Daily AI budget exceeded. Please increase your limit in Settings.");
  }

  const quota = (await refreshQuotaSnapshot(false)) || undefined;

  const needsGoogleSearch =
    Array.isArray(config?.tools) &&
    config.tools.some((t: any) => t && ("googleSearch" in t || "google_search" in t || "urlContext" in t));

  const providersToTry = rankProvidersForCall({
    optimization,
    needsGoogleSearch,
    taskType,
    quota,
  });

  let lastError: any = null;

  for (const provider of providersToTry) {
    const selection = selectModelAndThinking({
      provider,
      requestedModel,
      optimization,
      taskType,
      targetWordCount,
      quota,
    });

    let callConfig = config ? { ...config } : undefined;

    // Non-Gemini providers do not support Gemini tools/thinking/responseSchema objects directly
    if (provider.type !== "gemini" && callConfig) {
      const { tools: _ignoredTools, thinkingConfig: _ignoredThinking, responseSchema: _ignoredSchema, ...restConfig } = callConfig;
      callConfig = Object.keys(restConfig).length > 0 ? restConfig : undefined;
    } else if (provider.type === "gemini" && callConfig?.tools && selection.disableOptionalGrounding && taskType !== "audit") {
      // Strip optional Search Grounding if paid credit is depleted to avoid 402s
      const { tools: _strippedTools, ...restConfig } = callConfig;
      callConfig = Object.keys(restConfig).length > 0 ? restConfig : undefined;
    }

    try {
      const result = await withRetry(() =>
        callAiApi({
          contents,
          model: selection.model,
          config: callConfig,
          provider,
          taskType,
          thinkingLevel: selection.thinkingLevel,
        })
      );

      await logApiUsage(result.model || selection.model, result.usage, {
        providerId: provider.id,
        taskType,
        billableTier: result.usage?.billableTier || selection.expectedBillableTier,
      });
      return result;
    } catch (error: any) {
      lastError = error;
      const message = (error.message || "").toLowerCase();
      const isCreditOrQuota =
        error?.isCreditDepleted ||
        error?.status === 402 ||
        error?.status === 429 ||
        message.includes("402") ||
        message.includes("prepayment credits") ||
        message.includes("429") ||
        message.includes("quota");

      // Automatic same-provider downgrade: if gemini-4-hydrogen or optional search grounding hit 402/429,
      // immediately retry with free-eligible gemini-3.1-flash-lite without paid grounding before giving up!
      if (
        isCreditOrQuota &&
        provider.type === "gemini" &&
        taskType !== "image" &&
        (selection.model !== "gemini-3.1-flash-lite" || Boolean(callConfig?.tools))
      ) {
        try {
          console.warn(`Downgrading Gemini call (${selection.model}) to free-tier eligible gemini-3.1-flash-lite after ${error?.status || "quota"} notice.`);
          const { tools: _stripped, ...restConfig } = callConfig || {};
          const downgradedConfig = Object.keys(restConfig).length > 0 ? restConfig : undefined;
          const fallbackResult = await callAiApi({
            contents,
            model: "gemini-3.1-flash-lite",
            config: downgradedConfig,
            provider,
            taskType,
          });
          await logApiUsage(fallbackResult.model || "gemini-3.1-flash-lite", fallbackResult.usage, {
            providerId: provider.id,
            taskType,
            billableTier: fallbackResult.usage?.billableTier || "free_daily",
          });
          return fallbackResult;
        } catch (downgradeErr: any) {
          lastError = downgradeErr;
        }
      }

      const isFallbackEligible =
        isCreditOrQuota ||
        message.includes("forbidden") ||
        message.includes("403") ||
        message.includes("limit") ||
        message.includes("fetch");

      if (isFallbackEligible && optimization.fallbackToNextProvider) {
        console.warn(`Provider ${provider.name} failed (${error?.status || message.slice(0, 80)}). Falling back to next provider...`);
        continue;
      }
      throw lastError;
    }
  }

  throw lastError || new Error("All AI providers failed.");
}
