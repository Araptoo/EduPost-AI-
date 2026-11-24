import { AiProvider, ApiOptimizationSettings, ApiUsage } from "../types";
import { auth, db, handleFirestoreError, OperationType } from "./firebase";
import { collection, addDoc, query, where, getDocs } from "firebase/firestore";

// Budget check
export async function checkBudget(limit: number) {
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

export async function withRetry<T>(fn: () => Promise<T>, retries = 3, delay = 2000): Promise<T> {
  try {
    return await fn();
  } catch (error: any) {
    if (retries === 0) throw error;
    
    const message = error.message || String(error);
    
    // Do NOT retry credit depletion errors (402) - user must top up or switch keys
    const isCreditDepleted = error?.status === 402 || 
                            error?.isCreditDepleted ||
                            message.includes("402") || 
                            message.toLowerCase().includes("prepayment credits are depleted");
    if (isCreditDepleted) {
      throw error;
    }
    
    // Check for rate limit errors (429) or server errors (5xx)
    const isRateLimit = error?.status === 429 || 
                       message.includes("429") || 
                       message.includes("RESOURCE_EXHAUSTED") ||
                       message.toLowerCase().includes("quota") ||
                       message.toLowerCase().includes("budget exceeded");
                       
    const isServerError = (error?.status >= 500 && error?.status <= 599) || 
                          message.includes("500") || 
                          message.toLowerCase().includes("internal server error") ||
                          message.toLowerCase().includes("service unavailable");
    
    if (isRateLimit || isServerError) {
      const backoffDelay = isRateLimit ? delay * 2 : delay;
      console.warn(`AI API Error (Retryable). Retrying in ${backoffDelay}ms... (${retries} retries left). Error: ${message}`);
      await new Promise(resolve => setTimeout(resolve, backoffDelay));
      return withRetry(fn, retries - 1, backoffDelay * 2);
    }
    throw error;
  }
}

export async function logApiUsage(model: string, usageData: any) {
  const user = auth.currentUser;
  if (!user) return;

  try {
    const isPro = model.toLowerCase().includes("pro") || model.toLowerCase().includes("gpt-4");
    const inputRate = isPro ? 3.5 / 1000000 : 0.075 / 1000000;
    const outputRate = isPro ? 10.5 / 1000000 : 0.30 / 1000000;
    
    const promptTokens = usageData?.promptTokens || 0;
    const candidatesTokens = usageData?.candidatesTokens || 0;
    const estimatedCost = (promptTokens * inputRate) + (candidatesTokens * outputRate);

    const usage: Omit<ApiUsage, "id"> = {
      userId: user.uid,
      userEmail: user.email || "unknown",
      model,
      promptTokens,
      candidatesTokens,
      totalTokens: usageData?.totalTokens || (promptTokens + candidatesTokens),
      estimatedCost,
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
}): Promise<{ text: string; usage: any; candidates?: any[]; groundingMetadata?: any }> {
  const { provider, contents, model: requestedModel, config } = params;

  if (!provider) throw new Error("No AI provider specified.");

  let response;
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
          config
        }),
      });
      break; // Success, exit retry loop
    } catch (fetchErr: any) {
      attempt++;
      if (attempt >= maxRetries) {
        console.warn("AI API Fetch Error (Network) after retries:", fetchErr);
        throw new Error(`Failed to connect to AI server. Please check if the server is running. (Error: ${fetchErr.message})`);
      }
      console.warn(`AI API Fetch failed (attempt ${attempt}/${maxRetries}), retrying in 1.5s... Error: ${fetchErr.message}`);
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  }

  if (!response.ok) {
    let err: any = null;
    try {
      err = await response.json();
    } catch (e) {
      const text = await response.text().catch(() => "");
      err = { error: text ? `AI API Error (${response.status}): ${text.substring(0, 150)}` : response.statusText };
    }
    const errMessage = err?.error || `AI API Error: ${response.statusText}`;
    const apiError: any = new Error(errMessage);
    apiError.status = err?.code || response.status;
    apiError.isCreditDepleted = err?.isCreditDepleted || response.status === 402;
    apiError.isRateLimited = err?.isRateLimited || response.status === 429;
    throw apiError;
  }

  const contentType = response.headers.get("content-type");
  if (!contentType || !contentType.includes("application/json")) {
    const text = await response.text().catch(() => "");
    throw new Error(`Expected JSON response from AI server, but got "${contentType}". Response: ${text.substring(0, 150)}`);
  }

  return await response.json();
}

export async function unifiedAiCall(params: {
  contents: any;
  model?: string;
  config?: any;
  optimization: ApiOptimizationSettings;
}): Promise<{ text: string; usage: any; candidates?: any[]; groundingMetadata?: any }> {
  const { contents, model: requestedModel, config, optimization } = params;

  if (!(await checkBudget(optimization.dailyTokenBudget))) {
    throw new Error("Daily AI budget exceeded. Please increase your limit in Settings.");
  }

  const needsGoogleSearch =
    Array.isArray(config?.tools) &&
    config.tools.some((t: any) => t && ("googleSearch" in t || "google_search" in t));

  const providers = (optimization.aiProviders || [])
    .filter(p => p.isEnabled)
    .sort((a, b) => b.priority - a.priority);

  const builtInGemini: AiProvider = {
    id: "gemini-default",
    name: "Google Gemini (Built-in)",
    type: "gemini",
    isEnabled: true,
    priority: 10,
    models: ["gemini-4-hydrogen", "gemini-3.1-flash-lite"],
    isFree: true
  };

  // If no providers are configured yet, fallback to built-in Gemini logic
  if (providers.length === 0) {
    providers.push(builtInGemini);
  } else if (needsGoogleSearch && !providers.some(p => p.type === "gemini")) {
    // Google Search grounding requires a Gemini provider; ensure built-in Gemini is available first
    providers.unshift(builtInGemini);
  }

  let activeProvider = providers.find(p => p.id === optimization.activeProviderId);
  if (!activeProvider || !activeProvider.isEnabled) activeProvider = providers[0];

  let providersToTry = optimization.fallbackToNextProvider
    ? [activeProvider, ...providers.filter(p => p.id !== activeProvider.id)]
    : [activeProvider];

  // If this call requires live Google Search grounding, prioritize Gemini providers first
  if (needsGoogleSearch) {
    const geminiProviders = providers.filter(p => p.type === "gemini");
    const nonGeminiProviders = providersToTry.filter(p => p.type !== "gemini");
    providersToTry = optimization.fallbackToNextProvider
      ? [...geminiProviders, ...nonGeminiProviders]
      : geminiProviders.length > 0
        ? [geminiProviders[0]]
        : providersToTry;
  }

  let lastError: any = null;

  for (const provider of providersToTry) {
    try {
      console.log(`Attempting AI call with provider: ${provider.name} (${provider.type})`);
      
      let modelIndex = 0;
      if (optimization.level === 'cost' && provider.models.length > 1) {
        modelIndex = provider.models.length - 1;
      } else if (optimization.level === 'balanced' && provider.models.length > 2) {
        modelIndex = 1;
      }
      
      const modelName =
        requestedModel && provider.type === "gemini"
          ? requestedModel
          : provider.models[modelIndex] || provider.models[0];

      // Non-Gemini providers do not support Gemini's tools:[{googleSearch:{}}] parameter
      let callConfig = config;
      if (provider.type !== "gemini" && config?.tools) {
        const { tools: _ignoredTools, ...restConfig } = config;
        callConfig = Object.keys(restConfig).length > 0 ? restConfig : undefined;
      }

      const result = await withRetry(() => callAiApi({
        contents,
        model: modelName,
        config: callConfig,
        provider
      }));

      await logApiUsage(modelName, result.usage);
      return result;
    } catch (error: any) {
      lastError = error;
      const message = error.message?.toLowerCase() || "";
      const isRetryable = message.includes("429") || message.includes("quota") || message.includes("forbidden") || message.includes("403") || message.includes("limit") || message.includes("fetch");
      
      if (isRetryable && optimization.fallbackToNextProvider) {
        console.warn(`Provider ${provider.name} failed with retryable error. Falling back to next...`, error);
        continue;
      }
      throw error;
    }
  }

  throw lastError || new Error("All AI providers failed.");
}
