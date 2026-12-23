import { AiProvider, ApiOptimizationSettings } from "../types";

export type AiTaskType =
  | "utility"
  | "research"
  | "article_short"
  | "article_long"
  | "audit"
  | "image";

export type ModelBucket = "flash" | "hydrogen" | "pro" | "image" | "other";

export type BillableTier = "free_daily" | "paid_credit" | "cached";

export interface ModelRateCard {
  inputPerMillion: number;
  outputPerMillion: number;
  bucket: ModelBucket;
  freeTierEligible: boolean;
}

export const DEFAULT_FREE_DAILY_TOKEN_LIMIT = 250_000;
export const DEFAULT_FREE_DAILY_REQUEST_LIMIT = 250;

export const DEFAULT_GEMINI_PROVIDER: AiProvider = {
  id: "gemini-default",
  name: "Google Gemini (Built-in)",
  type: "gemini",
  isEnabled: true,
  priority: 10,
  models: ["gemini-4-hydrogen", "gemini-3.1-flash-lite"],
  isFree: true,
};

export const DEFAULT_API_OPTIMIZATION_SETTINGS: ApiOptimizationSettings = {
  level: "balanced",
  dailyTokenBudget: 0,
  autoFlashForUtilities: true,
  enableCaching: true,
  maxArticleTokens: 4000,
  maxUtilityTokens: 600,
  contextLimit: 2200,
  enableSearchGrounding: false,
  preferFreeDailyLimit: true,
  freeDailyTokenLimit: DEFAULT_FREE_DAILY_TOKEN_LIMIT,
  freeDailyRequestLimit: DEFAULT_FREE_DAILY_REQUEST_LIMIT,
  creditBalanceUsd: 0,
  creditLimitUsd: 0,
  conserveCredits: true,
  aiProviders: [DEFAULT_GEMINI_PROVIDER],
  activeProviderId: "gemini-default",
  fallbackToNextProvider: true,
};

const DEPRECATED_GEMINI_ALIASES = new Set([
  "default",
  "gemini-flash",
  "gemini-pro",
  "gemini-1.5-flash",
  "gemini-1.5-pro",
  "gemini-2.0-flash",
  "gemini-2.0-pro",
  "gemini-2.0-flash-thinking",
  "gemini-3-flash-preview",
  "gemini-3.1-pro-preview",
]);

export function normalizeGeminiModelName(model?: string): string {
  const raw = String(model || "").trim();
  if (!raw || DEPRECATED_GEMINI_ALIASES.has(raw)) {
    return "gemini-4-hydrogen";
  }
  if (raw === "gemini-2.5-flash-image" || raw === "gemini-flash-image") {
    return "gemini-3.1-flash-lite-image";
  }
  return raw;
}

export type TwoTierTaskRole =
  | "fast_json"
  | "fast_utility"
  | "fast_quiz"
  | "reasoning_prose"
  | "reasoning_stem"
  | "reasoning_exam"
  | "reasoning_lesson_plan"
  | "image";

export function selectTwoTierGeminiModel(params: {
  role: TwoTierTaskRole;
  requestedModel?: string;
  modelMode?: "balanced" | "quality" | "cost";
  conserveCredits?: boolean;
}): { model: string; tier: "fast" | "reasoning" | "image"; thinkingLevel?: "MINIMAL" | "LOW" | "MEDIUM" } {
  const { role, requestedModel, modelMode = "balanced", conserveCredits = false } = params;
  if (role === "image") {
    return {
      model: normalizeGeminiModelName(requestedModel || "gemini-3.1-flash-lite-image"),
      tier: "image",
    };
  }
  const fastModel = modelMode === "quality" ? "gemini-3.5-flash-lite" : "gemini-3.1-flash-lite";
  if (role === "fast_json" || role === "fast_utility" || role === "fast_quiz") {
    return { model: fastModel, tier: "fast" };
  }
  if (modelMode === "cost" || conserveCredits) {
    return { model: "gemini-3.5-flash-lite", tier: "fast" };
  }
  const reasoningModel =
    requestedModel && !requestedModel.includes("flash-lite")
      ? normalizeGeminiModelName(requestedModel)
      : modelMode === "quality"
      ? "gemini-4-hydrogen"
      : "gemini-4-hydrogen";
  return {
    model: reasoningModel,
    tier: "reasoning",
    thinkingLevel: reasoningModel.startsWith("gemini-4-") ? (modelMode === "quality" ? "MEDIUM" : "LOW") : undefined,
  };
}

export function classifyModelBucket(model?: string): ModelBucket {
  const lower = String(model || "").toLowerCase();
  if (!lower) return "other";
  if (lower.includes("image") || lower.includes("nano-banana")) return "image";
  if (
    lower.includes("flash-lite") ||
    lower.includes("flash") ||
    lower.includes("haiku") ||
    lower.includes("gpt-4o-mini") ||
    lower.includes("llama") ||
    lower.includes("mixtral") ||
    lower.includes(":free")
  ) {
    return "flash";
  }
  if (lower.includes("hydrogen")) return "hydrogen";
  if (
    lower.includes("neon") ||
    lower.includes("carbon") ||
    lower.includes("pro") ||
    lower.includes("gpt-4") ||
    lower.includes("sonnet") ||
    lower.includes("opus")
  ) {
    return "pro";
  }
  return "other";
}

export function getModelRateCard(model?: string): ModelRateCard {
  const lower = String(model || "").toLowerCase();

  // OpenRouter free / Groq free models
  if (lower.includes(":free") || lower.includes("llama-") || lower.includes("mixtral")) {
    return {
      inputPerMillion: 0,
      outputPerMillion: 0,
      bucket: "flash",
      freeTierEligible: true,
    };
  }

  if (lower.includes("image") || lower.includes("nano-banana")) {
    return {
      inputPerMillion: 0.10,
      outputPerMillion: 0.40,
      bucket: "image",
      freeTierEligible: false,
    };
  }

  if (lower.includes("3.5-flash-lite")) {
    return {
      inputPerMillion: 0.30,
      outputPerMillion: 2.50,
      bucket: "flash",
      freeTierEligible: true,
    };
  }

  if (lower.includes("3.8-flash")) {
    return {
      inputPerMillion: 0.75,
      outputPerMillion: 3.75,
      bucket: "flash",
      freeTierEligible: true,
    };
  }

  if (lower.includes("flash-lite") || lower.includes("flash")) {
    return {
      inputPerMillion: 0.075,
      outputPerMillion: 0.30,
      bucket: "flash",
      freeTierEligible: true,
    };
  }

  if (lower.includes("hydrogen")) {
    return {
      inputPerMillion: 0.50,
      outputPerMillion: 2.00,
      bucket: "hydrogen",
      freeTierEligible: true,
    };
  }

  if (lower.includes("gpt-4o-mini")) {
    return {
      inputPerMillion: 0.15,
      outputPerMillion: 0.60,
      bucket: "flash",
      freeTierEligible: false,
    };
  }

  if (lower.includes("haiku")) {
    return {
      inputPerMillion: 0.25,
      outputPerMillion: 1.25,
      bucket: "flash",
      freeTierEligible: false,
    };
  }

  if (lower.includes("neon") || lower.includes("carbon") || lower.includes("pro") || lower.includes("gpt-4") || lower.includes("sonnet")) {
    return {
      inputPerMillion: 2.50,
      outputPerMillion: 10.00,
      bucket: "pro",
      freeTierEligible: false,
    };
  }

  return {
    inputPerMillion: 0.15,
    outputPerMillion: 0.60,
    bucket: "other",
    freeTierEligible: false,
  };
}

export function calculateTokenCost(params: {
  model?: string;
  promptTokens?: number;
  candidatesTokens?: number;
  billableTier?: BillableTier;
}): {
  actualCost: number;
  listCost: number;
} {
  const rates = getModelRateCard(params.model);
  const promptTokens = Math.max(0, Number(params.promptTokens || 0));
  const candidatesTokens = Math.max(0, Number(params.candidatesTokens || 0));

  const isImage = rates.bucket === "image";
  const imageBaseFee = isImage ? 0.02 : 0;
  const listCost = Number(
    (
      imageBaseFee +
      (promptTokens * rates.inputPerMillion + candidatesTokens * rates.outputPerMillion) / 1_000_000
    ).toFixed(6)
  );

  const actualCost =
    params.billableTier === "free_daily" || params.billableTier === "cached"
      ? 0
      : listCost;

  return { actualCost, listCost };
}

export interface QuotaSnapshot {
  freeDailyTokenLimit: number;
  freeDailyRequestLimit: number;
  freeDailyTokensUsed: number;
  freeDailyRequestsUsed: number;
  freeDailyTokensRemaining: number;
  freeDailyRequestsRemaining: number;
  paidCreditDepleted: boolean;
  creditBalanceUsd: number;
}

export function mergeOptimizationSettings(
  partial?: Partial<ApiOptimizationSettings>
): ApiOptimizationSettings {
  return {
    ...DEFAULT_API_OPTIMIZATION_SETTINGS,
    ...(partial || {}),
    preferFreeDailyLimit: partial?.preferFreeDailyLimit ?? true,
    conserveCredits: partial?.conserveCredits ?? true,
    autoFlashForUtilities: partial?.autoFlashForUtilities ?? true,
    enableCaching: partial?.enableCaching ?? true,
    fallbackToNextProvider: partial?.fallbackToNextProvider ?? true,
    freeDailyTokenLimit:
      typeof partial?.freeDailyTokenLimit === "number" && partial.freeDailyTokenLimit >= 0
        ? partial.freeDailyTokenLimit
        : DEFAULT_FREE_DAILY_TOKEN_LIMIT,
    freeDailyRequestLimit:
      typeof partial?.freeDailyRequestLimit === "number" && partial.freeDailyRequestLimit >= 0
        ? partial.freeDailyRequestLimit
        : DEFAULT_FREE_DAILY_REQUEST_LIMIT,
    contextLimit:
      typeof partial?.contextLimit === "number" && partial.contextLimit >= 400
        ? partial.contextLimit
        : DEFAULT_API_OPTIMIZATION_SETTINGS.contextLimit,
    maxUtilityTokens:
      typeof partial?.maxUtilityTokens === "number" && partial.maxUtilityTokens >= 120
        ? partial.maxUtilityTokens
        : DEFAULT_API_OPTIMIZATION_SETTINGS.maxUtilityTokens,
    maxArticleTokens:
      typeof partial?.maxArticleTokens === "number" && partial.maxArticleTokens >= 600
        ? partial.maxArticleTokens
        : DEFAULT_API_OPTIMIZATION_SETTINGS.maxArticleTokens,
    aiProviders:
      Array.isArray(partial?.aiProviders) && partial!.aiProviders!.length > 0
        ? partial!.aiProviders!
        : DEFAULT_API_OPTIMIZATION_SETTINGS.aiProviders,
  };
}

export function selectModelAndThinking(params: {
  provider: AiProvider;
  requestedModel?: string;
  optimization: ApiOptimizationSettings;
  taskType?: AiTaskType;
  targetWordCount?: number;
  quota?: Partial<QuotaSnapshot>;
}): {
  model: string;
  thinkingLevel?: "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";
  disableOptionalGrounding: boolean;
  expectedBillableTier: BillableTier;
} {
  const { provider, requestedModel, optimization, taskType = "utility", targetWordCount = 1200, quota } = params;
  const opt = mergeOptimizationSettings(optimization);
  const freeTokensRemaining = quota?.freeDailyTokensRemaining ?? opt.freeDailyTokenLimit ?? DEFAULT_FREE_DAILY_TOKEN_LIMIT;
  const freeRequestsRemaining = quota?.freeDailyRequestsRemaining ?? opt.freeDailyRequestLimit ?? DEFAULT_FREE_DAILY_REQUEST_LIMIT;
  const hasFreeDailyAllowance = freeTokensRemaining > 1500 && freeRequestsRemaining > 0;
  const paidCreditDepleted = Boolean(quota?.paidCreditDepleted);

  if (provider.type !== "gemini") {
    const models = Array.isArray(provider.models) && provider.models.length > 0 ? provider.models : ["gpt-4o-mini"];
    let idx = 0;
    if (
      (opt.level === "cost" ||
        (opt.autoFlashForUtilities && (taskType === "utility" || taskType === "research" || taskType === "audit"))) &&
      models.length > 1
    ) {
      idx = models.length - 1;
    } else if (opt.level === "balanced" && models.length > 2) {
      idx = 1;
    }
    const chosen = models[idx] || models[0];
    const rates = getModelRateCard(chosen);
    return {
      model: chosen,
      disableOptionalGrounding: true,
      expectedBillableTier: provider.isFree || rates.inputPerMillion === 0 ? "free_daily" : "paid_credit",
    };
  }

  // Explicit image generation model
  if (
    taskType === "image" ||
    (requestedModel && (requestedModel.includes("image") || requestedModel.includes("nano-banana")))
  ) {
    return {
      model: "gemini-nano-banana-3",
      disableOptionalGrounding: true,
      expectedBillableTier: "paid_credit",
    };
  }

  const normalizedRequested = requestedModel ? normalizeGeminiModelName(requestedModel) : undefined;
  const flashLiteModel =
    provider.models?.find((m) => m.includes("flash-lite")) || "gemini-3.1-flash-lite";
  const hydrogenModel =
    provider.models?.find((m) => m.includes("hydrogen")) ||
    normalizeGeminiModelName(provider.models?.[0]) ||
    "gemini-4-hydrogen";

  let chosenModel = normalizedRequested || hydrogenModel;

  // Always force flash-lite in cost mode
  if (opt.level === "cost") {
    chosenModel = flashLiteModel;
  } else if (paidCreditDepleted && !provider.apiKey) {
    // Built-in AI Studio credit depleted: route all text tasks to free-tier eligible flash-lite
    chosenModel = flashLiteModel;
  } else if (taskType === "utility" || taskType === "research") {
    if (opt.autoFlashForUtilities || opt.conserveCredits || (opt.preferFreeDailyLimit && hasFreeDailyAllowance)) {
      chosenModel = flashLiteModel;
    }
  } else if (taskType === "audit") {
    if (opt.level !== "quality" || opt.conserveCredits || (opt.preferFreeDailyLimit && hasFreeDailyAllowance)) {
      chosenModel = flashLiteModel;
    }
  } else if (taskType === "article_short") {
    if (
      opt.level !== "quality" &&
      (opt.conserveCredits || (opt.preferFreeDailyLimit && hasFreeDailyAllowance))
    ) {
      chosenModel = flashLiteModel;
    }
  } else if (taskType === "article_long") {
    if (
      opt.level === "balanced" &&
      opt.preferFreeDailyLimit &&
      hasFreeDailyAllowance &&
      targetWordCount <= 1200 &&
      !normalizedRequested
    ) {
      chosenModel = flashLiteModel;
    }
  }

  // Determine optimal ThinkingLevel to stop gemini-4-hydrogen from defaulting to HIGH
  let thinkingLevel: "MINIMAL" | "LOW" | "MEDIUM" | "HIGH" | undefined = undefined;
  if (chosenModel.startsWith("gemini-4-")) {
    if (opt.level === "quality" && taskType === "article_long" && !opt.conserveCredits && !paidCreditDepleted) {
      thinkingLevel = "MEDIUM";
    } else {
      // Explicitly set LOW so Gemini 4 never silently burns HIGH thinking tokens
      thinkingLevel = "LOW";
    }
  }

  const rates = getModelRateCard(chosenModel);
  const usesFreeDaily =
    Boolean(provider.isFree || !provider.apiKey) &&
    rates.freeTierEligible &&
    hasFreeDailyAllowance;

  return {
    model: chosenModel,
    thinkingLevel,
    disableOptionalGrounding: Boolean(paidCreditDepleted && !provider.apiKey),
    expectedBillableTier: usesFreeDaily ? "free_daily" : "paid_credit",
  };
}

export function rankProvidersForCall(params: {
  optimization: ApiOptimizationSettings;
  needsGoogleSearch: boolean;
  taskType?: AiTaskType;
  quota?: Partial<QuotaSnapshot>;
}): AiProvider[] {
  const opt = mergeOptimizationSettings(params.optimization);
  const freeRemaining =
    params.quota?.freeDailyTokensRemaining ?? opt.freeDailyTokenLimit ?? DEFAULT_FREE_DAILY_TOKEN_LIMIT;
  const freeReqRemaining =
    params.quota?.freeDailyRequestsRemaining ?? opt.freeDailyRequestLimit ?? DEFAULT_FREE_DAILY_REQUEST_LIMIT;
  const hasFreeDaily = freeRemaining > 1500 && freeReqRemaining > 0;
  const paidDepleted = Boolean(params.quota?.paidCreditDepleted);

  const enabled = (opt.aiProviders || []).filter((p) => p.isEnabled);
  const list: AiProvider[] = enabled.length > 0 ? [...enabled] : [{ ...DEFAULT_GEMINI_PROVIDER }];

  if (params.needsGoogleSearch && !list.some((p) => p.type === "gemini")) {
    list.unshift({ ...DEFAULT_GEMINI_PROVIDER });
  }

  const isCustomPaidKey = (p: AiProvider) => Boolean(p.apiKey && p.apiKey.trim().length > 0);
  const isFreeProvider = (p: AiProvider) =>
    Boolean(
      p.isFree ||
        (p.type === "gemini" && !isCustomPaidKey(p)) ||
        p.type === "groq" ||
        p.models?.some((m) => m.includes(":free"))
    );

  const sorted = [...list].sort((a, b) => {
    // Grounding always needs Gemini first
    if (params.needsGoogleSearch) {
      if (a.type === "gemini" && b.type !== "gemini") return -1;
      if (a.type !== "gemini" && b.type === "gemini") return 1;
    }

    // If built-in Gemini credit is depleted and another provider has a custom key or is Groq/OpenRouter free, prefer non-depleted first for non-search calls
    if (paidDepleted && !params.needsGoogleSearch) {
      const aBuiltInGemini = a.id === "gemini-default" && !isCustomPaidKey(a);
      const bBuiltInGemini = b.id === "gemini-default" && !isCustomPaidKey(b);
      if (aBuiltInGemini && !bBuiltInGemini && (isFreeProvider(b) || isCustomPaidKey(b))) return 1;
      if (bBuiltInGemini && !aBuiltInGemini && (isFreeProvider(a) || isCustomPaidKey(a))) return -1;
    }

    // Utilize free daily limits before paid providers whenever preferFreeDailyLimit is enabled and free quota remains
    if (opt.preferFreeDailyLimit !== false && hasFreeDaily) {
      const aFree = isFreeProvider(a);
      const bFree = isFreeProvider(b);
      if (aFree && !bFree) return -1;
      if (!aFree && bFree) return 1;
    }

    // Respect user's activeProviderId if equal free/paid tier, then priority descending
    if (opt.activeProviderId) {
      if (a.id === opt.activeProviderId && b.id !== opt.activeProviderId) return -1;
      if (b.id === opt.activeProviderId && a.id !== opt.activeProviderId) return 1;
    }

    return (b.priority || 0) - (a.priority || 0);
  });

  if (!opt.fallbackToNextProvider && sorted.length > 0) {
    return [sorted[0]];
  }
  return sorted;
}

/**
 * Strips heavy HTML markup, inline styles, JSON-LD scripts, and boilerplate footers
 * so utility & audit prompts only pay for clean readable prose.
 */
export function stripHtmlForPrompt(rawHtmlOrText: string, maxChars = 2200): string {
  if (!rawHtmlOrText || typeof rawHtmlOrText !== "string") return "";

  const cleaned = rawHtmlOrText
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<nav\b[^>]*class=["'][^"']*lesson-navigation[^"']*["'][^>]*>[\s\S]*?<\/nav>/gi, " ")
    .replace(/<div\b[^>]*class=["'][^"']*lesson-navigation[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, " ")
    .replace(/<\/(?:p|div|h[1-6]|li|tr|blockquote|section|article)>/gi, ". ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();

  if (maxChars > 0 && cleaned.length > maxChars) {
    return cleaned.slice(0, maxChars).trim();
  }
  return cleaned;
}

/**
 * Compacts HTML for editorial/SEO rewrites by stripping bulky inline style/class/data attributes
 * while preserving structural tags and verified <a href="..."> links.
 */
export function compactHtmlAttributes(rawHtml: string, maxChars = 16000): string {
  if (!rawHtml || typeof rawHtml !== "string") return "";
  const cleaned = rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/\s+(?:style|class|data-[a-z0-9-]+|aria-[a-z0-9-]+|loading|decoding)=["'][^"']*["']/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  return maxChars > 0 && cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned;
}

export function estimateGenerationUsage(params: {
  optimization?: ApiOptimizationSettings;
  targetWordCount: number;
  evergreenResearch?: boolean;
  extraInputChars?: number;
  hasUrl?: boolean;
  imageCount?: number;
  documentCount?: number;
  quota?: Partial<QuotaSnapshot>;
}): {
  writerModel: string;
  researchModel: string;
  willUseResearchPass: boolean;
  estInputTokens: number;
  estOutputTokens: number;
  estTotalTokens: number;
  listCostUsd: number;
  expectedPaidCostUsd: number;
  coveredByFreeDailyLimit: boolean;
} {
  const opt = mergeOptimizationSettings(params.optimization);
  const taskType: AiTaskType = params.targetWordCount <= 750 ? "article_short" : "article_long";
  const selection = selectModelAndThinking({
    provider: opt.aiProviders?.find((p) => p.id === opt.activeProviderId) || DEFAULT_GEMINI_PROVIDER,
    optimization: opt,
    taskType,
    targetWordCount: params.targetWordCount,
    quota: params.quota,
  });

  const willUseResearchPass = Boolean(params.evergreenResearch && opt.level !== "cost");
  const researchTokens = willUseResearchPass ? 1600 : 0;
  const extraTokens = Math.round((params.extraInputChars || 0) / 4);
  const estInputTokens =
    950 +
    researchTokens +
    extraTokens +
    (params.hasUrl ? 450 : 0) +
    (params.imageCount || 0) * 650 +
    (params.documentCount || 0) * 1400;
  const estOutputTokens = Math.round(params.targetWordCount * 1.4) + 350;
  const estTotalTokens = estInputTokens + estOutputTokens;

  const writerCost = calculateTokenCost({
    model: selection.model,
    promptTokens: estInputTokens,
    candidatesTokens: estOutputTokens,
    billableTier: selection.expectedBillableTier,
  });

  const researchCost = willUseResearchPass
    ? calculateTokenCost({
        model: "gemini-3.1-flash-lite",
        promptTokens: 600,
        candidatesTokens: 900,
        billableTier: selection.expectedBillableTier,
      })
    : { actualCost: 0, listCost: 0 };

  return {
    writerModel: selection.model,
    researchModel: "gemini-3.1-flash-lite",
    willUseResearchPass,
    estInputTokens,
    estOutputTokens,
    estTotalTokens,
    listCostUsd: Number((writerCost.listCost + researchCost.listCost).toFixed(5)),
    expectedPaidCostUsd: Number((writerCost.actualCost + researchCost.actualCost).toFixed(5)),
    coveredByFreeDailyLimit: selection.expectedBillableTier === "free_daily",
  };
}
