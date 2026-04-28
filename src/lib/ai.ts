import { Type, GoogleGenAI } from "@google/genai";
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
    handleFirestoreError(error, OperationType.WRITE, "api_usage");
  }
}

export async function callAiApi(params: {
  contents: string;
  model?: string;
  config?: any;
  provider?: AiProvider;
}): Promise<{ text: string; usage: any }> {
  const { provider, contents, model: requestedModel, config } = params;

  if (!provider) throw new Error("No AI provider specified.");

  const modelName = requestedModel || (provider.models?.[0] || "default");

  if (provider.type === 'gemini') {
    const apiKey = provider.apiKey || process.env.GEMINI_API_KEY || process.env.API_KEY;
    if (!apiKey) throw new Error("Gemini API key is missing.");

    const ai = new GoogleGenAI({ apiKey });
    
    const response = await ai.models.generateContent({
      model: modelName,
      contents: contents,
      config: config,
    } as any);

    return {
      text: response.text || "",
      usage: {
        promptTokens: response.usageMetadata?.promptTokenCount || 0,
        candidatesTokens: response.usageMetadata?.candidatesTokenCount || 0,
        totalTokens: response.usageMetadata?.totalTokenCount || 0,
      }
    };
  }

  // OpenAI / Groq / OpenRouter / Anthropic (simplified fetch implementations)
  if (provider.type === 'openai' || provider.type === 'groq' || provider.type === 'openrouter') {
    const baseUrl = provider.type === 'openai' ? 'https://api.openai.com/v1' : 
                    provider.type === 'groq' ? 'https://api.groq.com/openai/v1' :
                    'https://openrouter.ai/api/v1';
    
    if (!provider.apiKey) throw new Error(`${provider.name} API key is missing.`);

    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${provider.apiKey}`,
        ...(provider.type === 'openrouter' ? { 'HTTP-Referer': window.location.origin, 'X-Title': 'EduAuto' } : {})
      },
      body: JSON.stringify({
        model: modelName,
        messages: [{ role: 'user', content: contents }],
        ...(config?.responseMimeType === 'application/json' ? { response_format: { type: 'json_object' } } : {}),
        max_tokens: config?.maxOutputTokens || 2000,
      })
    });

    if (!response.ok) {
      const err = await response.json();
      throw new Error(err.error?.message || `AI API Error: ${response.statusText}`);
    }

    const result = await response.json();
    return {
      text: result.choices[0]?.message?.content || "",
      usage: {
        promptTokens: result.usage?.prompt_tokens || 0,
        candidatesTokens: result.usage?.completion_tokens || 0,
        totalTokens: result.usage?.total_tokens || 0,
      }
    };
  }

  throw new Error(`Unsupported provider type: ${provider.type}`);
}

export async function unifiedAiCall(params: {
  contents: string;
  config?: any;
  optimization: ApiOptimizationSettings;
}): Promise<{ text: string; usage: any }> {
  const { contents, config, optimization } = params;

  if (!(await checkBudget(optimization.dailyTokenBudget))) {
    throw new Error("Daily AI budget exceeded. Please increase your limit in Settings.");
  }
  
  const providers = (optimization.aiProviders || [])
    .filter(p => p.isEnabled)
    .sort((a, b) => b.priority - a.priority);

  // If no providers are configured yet, fallback to built-in Gemini logic
  if (providers.length === 0) {
    providers.push({
      id: "gemini-default",
      name: "Google Gemini (Built-in)",
      type: "gemini",
      isEnabled: true,
      priority: 10,
      models: ["gemini-3.1-pro-preview", "gemini-3-flash-preview"],
      isFree: true
    });
  }

  let activeProvider = providers.find(p => p.id === optimization.activeProviderId);
  if (!activeProvider || !activeProvider.isEnabled) activeProvider = providers[0];
  
  const providersToTry = optimization.fallbackToNextProvider 
    ? [activeProvider, ...providers.filter(p => p.id !== activeProvider.id)]
    : [activeProvider];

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
      
      const modelName = provider.models[modelIndex] || provider.models[0];

      const result = await withRetry(() => callAiApi({
        contents,
        model: modelName,
        config,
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
