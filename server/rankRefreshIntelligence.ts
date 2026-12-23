import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  GscCachedPageRow,
  GscPageQueryItem,
  RankRefreshFullRewriteOutput,
  RankRefreshLinkWarning,
  RankRefreshOpportunity,
  RankRefreshSectionPatchOutput,
  RankRefreshStageAAudit,
  RefreshEditMode,
  RefreshSnapshot,
  SyncedWpContentItem,
  WpEndpointBase,
  WPSite,
} from "../src/types";
import {
  calculateTokenCost,
  compactHtmlAttributes,
  stripHtmlForPrompt,
} from "../src/lib/aiOptimization";
import {
  mergeSectionPatchIntoHtml,
  preserveShortcodesInHtml,
} from "../src/lib/rankRefreshEngine";
import { assertSafeWpBaseUrl } from "./publishedCatalog";
import { assertSafeExternalUrl, buildWpAuthHeaders } from "./seoOperations";
import { decodeWpEntities } from "./wpPublishHelper";
import { getQuotaStatus, markServerCreditDepleted, recordServerAiUsage } from "./aiUsageLedger";
import { generateContentWithWaterfall, resolveGeminiKeyConfig } from "./geminiWaterfall";

// =========================================================================
// Static System Instructions (zero dynamic vars for Gemini implicit caching)
// =========================================================================

const EDITORIAL_REFRESH_AUDIT_SYSTEM_INSTRUCTION = `You are a senior Kenyan education SEO editor and technical search strategist specializing in Teacher.co.ke, Education.co.ke, Teacher.ac, and CareerMap.co.ke.
Analyze compact page metadata and Google Search Console metrics (never full HTML) and produce a sharp, actionable Search Rank & Refresh Audit plan.

STANDARDS:
- Write for Kenyan teachers, parents, students, TSC/KNEC/KICD/KUCCPS/HELB audiences using Kenyan English, KES currency, and "DD Month YYYY" dates.
- Recommend SECTION_PATCH when existing content is comprehensive (>= 900 words) and already ranks near Page 1 (pos <= 12) so proven body paragraphs remain intact. Recommend FULL_REWRITE for thin (< 900 words), outdated, or deeply buried pages (pos > 12).
- Never invent URLs, circulars, or statistics. For internalLinksToAdd, select ONLY from the verified internal candidate URLs supplied in the prompt (or leave empty if none fit).
- Keep seoTitle <= 60 characters and metaDesc <= 155 characters, front-loading the highest-impression query naturally.
- Return strictly valid JSON matching the schema.`;

const EDITORIAL_SECTION_PATCH_SYSTEM_INSTRUCTION = `You are a senior Kenyan education content updater creating surgical, high-CTR HTML patch blocks to refresh an existing ranking WordPress article without rewriting or breaking its existing body paragraphs or shortcodes.

RULES:
- Output ONLY clean semantic WordPress HTML fragments for 4 targeted blocks:
  1) answerSummaryHtml: A crisp 45-70 word direct-answer summary box (<div style="padding:16px 18px;border-left:4px solid #0284c7;background:#f8fafc;border-radius:10px;margin:18px 0;">...</div>) answering the top search query immediately.
  2) updatedTableOrSectionHtml: An updated 2026/2027 summary table or structured H2/H3 section filling the missing gap identified in the audit (responsive HTML <table> or clean <h2>/<ul>/<p>).
  3) faqBlockHtml: 4-5 concise People-Also-Ask style Q&As using <h2>Frequently Asked Questions</h2> followed by <h3>Question</h3><p>Direct answer</p>.
  4) internalLinksBlockHtml: A short "Related Resources" <h3> + <ul> list linking ONLY to verified internal URLs provided in the prompt (omit if none provided).
- Use Kenyan English, KES currency, and "DD Month YYYY" dates.
- Never fabricate facts, circulars, or external URLs. Never output existing article body paragraphs.
- Return strictly valid JSON matching the schema.`;

const EDITORIAL_FULL_REWRITE_SYSTEM_INSTRUCTION = `You are a senior Kenyan education editor performing a comprehensive in-place SEO & freshness overhaul on a WordPress post, page, or BetterDocs article.

RULES:
- Preserve ALL existing WordPress [shortcodes] verbatim and retain valid existing internal <a href="..."> links.
- Use Kenyan English, KES currency, and "DD Month YYYY" dates (aligned with TSC, KNEC, KICD, KUCCPS, HELB, Ministry of Education).
- Mobile-optimized WordPress HTML: clean <h2>, <h3>, <p> (2-4 sentences max), <ul>/<ol>, responsive <table>, direct-answer opening summary box right after the first paragraph, and 4-5 concise FAQs at the bottom.
- Never include <h1>, <html>, <head>, or <body> tags. Never use em-dashes unnecessarily or fabricate fake numbers/URLs.
- Keep seoTitle <= 60 chars and metaDesc <= 155 chars.
- Return strictly valid JSON matching the schema.`;

// =========================================================================
// Gemini Server Client & Model Routing
// =========================================================================

function assertGeminiKeyConfigured(customApiKey?: string): void {
  if (!resolveGeminiKeyConfig(customApiKey).hasAnyKey) {
    throw new Error("Gemini API key is not configured on the server.");
  }
}

async function generateJsonWithModelChain(params: {
  customPaidApiKey?: string;
  modelChain: string[];
  systemInstruction: string;
  userPrompt: string;
  responseSchema: any;
  taskType: "audit" | "article_short" | "article_long";
  userId?: string;
  hasCustomKey?: boolean;
}): Promise<{
  parsed: any;
  modelUsed: string;
  promptTokens: number;
  candidatesTokens: number;
  estimatedCostUsd: number;
}> {
  const {
    customPaidApiKey,
    modelChain,
    systemInstruction,
    userPrompt,
    responseSchema,
    taskType,
    userId,
    hasCustomKey,
  } = params;

  const quota = getQuotaStatus();
  let effectiveChain = [...modelChain];
  if (quota.paidCreditDepleted && !hasCustomKey && effectiveChain[0] === "gemini-3.8-flash") {
    effectiveChain = effectiveChain.filter((m) => m !== "gemini-3.8-flash");
    if (!effectiveChain.includes("gemini-3.5-flash-lite")) {
      effectiveChain.unshift("gemini-3.5-flash-lite");
    }
  }

  let lastError: any = null;

  for (const candidateModel of effectiveChain) {
    const config: any = {
      systemInstruction,
      responseMimeType: "application/json",
      responseSchema,
    };

    if (candidateModel.startsWith("gemini-4-")) {
      config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    }

    try {
      const { response, keyTier } = await generateContentWithWaterfall({
        model: candidateModel,
        contents: userPrompt,
        config,
        customPaidApiKey,
      });

      const rawText = (response.text || "").trim();
      const parsed = JSON.parse(rawText);
      const promptTokens = Number(response.usageMetadata?.promptTokenCount || 0);
      const candidatesTokens = Number(response.usageMetadata?.candidatesTokenCount || 0);

      const recorded = recordServerAiUsage({
        userId: userId || "system",
        model: candidateModel,
        taskType,
        source: "seo_ops",
        promptTokens,
        candidatesTokens,
        hasCustomKey,
        apiKeyTier: keyTier,
      });

      const costCalc = calculateTokenCost({
        model: candidateModel,
        promptTokens,
        candidatesTokens,
        billableTier: recorded.billableTier,
      });

      return {
        parsed,
        modelUsed: candidateModel,
        promptTokens,
        candidatesTokens,
        estimatedCostUsd: costCalc.listCost,
      };
    } catch (err: any) {
      lastError = err;
      const msg = String(err?.message || "").toLowerCase();
      const isCreditError =
        msg.includes("402") || msg.includes("prepayment credits") || msg.includes("quota");
      const isFallbackable =
        isCreditError ||
        msg.includes("404") ||
        msg.includes("not found") ||
        msg.includes("not_found") ||
        msg.includes("429") ||
        msg.includes("resource_exhausted") ||
        msg.includes("unsupported");

      if (msg.includes("402") || msg.includes("prepayment credits")) {
        markServerCreditDepleted();
      }
      if (!isFallbackable) {
        throw err;
      }
      console.warn(
        `[RankRefresh] Model "${candidateModel}" failed (${err?.message || err}), trying next fallback...`
      );
    }
  }

  throw lastError || new Error("All Gemini models failed for Rank & Refresh request.");
}

// =========================================================================
// 1. Multi-Endpoint WordPress Sync (posts, pages, docs)
// =========================================================================

function extractCompactWpMetadata(
  rawPost: any,
  endpointBase: WpEndpointBase
): SyncedWpContentItem {
  const html = String(rawPost?.content?.rendered || rawPost?.content?.raw || "");
  const titleHtml = String(rawPost?.title?.rendered || rawPost?.title?.raw || "");
  const excerptHtml = String(rawPost?.excerpt?.rendered || rawPost?.excerpt?.raw || "");

  const title = decodeWpEntities(stripHtmlForPrompt(titleHtml, 300)) || `Untitled #${rawPost?.id}`;
  const excerpt = decodeWpEntities(stripHtmlForPrompt(excerptHtml, 400));

  const plainText = stripHtmlForPrompt(html, 0);
  const words = plainText ? plainText.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;
  const first200Words = words.slice(0, 200).join(" ");

  // Extract H2 / H3 headings outline
  const headingsOutline: string[] = [];
  const headingRegex = /<h[23][^>]*>([\s\S]*?)<\/h[23]>/gi;
  let hm: RegExpExecArray | null;
  while ((hm = headingRegex.exec(html)) !== null && headingsOutline.length < 24) {
    const cleanH = decodeWpEntities(stripHtmlForPrompt(hm[1], 140));
    if (cleanH) headingsOutline.push(cleanH);
  }

  // Extract WP shortcodes e.g. [betterdocs_toc], [download id="123"]
  const shortcodeSet = new Set<string>();
  const scRegex = /\[[a-zA-Z][a-zA-Z0-9_-]{1,40}(?:\s+[^\]]{1,120})?\]/g;
  let scm: RegExpExecArray | null;
  while ((scm = scRegex.exec(html)) !== null && shortcodeSet.size < 20) {
    shortcodeSet.add(scm[0]);
  }

  // Count internal links
  let internalLinkCount = 0;
  try {
    const postLink = String(rawPost?.link || "");
    const host = postLink ? new URL(postLink).hostname.replace(/^www\./i, "").toLowerCase() : "";
    const hrefRegex = /<a\b[^>]*href=["']([^"']+)["']/gi;
    let lm: RegExpExecArray | null;
    while ((lm = hrefRegex.exec(html)) !== null) {
      const href = lm[1].trim();
      if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) {
        continue;
      }
      if (href.startsWith("/") || (host && href.toLowerCase().includes(host))) {
        internalLinkCount++;
      }
    }
  } catch {
    // Ignore URL parse error
  }

  const postType: "post" | "page" | "doc" =
    endpointBase === "pages" ? "page" : endpointBase === "docs" ? "doc" : "post";

  return {
    wpPostId: String(rawPost?.id || ""),
    endpointBase,
    postType,
    slug: String(rawPost?.slug || ""),
    link: String(rawPost?.link || ""),
    status: String(rawPost?.status || "publish"),
    date: String(rawPost?.date_gmt || rawPost?.date || ""),
    modified: String(rawPost?.modified_gmt || rawPost?.modified || rawPost?.date || ""),
    title,
    excerpt,
    wordCount,
    headingsOutline,
    first200Words,
    shortcodes: Array.from(shortcodeSet),
    internalLinkCount,
  };
}

export async function syncWpSiteForRefresh(params: {
  wpSite: WPSite;
  maxPerType?: number;
}): Promise<{
  items: SyncedWpContentItem[];
  counts: { posts: number; pages: number; docs: number };
  skippedEndpoints: string[];
}> {
  const cleanUrl = assertSafeWpBaseUrl(params.wpSite.wpUrl);
  const headers = buildWpAuthHeaders(params.wpSite);
  const maxPerType = Math.max(20, Math.min(500, Number(params.maxPerType || 300)));

  const endpoints: WpEndpointBase[] = ["posts", "pages", "docs"];
  const items: SyncedWpContentItem[] = [];
  const counts = { posts: 0, pages: 0, docs: 0 };
  const skippedEndpoints: string[] = [];

  for (const ep of endpoints) {
    let page = 1;
    let totalPages = 1;
    let fetchedForEp = 0;

    while (page <= totalPages && fetchedForEp < maxPerType) {
      const perPage = Math.min(100, maxPerType - fetchedForEp);
      const urlWithFields = `${cleanUrl}/wp-json/wp/v2/${ep}?status=publish&per_page=${perPage}&page=${page}&_fields=id,slug,link,status,date,date_gmt,modified,modified_gmt,title,excerpt,content`;
      const urlNoFields = `${cleanUrl}/wp-json/wp/v2/${ep}?per_page=${perPage}&page=${page}`;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);
      let res: Response;
      try {
        res = await fetch(urlWithFields, { headers, signal: controller.signal });
        if (!res.ok && (res.status === 403 || res.status === 401 || res.status === 400 || res.status === 500)) {
          res = await fetch(urlNoFields, { headers, signal: controller.signal });
        }
        if (!res.ok && (res.status === 403 || res.status === 401)) {
          // Retry unauthenticated read access
          res = await fetch(urlNoFields, { signal: controller.signal });
        }
      } catch {
        clearTimeout(timeoutId);
        skippedEndpoints.push(`${ep} (unreachable)`);
        break;
      }
      clearTimeout(timeoutId);

      if (res.status === 404) {
        skippedEndpoints.push(`${ep} (HTTP 404)`);
        break;
      }

      if (!res.ok) {
        if (page === 1) {
          skippedEndpoints.push(`${ep} (HTTP ${res.status})`);
          break;
        }
        break;
      }

      const hdrTotalPages = Number(res.headers.get("X-WP-TotalPages") || "1");
      if (Number.isFinite(hdrTotalPages) && hdrTotalPages >= 1) {
        totalPages = hdrTotalPages;
      }

      const batch = (await res.json().catch(() => [])) as any[];
      if (!Array.isArray(batch) || batch.length === 0) break;

      for (const raw of batch) {
        if (!raw?.id || !raw?.link) continue;
        const parsed = extractCompactWpMetadata(raw, ep);
        items.push(parsed);
        counts[ep] += 1;
        fetchedForEp += 1;
      }

      if (batch.length < perPage) break;
      page += 1;
    }
  }

  return { items, counts, skippedEndpoints };
}

// =========================================================================
// 2. Google Search Console Search Analytics (page x query, 28d / 90d)
// =========================================================================

function formatGscDate(d: Date): string {
  return d.toISOString().split("T")[0];
}

export async function fetchGscPageQueryData(params: {
  accessToken: string;
  siteUrl: string;
  periodDays: 28 | 90;
}): Promise<{
  propertyUrl: string;
  periodDays: 28 | 90;
  totalClicks: number;
  totalImpressions: number;
  pages: GscCachedPageRow[];
  rowsScanned: number;
}> {
  const token = String(params.accessToken || "").trim();
  if (!token) {
    throw new Error("Missing Google Search Console OAuth access token.");
  }

  const periodDays: 28 | 90 = params.periodDays === 90 ? 90 : 28;
  const endDate = new Date();
  endDate.setDate(endDate.getDate() - 2); // GSC reporting lag
  const startDate = new Date(endDate);
  startDate.setDate(startDate.getDate() - periodDays + 1);

  const parsedSite = assertSafeExternalUrl(params.siteUrl);
  const cleanHost = parsedSite.hostname.replace(/^www\./i, "");
  const siteCandidates = Array.from(
    new Set([
      `${parsedSite.origin}/`,
      `sc-domain:${cleanHost}`,
      `https://${cleanHost}/`,
      `https://www.${cleanHost}/`,
    ])
  );

  const queryGsc = async (propertyUrl: string, startRow: number) => {
    const res = await fetch(
      `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(
        propertyUrl
      )}/searchAnalytics/query`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          startDate: formatGscDate(startDate),
          endDate: formatGscDate(endDate),
          dimensions: ["page", "query"],
          rowLimit: 25000,
          startRow,
        }),
      }
    );
    const data: any = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  };

  let activeProperty = siteCandidates[0];
  let firstPageRes = await queryGsc(activeProperty, 0);

  if (!firstPageRes.ok && (firstPageRes.status === 403 || firstPageRes.status === 404)) {
    for (const altProp of siteCandidates.slice(1)) {
      const attempt = await queryGsc(altProp, 0);
      if (attempt.ok) {
        activeProperty = altProp;
        firstPageRes = attempt;
        break;
      }
    }
  }

  if (!firstPageRes.ok) {
    throw new Error(
      firstPageRes.data?.error?.message ||
        `Google Search Console API returned HTTP ${firstPageRes.status}. Ensure this Google account has verified access to ${cleanHost}.`
    );
  }

  const allRows: any[] = [...(firstPageRes.data?.rows || [])];
  let startRow = 25000;
  let pageCount = 1;
  // Paginate up to 4 pages (100,000 rows) when results saturate 25,000 rows
  while ((allRows.length === pageCount * 25000) && pageCount < 4) {
    const nextRes = await queryGsc(activeProperty, startRow);
    if (!nextRes.ok || !Array.isArray(nextRes.data?.rows) || nextRes.data.rows.length === 0) {
      break;
    }
    allRows.push(...nextRes.data.rows);
    startRow += 25000;
    pageCount += 1;
  }

  const byPage = new Map<
    string,
    {
      page: string;
      clicks: number;
      impressions: number;
      weightedPosSum: number;
      queries: GscPageQueryItem[];
    }
  >();

  let totalClicks = 0;
  let totalImpressions = 0;

  for (const row of allRows) {
    const page = String(row?.keys?.[0] || "").trim();
    const query = String(row?.keys?.[1] || "").trim();
    if (!page) continue;

    const clicks = Number(row?.clicks || 0);
    const impressions = Number(row?.impressions || 0);
    const ctr = Number(row?.ctr || 0);
    const position = Number(row?.position || 0);

    totalClicks += clicks;
    totalImpressions += impressions;

    const existing = byPage.get(page) || {
      page,
      clicks: 0,
      impressions: 0,
      weightedPosSum: 0,
      queries: [],
    };
    existing.clicks += clicks;
    existing.impressions += impressions;
    existing.weightedPosSum += position * Math.max(1, impressions);
    if (query) {
      existing.queries.push({
        query,
        clicks,
        impressions,
        ctr: Number(ctr.toFixed(4)),
        position: Number(position.toFixed(1)),
      });
    }
    byPage.set(page, existing);
  }

  const pages: GscCachedPageRow[] = Array.from(byPage.values())
    .map((entry) => {
      const imp = Math.max(0, Math.round(entry.impressions));
      const clk = Math.max(0, Math.round(entry.clicks));
      const position =
        imp > 0 ? Number((entry.weightedPosSum / imp).toFixed(1)) : 25;
      const ctr = imp > 0 ? Number((clk / imp).toFixed(4)) : 0;
      return {
        page: entry.page,
        clicks: clk,
        impressions: imp,
        ctr,
        position,
        topQueries: entry.queries
          .sort((a, b) => b.impressions - a.impressions)
          .slice(0, 6),
      };
    })
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 1500);

  return {
    propertyUrl: activeProperty,
    periodDays,
    totalClicks: Math.round(totalClicks),
    totalImpressions: Math.round(totalImpressions),
    pages,
    rowsScanned: allRows.length,
  };
}

// =========================================================================
// 3. Stage A Audit (gemini-3.5-flash-lite, compact metadata ONLY)
// =========================================================================

export async function runRankRefreshStageAAudit(params: {
  opportunity: RankRefreshOpportunity;
  factSheet?: string;
  siteInternalCandidates?: Array<{ title: string; url: string }>;
  customGeminiApiKey?: string;
  userId?: string;
}): Promise<RankRefreshStageAAudit> {
  const { opportunity, factSheet, siteInternalCandidates = [], customGeminiApiKey, userId } = params;
  assertGeminiKeyConfigured(customGeminiApiKey);

  // Send compact metadata only — NO raw HTML!
  const compactPayload = {
    siteName: opportunity.siteName,
    postType: opportunity.postType,
    currentTitle: opportunity.title,
    currentUrl: opportunity.url,
    wordCount: opportunity.wordCount,
    daysSinceModified: opportunity.daysSinceModified,
    recommendedEditMode: opportunity.editMode,
    gscMetrics: {
      position: opportunity.position,
      impressions: opportunity.impressions,
      clicks: opportunity.clicks,
      ctrPct: Number((opportunity.ctr * 100).toFixed(2)),
      estClickUplift: opportunity.estClickUplift,
    },
    headingsOutline: opportunity.headingsOutline.slice(0, 16),
    first200Words: opportunity.first200Words,
    topQueries: opportunity.topQueries.slice(0, 5),
    cannibalizationPeers: opportunity.cannibalizationPeers.slice(0, 4),
    verifiedInternalLinkPool: siteInternalCandidates.slice(0, 15),
    customFactSheet: factSheet ? String(factSheet).slice(0, 2500) : undefined,
  };

  const userPrompt = `Audit this page for Rank & Refresh optimization:\n${JSON.stringify(
    compactPayload,
    null,
    2
  )}`;

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      seoTitle: { type: Type.STRING },
      metaDesc: { type: Type.STRING },
      difficulty: { type: Type.STRING, enum: ["Easy", "Medium", "Hard"] },
      editMode: { type: Type.STRING, enum: ["SECTION_PATCH", "FULL_REWRITE"] },
      targetKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
      summaryOfChanges: { type: Type.ARRAY, items: { type: Type.STRING } },
      missingSections: { type: Type.ARRAY, items: { type: Type.STRING } },
      internalLinksToAdd: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            anchorText: { type: Type.STRING },
            targetUrl: { type: Type.STRING },
            reason: { type: Type.STRING },
          },
          required: ["anchorText", "targetUrl", "reason"],
        },
      },
    },
    required: [
      "seoTitle",
      "metaDesc",
      "difficulty",
      "editMode",
      "targetKeywords",
      "summaryOfChanges",
      "missingSections",
      "internalLinksToAdd",
    ],
  };

  const result = await generateJsonWithModelChain({
    customPaidApiKey: customGeminiApiKey,
    modelChain: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-4-hydrogen"],
    systemInstruction: EDITORIAL_REFRESH_AUDIT_SYSTEM_INSTRUCTION,
    userPrompt,
    responseSchema,
    taskType: "audit",
    userId,
    hasCustomKey: Boolean(customGeminiApiKey),
  });

  const p = result.parsed || {};
  const validPoolUrls = new Set(siteInternalCandidates.map((c) => c.url.trim()));
  const filteredInternalLinks = Array.isArray(p.internalLinksToAdd)
    ? p.internalLinksToAdd.filter(
        (lnk: any) =>
          typeof lnk?.targetUrl === "string" &&
          (validPoolUrls.size === 0 || validPoolUrls.has(lnk.targetUrl.trim()))
      )
    : [];

  return {
    seoTitle: String(p.seoTitle || opportunity.title).slice(0, 70),
    metaDesc: String(p.metaDesc || opportunity.excerpt).slice(0, 165),
    difficulty:
      p.difficulty === "Easy" || p.difficulty === "Medium" || p.difficulty === "Hard"
        ? p.difficulty
        : opportunity.difficultyTier,
    editMode:
      p.editMode === "SECTION_PATCH" || p.editMode === "FULL_REWRITE"
        ? p.editMode
        : opportunity.editMode,
    targetKeywords: Array.isArray(p.targetKeywords) ? p.targetKeywords.slice(0, 8) : [],
    summaryOfChanges: Array.isArray(p.summaryOfChanges) ? p.summaryOfChanges.slice(0, 6) : [],
    missingSections: Array.isArray(p.missingSections) ? p.missingSections.slice(0, 6) : [],
    internalLinksToAdd: filteredInternalLinks.slice(0, 5),
    modelUsed: result.modelUsed,
    promptTokens: result.promptTokens,
    candidatesTokens: result.candidatesTokens,
    estimatedCostUsd: result.estimatedCostUsd,
  };
}

// =========================================================================
// 4. Stage B Generation (SECTION_PATCH -> 3.5-flash-lite, FULL_REWRITE -> 3.8-flash)
// =========================================================================

async function fetchLiveWpPostRaw(params: {
  wpSite: WPSite;
  wpPostId: string;
  endpointBase: WpEndpointBase;
}): Promise<{
  title: string;
  excerpt: string;
  content: string;
  slug: string;
  status: string;
  shortcodes: string[];
}> {
  const cleanUrl = assertSafeWpBaseUrl(params.wpSite.wpUrl);
  const headers = buildWpAuthHeaders(params.wpSite);
  const ep = params.endpointBase;
  const postId = String(params.wpPostId).trim();

  if (!postId || !/^\d+$/.test(postId)) {
    throw new Error(`Invalid numeric WordPress ID "${postId}" for in-place fetch.`);
  }

  let res = await fetch(`${cleanUrl}/wp-json/wp/v2/${ep}/${postId}?context=edit`, { headers });
  if (!res.ok) {
    res = await fetch(`${cleanUrl}/wp-json/wp/v2/${ep}/${postId}`, { headers });
  }
  if (!res.ok) {
    const err: any = await res.json().catch(() => ({}));
    throw new Error(
      err?.message || `Could not fetch live WordPress ${ep}/${postId} (HTTP ${res.status}).`
    );
  }

  const data: any = await res.json();
  const content = String(data?.content?.raw ?? data?.content?.rendered ?? "");
  const title = decodeWpEntities(
    String(data?.title?.raw ?? stripHtmlForPrompt(data?.title?.rendered || "", 300))
  );
  const excerpt = decodeWpEntities(
    String(data?.excerpt?.raw ?? stripHtmlForPrompt(data?.excerpt?.rendered || "", 1200))
  );

  const shortcodeSet = new Set<string>();
  const scRegex = /\[[a-zA-Z][a-zA-Z0-9_-]{1,40}(?:\s+[^\]]{1,120})?\]/g;
  let m: RegExpExecArray | null;
  while ((m = scRegex.exec(content)) !== null && shortcodeSet.size < 25) {
    shortcodeSet.add(m[0]);
  }

  return {
    title,
    excerpt,
    content,
    slug: String(data?.slug || ""),
    status: String(data?.status || "publish"),
    shortcodes: Array.from(shortcodeSet),
  };
}

export async function runRankRefreshStageBGenerate(params: {
  wpSite: WPSite;
  opportunity: RankRefreshOpportunity;
  audit?: RankRefreshStageAAudit;
  factSheet?: string;
  editModeOverride?: RefreshEditMode;
  customGeminiApiKey?: string;
  userId?: string;
}): Promise<{
  editMode: RefreshEditMode;
  modelUsed: string;
  promptTokens: number;
  candidatesTokens: number;
  estimatedCostUsd: number;
  seoTitle: string;
  metaDesc: string;
  finalTitle: string;
  finalHtml: string;
  sectionPatch?: RankRefreshSectionPatchOutput;
  fullRewrite?: RankRefreshFullRewriteOutput;
}> {
  const { wpSite, opportunity, audit, factSheet, editModeOverride, customGeminiApiKey, userId } =
    params;

  if (!opportunity.wpPostId) {
    throw new Error("Cannot generate update without a matched WordPress post/page/doc ID.");
  }

  const livePost = await fetchLiveWpPostRaw({
    wpSite,
    wpPostId: opportunity.wpPostId,
    endpointBase: opportunity.endpointBase,
  });

  const effectiveEditMode: RefreshEditMode =
    editModeOverride || audit?.editMode || opportunity.editMode;

  assertGeminiKeyConfigured(customGeminiApiKey);

  if (effectiveEditMode === "SECTION_PATCH") {
    const patchPrompt = `Generate surgical SECTION_PATCH HTML blocks for this ranking WordPress ${opportunity.postType}.
Do NOT rewrite existing body paragraphs; only return the 4 targeted patch blocks + SEO metadata.

CONTEXT:
${JSON.stringify(
  {
    siteName: opportunity.siteName,
    url: opportunity.url,
    currentTitle: livePost.title || opportunity.title,
    existingHeadings: opportunity.headingsOutline.slice(0, 16),
    openingExcerpt: opportunity.first200Words,
    topQueries: opportunity.topQueries.slice(0, 5),
    auditPlan: audit
      ? {
          seoTitle: audit.seoTitle,
          metaDesc: audit.metaDesc,
          targetKeywords: audit.targetKeywords,
          summaryOfChanges: audit.summaryOfChanges,
          missingSections: audit.missingSections,
          internalLinksToAdd: audit.internalLinksToAdd,
        }
      : undefined,
    verifiedFactSheet: factSheet ? String(factSheet).slice(0, 3500) : undefined,
  },
  null,
  2
)}`;

    const patchSchema = {
      type: Type.OBJECT,
      properties: {
        seoTitle: { type: Type.STRING },
        metaDesc: { type: Type.STRING },
        answerSummaryHtml: { type: Type.STRING },
        updatedTableOrSectionHtml: { type: Type.STRING },
        faqBlockHtml: { type: Type.STRING },
        internalLinksBlockHtml: { type: Type.STRING },
        patchNotes: { type: Type.STRING },
      },
      required: [
        "seoTitle",
        "metaDesc",
        "answerSummaryHtml",
        "updatedTableOrSectionHtml",
        "faqBlockHtml",
        "internalLinksBlockHtml",
        "patchNotes",
      ],
    };

    const res = await generateJsonWithModelChain({
      customPaidApiKey: customGeminiApiKey,
      modelChain: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-4-hydrogen"],
      systemInstruction: EDITORIAL_SECTION_PATCH_SYSTEM_INSTRUCTION,
      userPrompt: patchPrompt,
      responseSchema: patchSchema,
      taskType: "article_short",
      userId,
      hasCustomKey: Boolean(customGeminiApiKey),
    });

    const sectionPatch: RankRefreshSectionPatchOutput = {
      seoTitle: String(res.parsed?.seoTitle || audit?.seoTitle || livePost.title).slice(0, 70),
      metaDesc: String(res.parsed?.metaDesc || audit?.metaDesc || livePost.excerpt).slice(0, 165),
      answerSummaryHtml: String(res.parsed?.answerSummaryHtml || ""),
      updatedTableOrSectionHtml: String(res.parsed?.updatedTableOrSectionHtml || ""),
      faqBlockHtml: String(res.parsed?.faqBlockHtml || ""),
      internalLinksBlockHtml: String(res.parsed?.internalLinksBlockHtml || ""),
      patchNotes: String(res.parsed?.patchNotes || "Applied targeted answer box, updated section, FAQs, and internal links."),
    };

    const mergedHtml = mergeSectionPatchIntoHtml(livePost.content, sectionPatch);

    return {
      editMode: "SECTION_PATCH",
      modelUsed: res.modelUsed,
      promptTokens: res.promptTokens,
      candidatesTokens: res.candidatesTokens,
      estimatedCostUsd: res.estimatedCostUsd,
      seoTitle: sectionPatch.seoTitle,
      metaDesc: sectionPatch.metaDesc,
      finalTitle: livePost.title || opportunity.title,
      finalHtml: mergedHtml,
      sectionPatch,
    };
  }

  // FULL_REWRITE -> gemini-3.8-flash (fallback gemini-3.5-flash-lite)
  const compactExistingHtml = compactHtmlAttributes(livePost.content, 16000);
  const rewritePrompt = `Perform a complete, high-authority in-place FULL_REWRITE of this WordPress ${opportunity.postType} for ${opportunity.siteName}.

PAGE METADATA & TARGETS:
${JSON.stringify(
  {
    url: opportunity.url,
    currentTitle: livePost.title || opportunity.title,
    preservedShortcodesMustKeepVerbatim: livePost.shortcodes,
    topQueries: opportunity.topQueries.slice(0, 6),
    cannibalizationPeers: opportunity.cannibalizationPeers.slice(0, 3),
    auditPlan: audit
      ? {
          seoTitle: audit.seoTitle,
          metaDesc: audit.metaDesc,
          targetKeywords: audit.targetKeywords,
          summaryOfChanges: audit.summaryOfChanges,
          missingSections: audit.missingSections,
          internalLinksToAdd: audit.internalLinksToAdd,
        }
      : undefined,
    verifiedFactSheet: factSheet ? String(factSheet).slice(0, 4000) : undefined,
  },
  null,
  2
)}

EXISTING HTML TO UPGRADE:
${compactExistingHtml}`;

  const rewriteSchema = {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      seoTitle: { type: Type.STRING },
      metaDesc: { type: Type.STRING },
      contentHtml: { type: Type.STRING },
      faqs: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            question: { type: Type.STRING },
            answer: { type: Type.STRING },
          },
          required: ["question", "answer"],
        },
      },
      changesSummary: { type: Type.STRING },
    },
    required: ["title", "seoTitle", "metaDesc", "contentHtml", "faqs", "changesSummary"],
  };

  const res = await generateJsonWithModelChain({
    customPaidApiKey: customGeminiApiKey,
    modelChain: ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-4-hydrogen"],
    systemInstruction: EDITORIAL_FULL_REWRITE_SYSTEM_INSTRUCTION,
    userPrompt: rewritePrompt,
    responseSchema: rewriteSchema,
    taskType: "article_long",
    userId,
    hasCustomKey: Boolean(customGeminiApiKey),
  });

  const p = res.parsed || {};
  const preserved = preserveShortcodesInHtml(String(p.contentHtml || ""), livePost.shortcodes);

  const fullRewrite: RankRefreshFullRewriteOutput = {
    title: String(p.title || livePost.title || opportunity.title),
    seoTitle: String(p.seoTitle || audit?.seoTitle || p.title || livePost.title).slice(0, 70),
    metaDesc: String(p.metaDesc || audit?.metaDesc || livePost.excerpt).slice(0, 165),
    contentHtml: preserved.html,
    faqs: Array.isArray(p.faqs) ? p.faqs.slice(0, 6) : [],
    changesSummary:
      String(p.changesSummary || "Complete content, table, and FAQ refresh.") +
      (preserved.restoredShortcodes.length > 0
        ? ` Preserved ${preserved.restoredShortcodes.length} shortcode(s).`
        : ""),
  };

  return {
    editMode: "FULL_REWRITE",
    modelUsed: res.modelUsed,
    promptTokens: res.promptTokens,
    candidatesTokens: res.candidatesTokens,
    estimatedCostUsd: res.estimatedCostUsd,
    seoTitle: fullRewrite.seoTitle,
    metaDesc: fullRewrite.metaDesc,
    finalTitle: fullRewrite.title,
    finalHtml: fullRewrite.contentHtml,
    fullRewrite,
  };
}

// =========================================================================
// 5. Non-Blocking Internal Link Health Check + In-Place WP Update + Snapshot
// =========================================================================

async function checkInternalLinksNonBlocking(
  htmlContent: string,
  siteUrl: string
): Promise<RankRefreshLinkWarning[]> {
  const warnings: RankRefreshLinkWarning[] = [];
  let siteHost = "";
  try {
    siteHost = new URL(siteUrl).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return warnings;
  }

  const hrefs = new Set<string>();
  const regex = /<a\b[^>]*href=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(htmlContent)) !== null && hrefs.size < 12) {
    const raw = m[1].trim();
    if (!raw || raw.startsWith("#") || raw.startsWith("mailto:") || raw.startsWith("tel:")) continue;
    try {
      const resolved = raw.startsWith("/") ? new URL(raw, siteUrl) : new URL(raw);
      if (resolved.hostname.replace(/^www\./i, "").toLowerCase() === siteHost) {
        hrefs.add(resolved.toString());
      }
    } catch {
      warnings.push({ href: raw, detail: "Malformed internal link URL." });
    }
  }

  await Promise.all(
    Array.from(hrefs).map(async (href) => {
      try {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 5000);
        const res = await fetch(href, {
          method: "HEAD",
          redirect: "follow",
          signal: controller.signal,
        });
        clearTimeout(tid);
        if (res.status === 404 || res.status >= 500) {
          warnings.push({
            href,
            statusCode: res.status,
            detail: `Link returned HTTP ${res.status} (may be scheduled/draft or firewall-protected; post update itself succeeded).`,
          });
        }
      } catch (err: any) {
        warnings.push({
          href,
          detail: `Link check timed out or blocked (${err?.message || "network error"}).`,
        });
      }
    })
  );

  return warnings;
}

export async function applyInPlaceRefreshUpdate(params: {
  wpSite: WPSite;
  wpPostId: string;
  endpointBase: WpEndpointBase;
  title: string;
  seoTitle?: string;
  metaDesc?: string;
  content: string;
  batchId: string;
  userId: string;
  siteId: string;
}): Promise<{
  snapshot: RefreshSnapshot;
  wpUpdateResult: {
    ok: boolean;
    statusCode: number;
    updatedUrl: string;
    modifiedGmt?: string;
    appliedAt: number;
  };
  linkWarnings: RankRefreshLinkWarning[];
}> {
  const { wpSite, wpPostId, endpointBase, title, seoTitle, metaDesc, content, batchId, userId, siteId } =
    params;

  const cleanPostId = String(wpPostId || "").trim();
  if (!cleanPostId || !/^\d+$/.test(cleanPostId)) {
    throw new Error(
      `Strict in-place safeguard: numeric wpPostId is required (got "${cleanPostId}"). Creating new posts is prohibited.`
    );
  }
  if (endpointBase !== "posts" && endpointBase !== "pages" && endpointBase !== "docs") {
    throw new Error(`Invalid WordPress endpoint base "${endpointBase}".`);
  }

  const cleanUrl = assertSafeWpBaseUrl(wpSite.wpUrl);
  const headers = buildWpAuthHeaders(wpSite);

  // 1. Capture pre-update snapshot directly from WordPress ?context=edit
  const preRes = await fetch(
    `${cleanUrl}/wp-json/wp/v2/${endpointBase}/${cleanPostId}?context=edit`,
    { headers }
  );
  const preData: any = await preRes.json().catch(() => null);
  if (!preRes.ok || !preData?.id) {
    throw new Error(
      preData?.message ||
        `Failed capturing pre-update snapshot from ${endpointBase}/${cleanPostId} (HTTP ${preRes.status}).`
    );
  }

  const safeBatchId = String(batchId || `batch_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, "_");
  const snapshot: RefreshSnapshot = {
    id: `${safeBatchId}_${cleanPostId}`,
    batchId: safeBatchId,
    userId,
    siteId,
    wpPostId: cleanPostId,
    endpointBase,
    slug: String(preData.slug || ""),
    url: String(preData.link || `${cleanUrl}/?p=${cleanPostId}`),
    title: String(preData?.title?.raw ?? preData?.title?.rendered ?? "").slice(0, 500),
    excerpt: String(preData?.excerpt?.raw ?? preData?.excerpt?.rendered ?? "").slice(0, 4000),
    content: String(preData?.content?.raw ?? preData?.content?.rendered ?? "").slice(0, 900000),
    status: String(preData.status || "publish"),
    capturedAt: Date.now(),
    rolledBackAt: null,
  };

  // 2. Apply strictly in-place PUT update WITHOUT modifying slug
  const targetEndpoint = `${cleanUrl}/wp-json/wp/v2/${endpointBase}/${cleanPostId}`;
  const updatePayload: Record<string, any> = {
    title,
    content,
  };
  if (metaDesc) {
    updatePayload.excerpt = metaDesc;
  }
  if (seoTitle || metaDesc) {
    updatePayload.meta = {
      ...(seoTitle ? { _yoast_wpseo_title: seoTitle, rank_math_title: seoTitle } : {}),
      ...(metaDesc ? { _yoast_wpseo_metadesc: metaDesc, rank_math_description: metaDesc } : {}),
    };
  }

  let putRes = await fetch(targetEndpoint, {
    method: "PUT",
    headers,
    body: JSON.stringify(updatePayload),
  });
  let putData: any = await putRes.json().catch(() => ({}));

  // Strip SEO meta keys if WordPress rejects unregistered meta fields
  if (
    !putRes.ok &&
    updatePayload.meta &&
    (putRes.status === 400 ||
      putRes.status === 403 ||
      String(putData?.message || "").toLowerCase().includes("meta"))
  ) {
    delete updatePayload.meta;
    putRes = await fetch(targetEndpoint, {
      method: "PUT",
      headers,
      body: JSON.stringify(updatePayload),
    });
    putData = await putRes.json().catch(() => ({}));
  }

  if (!putRes.ok) {
    throw new Error(
      putData?.message ||
        `WordPress in-place update failed at ${endpointBase}/${cleanPostId} (HTTP ${putRes.status}).`
    );
  }

  // 3. Separately collect non-blocking internal link warnings so they NEVER overwrite WP update HTTP success
  const linkWarnings = await checkInternalLinksNonBlocking(content, cleanUrl);

  return {
    snapshot,
    wpUpdateResult: {
      ok: true,
      statusCode: putRes.status,
      updatedUrl: String(putData?.link || snapshot.url),
      modifiedGmt: putData?.modified_gmt ? String(putData.modified_gmt) : undefined,
      appliedAt: Date.now(),
    },
    linkWarnings,
  };
}

export async function rollbackRefreshSnapshot(params: {
  wpSite: WPSite;
  snapshot: RefreshSnapshot;
}): Promise<{
  ok: boolean;
  statusCode: number;
  restoredUrl: string;
  rolledBackAt: number;
}> {
  const { wpSite, snapshot } = params;
  const cleanPostId = String(snapshot.wpPostId || "").trim();
  if (!cleanPostId || !/^\d+$/.test(cleanPostId)) {
    throw new Error("Invalid snapshot WordPress post ID.");
  }
  const cleanUrl = assertSafeWpBaseUrl(wpSite.wpUrl);
  const headers = buildWpAuthHeaders(wpSite);

  const res = await fetch(
    `${cleanUrl}/wp-json/wp/v2/${snapshot.endpointBase}/${cleanPostId}`,
    {
      method: "PUT",
      headers,
      body: JSON.stringify({
        title: snapshot.title,
        excerpt: snapshot.excerpt,
        content: snapshot.content,
        status: snapshot.status,
      }),
    }
  );
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      data?.message ||
        `Rollback failed for ${snapshot.endpointBase}/${cleanPostId} (HTTP ${res.status}).`
    );
  }

  return {
    ok: true,
    statusCode: res.status,
    restoredUrl: String(data?.link || snapshot.url),
    rolledBackAt: Date.now(),
  };
}
