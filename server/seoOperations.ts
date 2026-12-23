import net from "net";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  BrokenLinkIssue,
  BrokenLinkPostAudit,
  GscAnalyticsReport,
  GscPageMetric,
  GscQueryMetric,
  IndexNowPingResult,
  PublishedCatalogEntry,
  ReverseInterlinkCandidate,
  SchemaMarkupType,
  SiteBrokenLinkAuditReport,
  WPSite,
} from "../src/types";
import { assertSafeWpBaseUrl, normalizeCatalogHost } from "./publishedCatalog";
import { compactHtmlAttributes } from "../src/lib/aiOptimization";
import { getQuotaStatus, markServerCreditDepleted, recordServerAiUsage } from "./aiUsageLedger";
import { generateContentWithWaterfall, resolveGeminiKeyConfig } from "./geminiWaterfall";

function isBlockedHost(hostname: string): boolean {
  const lower = String(hostname || "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (
    !lower ||
    lower === "localhost" ||
    lower === "0.0.0.0" ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }
  const ipType = net.isIP(lower);
  if (ipType === 4) {
    const parts = lower.split(".").map(Number);
    if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  } else if (ipType === 6) {
    if (
      lower === "::1" ||
      lower.startsWith("fe80:") ||
      lower.startsWith("fc") ||
      lower.startsWith("fd")
    ) {
      return true;
    }
  }
  return false;
}

export function assertSafeExternalUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Invalid URL format.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are permitted.");
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new Error("Private, loopback, or internal hosts are blocked.");
  }
  return parsed;
}

export function buildWpAuthHeaders(wpSite: Pick<WPSite, "username" | "appPassword">) {
  const cleanUser = String(wpSite.username || "").trim();
  const cleanPass = String(wpSite.appPassword || "").trim();
  if (!cleanUser || !cleanPass) {
    throw new Error("WordPress username and Application Password are required.");
  }
  const token = Buffer.from(`${cleanUser}:${cleanPass}`).toString("base64");
  return {
    Authorization: `Basic ${token}`,
    "Content-Type": "application/json",
  };
}

export function buildPrimarySchemaNode(params: {
  schemaType?: SchemaMarkupType | null;
  title: string;
  seoTitle?: string;
  excerpt?: string;
  content?: string;
  focusKeyword?: string | null;
  seoKeywords?: string[];
  publishedUrl?: string | null;
  featuredImageUrl?: string | null;
  publisherName?: string | null;
  siteName?: string | null;
  grade?: string | null;
  resourceCategory?: string | null;
}): Record<string, any> | null {
  const schemaType = params.schemaType;
  if (!schemaType || schemaType === "Article") {
    return null;
  }

  const plainWords = String(params.content || "")
    .replace(/<[^>]+>/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;

  const keywords = Array.from(
    new Set(
      [params.focusKeyword, ...(Array.isArray(params.seoKeywords) ? params.seoKeywords : [])]
        .map((k) => (typeof k === "string" ? k.trim() : ""))
        .filter(Boolean)
    )
  ).join(", ");

  const gradeMatch =
    params.grade ||
    String(params.title || "").match(/\b(?:PP\s*[0-2]|Grade\s*\d{1,2}|Form\s*[1-4])\b/i)?.[0];

  const base: Record<string, any> =
    schemaType === "LearningResource"
      ? {
          "@context": "https://schema.org",
          "@type": "LearningResource",
          name: params.seoTitle || params.title,
          headline: params.seoTitle || params.title,
          description: params.excerpt || "",
          learningResourceType: params.resourceCategory || "Study Notes & Revision Guide",
          inLanguage: "en-KE",
          isAccessibleForFree: true,
          ...(gradeMatch
            ? {
                educationalAlignment: {
                  "@type": "AlignmentObject",
                  alignmentType: "educationalLevel",
                  educationalFramework: "Kenya CBC / 8-4-4 Curriculum",
                  targetName: gradeMatch,
                },
              }
            : {}),
          ...(keywords ? { keywords } : {}),
          ...(plainWords > 0 ? { wordCount: plainWords } : {}),
          author: {
            "@type": "Person",
            name: params.publisherName || "Fred ArapToo",
          },
          provider: {
            "@type": "Organization",
            name: params.siteName || "Teacher.co.ke",
          },
        }
      : {
          "@context": "https://schema.org",
          "@type": "Course",
          name: params.seoTitle || params.title,
          description: params.excerpt || "",
          inLanguage: "en-KE",
          isAccessibleForFree: true,
          ...(keywords ? { keywords } : {}),
          provider: {
            "@type": "Organization",
            name: params.siteName || "Teacher.co.ke",
          },
        };

  if (params.publishedUrl) base.url = params.publishedUrl;
  if (params.featuredImageUrl) base.image = params.featuredImageUrl;

  return base;
}

export async function submitIndexNowAndPingSitemap(params: {
  urls: string[];
  siteUrl: string;
  indexNowKey?: string;
  sitemapUrl?: string;
}): Promise<IndexNowPingResult> {
  const baseUrl = assertSafeWpBaseUrl(params.siteUrl);
  const parsedBase = new URL(baseUrl);
  const host = parsedBase.hostname;

  const validUrls: string[] = [];
  for (const raw of params.urls || []) {
    try {
      const parsed = assertSafeExternalUrl(raw);
      if (parsed.hostname.replace(/^www\./i, "") === host.replace(/^www\./i, "")) {
        validUrls.push(parsed.toString());
      }
    } catch {
      // skip invalid or off-domain URLs
    }
  }

  let indexNowSubmitted = false;
  let indexNowStatus: number | undefined;
  let indexNowMessage: string | undefined;

  const cleanKey = String(params.indexNowKey || "").trim();
  if (cleanKey && validUrls.length > 0) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      const res = await fetch("https://api.indexnow.org/indexnow", {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        signal: controller.signal,
        body: JSON.stringify({
          host,
          key: cleanKey,
          keyLocation: `${parsedBase.origin}/${encodeURIComponent(cleanKey)}.txt`,
          urlList: validUrls.slice(0, 100),
        }),
      });
      clearTimeout(timeout);
      indexNowStatus = res.status;
      indexNowSubmitted = res.ok || res.status === 200 || res.status === 202;
      indexNowMessage = indexNowSubmitted
        ? `Submitted ${validUrls.length} URL(s) to IndexNow (HTTP ${res.status}).`
        : `IndexNow returned HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 120)}`;
    } catch (err: any) {
      indexNowMessage = `IndexNow ping failed: ${err?.message || "network error"}`;
    }
  } else if (!cleanKey) {
    indexNowMessage = "No IndexNow key configured for this site (sitemap checked only).";
  }

  // Check primary sitemap availability so crawlability is confirmed
  let sitemapChecked = false;
  let sitemapStatus: number | undefined;
  const candidateSitemap = params.sitemapUrl?.trim()
    ? assertSafeExternalUrl(params.sitemapUrl.trim()).toString()
    : `${baseUrl}/wp-sitemap.xml`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const smRes = await fetch(candidateSitemap, {
      method: "HEAD",
      signal: controller.signal,
    });
    clearTimeout(timeout);
    sitemapChecked = true;
    sitemapStatus = smRes.status;
    if (smRes.status === 404 && !params.sitemapUrl?.trim()) {
      const altRes = await fetch(`${baseUrl}/sitemap_index.xml`, { method: "HEAD" });
      sitemapStatus = altRes.status;
    }
  } catch {
    sitemapChecked = false;
  }

  return {
    ok: indexNowSubmitted || Boolean(sitemapStatus && sitemapStatus < 400),
    indexNowSubmitted,
    indexNowStatus,
    indexNowMessage,
    sitemapChecked,
    sitemapUrl: candidateSitemap,
    sitemapStatus,
    urlsSubmitted: validUrls,
  };
}

function stripTags(html: string): string {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeSearchTerms(text: string): string[] {
  const stop = new Set([
    "the", "and", "for", "with", "from", "that", "this", "notes", "complete",
    "guide", "kenya", "cbc", "cbe", "download", "free", "term", "2025", "2026", "2027",
  ]);
  return Array.from(
    new Set(
      String(text || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, " ")
        .split(/[\s-]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2 && !stop.has(s))
    )
  );
}

export async function scanReverseInterlinkCandidates(params: {
  wpSite: WPSite;
  targetTitle: string;
  targetUrl: string;
  keywords?: string[];
  maxResults?: number;
}): Promise<ReverseInterlinkCandidate[]> {
  const cleanUrl = assertSafeWpBaseUrl(params.wpSite.wpUrl);
  const headers = buildWpAuthHeaders(params.wpSite);
  const targetTokens = tokenizeSearchTerms(
    `${params.targetTitle} ${(params.keywords || []).join(" ")}`
  );
  const normalizedTargetUrl = params.targetUrl.trim().replace(/\/+$/, "").toLowerCase();

  const restBases = ["posts", "docs"];
  const candidates: ReverseInterlinkCandidate[] = [];

  for (const restBase of restBases) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(
        `${cleanUrl}/wp-json/wp/v2/${restBase}?per_page=40&status=publish`,
        { headers, signal: controller.signal }
      );
      clearTimeout(timeout);
      if (!res.ok) continue;
      const items: any[] = await res.json().catch(() => []);
      if (!Array.isArray(items)) continue;

      for (const item of items) {
        const link = String(item?.link || "").trim();
        const title = stripTags(item?.title?.rendered || "");
        const contentHtml = String(item?.content?.rendered || "");
        if (!link || !title) continue;
        if (link.replace(/\/+$/, "").toLowerCase() === normalizedTargetUrl) continue;
        if (contentHtml.toLowerCase().includes(normalizedTargetUrl)) continue;

        const hay = `${title} ${stripTags(item?.excerpt?.rendered || "")}`.toLowerCase();
        const matched = targetTokens.filter((tok) => hay.includes(tok));
        if (matched.length === 0) continue;

        const score = Math.min(100, Math.round((matched.length / Math.max(1, targetTokens.length)) * 100));
        candidates.push({
          wpPostId: String(item.id),
          restBase,
          title,
          url: link,
          score,
          matchedKeywords: matched.slice(0, 6),
          snippet: stripTags(item?.excerpt?.rendered || "").slice(0, 140),
        });
      }
    } catch {
      // skip unavailable post type
    }
  }

  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, params.maxResults || 8);
}

export async function applyReverseInterlinks(params: {
  wpSite: WPSite;
  targetTitle: string;
  targetUrl: string;
  items: { wpPostId: string; restBase: string }[];
  calloutHeading?: string;
}): Promise<{ updated: number; skipped: number; errors: string[] }> {
  const cleanUrl = assertSafeWpBaseUrl(params.wpSite.wpUrl);
  const safeTarget = assertSafeExternalUrl(params.targetUrl).toString();
  const headers = buildWpAuthHeaders(params.wpSite);
  const heading = (params.calloutHeading || "Recommended Related Resource").trim();

  const escapeAttr = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const blockHtml = `\n\n<div class="eduauto-reverse-link wp-block-interlinks-callout" data-reverse-target="${escapeAttr(safeTarget)}" style="border-left:4px solid #10b981;padding:12px 16px;margin:20px 0;background:rgba(16,185,129,0.06);border-radius:0 12px 12px 0;">\n  <p style="margin:0 0 4px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#047857;">${escapeAttr(heading)}</p>\n  <p style="margin:0;font-size:15px;">👉 <a href="${escapeAttr(safeTarget)}"><strong>${escapeAttr(params.targetTitle)}</strong></a></p>\n</div>`;

  let updated = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const item of params.items || []) {
    const restBase = encodeURIComponent(item.restBase || "posts");
    const postId = encodeURIComponent(String(item.wpPostId));
    try {
      const getRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${restBase}/${postId}?context=edit`, {
        headers,
      });
      if (!getRes.ok) {
        errors.push(`Post ${postId}: HTTP ${getRes.status} fetching source.`);
        continue;
      }
      const postData: any = await getRes.json();
      const rawContent: string = String(
        postData?.content?.raw ?? postData?.content?.rendered ?? ""
      );
      if (rawContent.includes(safeTarget)) {
        skipped++;
        continue;
      }

      // Insert cleanly before any existing JSON-LD script or at end
      const scriptIdx = rawContent.search(/<script[^>]*application\/ld\+json/i);
      const nextContent =
        scriptIdx !== -1
          ? `${rawContent.slice(0, scriptIdx).trimEnd()}${blockHtml}\n\n${rawContent.slice(scriptIdx)}`
          : `${rawContent.trimEnd()}${blockHtml}`;

      const putRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${restBase}/${postId}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ content: nextContent }),
      });
      if (!putRes.ok) {
        const errBody: any = await putRes.json().catch(() => ({}));
        errors.push(`Post ${postId}: ${errBody?.message || `HTTP ${putRes.status}`}`);
        continue;
      }
      updated++;
    } catch (err: any) {
      errors.push(`Post ${postId}: ${err?.message || "Update failed"}`);
    }
  }

  return { updated, skipped, errors };
}

async function checkRemoteUrlStatus(urlStr: string): Promise<{ ok: boolean; statusCode: number; detail?: string }> {
  let parsed: URL;
  try {
    parsed = assertSafeExternalUrl(urlStr);
  } catch (err: any) {
    return { ok: false, statusCode: 0, detail: err?.message || "Blocked or invalid URL" };
  }

  const doCheck = async (method: "HEAD" | "GET") => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(parsed.toString(), {
        method,
        signal: controller.signal,
        headers: {
          "User-Agent": "EduAutoLinkAuditor/1.0 (+https://teacher.co.ke)",
        },
        redirect: "follow",
      });
      return res.status;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let status = await doCheck("HEAD");
    if (status === 405 || status === 403 || status === 501) {
      status = await doCheck("GET");
    }
    // 404, 410, and >=500 are broken links; 403/429 are often bot firewalls and shouldn't false-flag
    const isBroken = status === 404 || status === 410 || status >= 500 || status === 400;
    return { ok: !isBroken, statusCode: status };
  } catch (err: any) {
    return { ok: false, statusCode: 0, detail: err?.name === "AbortError" ? "Timeout (5s)" : (err?.message || "Network unreachable") };
  }
}

export async function auditWpSiteLinks(params: {
  wpSite: WPSite;
  maxPosts?: number;
}): Promise<SiteBrokenLinkAuditReport> {
  const cleanUrl = assertSafeWpBaseUrl(params.wpSite.wpUrl);
  const siteHost = normalizeCatalogHost(cleanUrl);
  const headers = buildWpAuthHeaders(params.wpSite);
  const limit = Math.max(1, Math.min(40, Number(params.maxPosts || 20)));

  const wpPosts: { id: string; restBase: string; title: string; url: string; content: string }[] = [];
  for (const restBase of ["posts", "docs", "pages"]) {
    if (wpPosts.length >= limit) break;
    try {
      const perPage = Math.min(limit - wpPosts.length, 25);
      const res = await fetch(
        `${cleanUrl}/wp-json/wp/v2/${restBase}?per_page=${perPage}&status=publish`,
        { headers }
      );
      if (!res.ok) continue;
      const items: any[] = await res.json().catch(() => []);
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        wpPosts.push({
          id: String(item.id),
          restBase,
          title: stripTags(item?.title?.rendered || `Post #${item.id}`),
          url: String(item?.link || `${cleanUrl}/?p=${item.id}`),
          content: String(item?.content?.rendered || ""),
        });
      }
    } catch {
      // skip missing endpoint
    }
  }

  const parsedPosts = wpPosts.map((post) => {
    const anchors: { href: string; text: string }[] = [];
    const anchorRegex = /<a\b[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = anchorRegex.exec(post.content)) !== null) {
      anchors.push({ href: (m[1] || "").trim(), text: stripTags(m[2] || "") });
    }

    const images: { src: string; hasAlt: boolean }[] = [];
    const imgRegex = /<img\b([^>]*)>/gi;
    let im: RegExpExecArray | null;
    while ((im = imgRegex.exec(post.content)) !== null) {
      const attrs = im[1] || "";
      const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
      const altMatch = attrs.match(/\balt=["']([^"']*)["']/i);
      if (srcMatch?.[1]) {
        images.push({
          src: srcMatch[1].trim(),
          hasAlt: Boolean(altMatch && altMatch[1].trim().length > 0),
        });
      }
    }

    return { post, anchors, images };
  });

  // Collect unique HTTP(S) URLs to probe concurrently
  const uniqueUrls = new Set<string>();
  for (const p of parsedPosts) {
    for (const a of p.anchors) {
      if (/^https?:\/\//i.test(a.href)) uniqueUrls.add(a.href);
    }
    for (const img of p.images) {
      if (/^https?:\/\//i.test(img.src)) uniqueUrls.add(img.src);
    }
  }

  const urlStatuses = new Map<string, { ok: boolean; statusCode: number; detail?: string }>();
  const urlList = Array.from(uniqueUrls).slice(0, 80);
  const CONCURRENCY = 6;
  for (let i = 0; i < urlList.length; i += CONCURRENCY) {
    const batch = urlList.slice(i, i + CONCURRENCY);
    const results = await Promise.all(batch.map((u) => checkRemoteUrlStatus(u)));
    batch.forEach((u, idx) => urlStatuses.set(u, results[idx]));
  }

  const postAudits: BrokenLinkPostAudit[] = [];
  let totalIssues = 0;

  for (const { post, anchors, images } of parsedPosts) {
    const issues: BrokenLinkIssue[] = [];

    for (const a of anchors) {
      if (!a.href || a.href === "#" || a.href.startsWith("#") || /^javascript:/i.test(a.href)) {
        issues.push({
          kind: "placeholder_link",
          url: a.href || "#",
          anchorText: a.text || "(link)",
          detail: `Placeholder href "${a.href || "(empty)"}" found on anchor "${a.text.slice(0, 50)}"`,
        });
        continue;
      }
      if (/^https?:\/\//i.test(a.href)) {
        const probe = urlStatuses.get(a.href);
        if (probe && !probe.ok) {
          issues.push({
            kind: "broken_link",
            url: a.href,
            anchorText: a.text,
            statusCode: probe.statusCode,
            detail: probe.statusCode
              ? `HTTP ${probe.statusCode} on ${a.href}`
              : `${probe.detail || "Unreachable"} (${a.href})`,
          });
        }
      }
    }

    for (const img of images) {
      if (!img.hasAlt) {
        issues.push({
          kind: "missing_alt",
          url: img.src,
          detail: `Image missing descriptive alt attribute (${img.src.split("/").pop() || "image"})`,
        });
      }
      if (/^https?:\/\//i.test(img.src)) {
        const probe = urlStatuses.get(img.src);
        if (probe && !probe.ok) {
          issues.push({
            kind: "broken_media",
            url: img.src,
            statusCode: probe.statusCode,
            detail: probe.statusCode
              ? `Broken image HTTP ${probe.statusCode} (${img.src})`
              : `Image unreachable: ${img.src}`,
          });
        }
      }
    }

    if (issues.length > 0) {
      totalIssues += issues.length;
      postAudits.push({
        wpPostId: post.id,
        restBase: post.restBase,
        title: post.title,
        url: post.url,
        issues,
      });
    }
  }

  return {
    siteHost,
    scannedPosts: wpPosts.length,
    postsWithIssues: postAudits.length,
    totalIssues,
    auditedAt: Date.now(),
    posts: postAudits,
  };
}

export async function repairWpPostIssues(params: {
  wpSite: WPSite;
  wpPostId: string;
  restBase: string;
  catalogEntries?: PublishedCatalogEntry[];
}): Promise<{ repaired: boolean; changesSummary: string[] }> {
  const cleanUrl = assertSafeWpBaseUrl(params.wpSite.wpUrl);
  const headers = buildWpAuthHeaders(params.wpSite);
  const restBase = encodeURIComponent(params.restBase || "posts");
  const postId = encodeURIComponent(String(params.wpPostId));

  const getRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${restBase}/${postId}?context=edit`, {
    headers,
  });
  if (!getRes.ok) {
    throw new Error(`Failed to load post #${postId} (HTTP ${getRes.status}).`);
  }
  const postData: any = await getRes.json();
  const title = stripTags(postData?.title?.rendered || postData?.title?.raw || "Curriculum Resource");
  let content = String(postData?.content?.raw ?? postData?.content?.rendered ?? "");
  const changesSummary: string[] = [];

  // 1. Add missing alt text on <img> tags
  let altFixes = 0;
  content = content.replace(/<img\b([^>]*)>/gi, (full, attrs) => {
    const hasNonEmptyAlt = /\balt=["'][^"']+["']/i.test(attrs);
    if (hasNonEmptyAlt) return full;
    altFixes++;
    const safeAlt = title.replace(/"/g, "&quot;");
    if (/\balt=["']\s*["']/i.test(attrs)) {
      return `<img${attrs.replace(/\balt=["']\s*["']/i, `alt="${safeAlt}"`)}>`;
    }
    return `<img alt="${safeAlt}"${attrs}>`;
  });
  if (altFixes > 0) changesSummary.push(`Added descriptive alt text to ${altFixes} image(s)`);

  // 2. Unwrap dead placeholder links (# or empty or javascript:) preserving anchor text
  let placeholderFixes = 0;
  content = content.replace(
    /<a\b[^>]*href=["'](#[^"']*|\s*|javascript:[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_full, _href, innerText) => {
      placeholderFixes++;
      return innerText;
    }
  );
  if (placeholderFixes > 0) {
    changesSummary.push(`Cleaned ${placeholderFixes} placeholder/empty link(s)`);
  }

  if (changesSummary.length === 0) {
    return { repaired: false, changesSummary: ["No automatic HTML repairs required."] };
  }

  const putRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${restBase}/${postId}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ content }),
  });
  if (!putRes.ok) {
    const errBody: any = await putRes.json().catch(() => ({}));
    throw new Error(errBody?.message || `Failed updating post (HTTP ${putRes.status})`);
  }

  return { repaired: true, changesSummary };
}

function formatGscDate(d: Date): string {
  return d.toISOString().split("T")[0];
}

export async function fetchGscAnalytics(params: {
  accessToken: string;
  siteUrl: string;
  periodDays?: number;
}): Promise<GscAnalyticsReport> {
  const token = String(params.accessToken || "").trim();
  if (!token) {
    throw new Error("Missing Google Search Console OAuth access token.");
  }

  const periodDays = Math.max(7, Math.min(90, Number(params.periodDays || 28)));
  const endDate = new Date();
  endDate.setDate(endDate.getDate() - 2); // GSC data has ~2 day lag
  const startDate = new Date(endDate);
  startDate.setDate(startDate.getDate() - periodDays + 1);

  const prevEnd = new Date(startDate);
  prevEnd.setDate(prevEnd.getDate() - 1);
  const prevStart = new Date(prevEnd);
  prevStart.setDate(prevStart.getDate() - periodDays + 1);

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

  const queryGsc = async (propertyUrl: string, body: any) => {
    const res = await fetch(
      `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(propertyUrl)}/searchAnalytics/query`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      }
    );
    const data: any = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  };

  let activeProperty = siteCandidates[0];
  let currPagesRes = await queryGsc(activeProperty, {
    startDate: formatGscDate(startDate),
    endDate: formatGscDate(endDate),
    dimensions: ["page"],
    rowLimit: 100,
  });

  if (!currPagesRes.ok && (currPagesRes.status === 403 || currPagesRes.status === 404)) {
    for (const altProp of siteCandidates.slice(1)) {
      const attempt = await queryGsc(altProp, {
        startDate: formatGscDate(startDate),
        endDate: formatGscDate(endDate),
        dimensions: ["page"],
        rowLimit: 100,
      });
      if (attempt.ok) {
        activeProperty = altProp;
        currPagesRes = attempt;
        break;
      }
    }
  }

  if (!currPagesRes.ok) {
    throw new Error(
      currPagesRes.data?.error?.message ||
        `Google Search Console API returned HTTP ${currPagesRes.status}. Ensure this Google account has verified access to ${cleanHost}.`
    );
  }

  const [prevPagesRes, currQueriesRes] = await Promise.all([
    queryGsc(activeProperty, {
      startDate: formatGscDate(prevStart),
      endDate: formatGscDate(prevEnd),
      dimensions: ["page"],
      rowLimit: 100,
    }),
    queryGsc(activeProperty, {
      startDate: formatGscDate(startDate),
      endDate: formatGscDate(endDate),
      dimensions: ["query"],
      rowLimit: 50,
    }),
  ]);

  const prevByPage = new Map<string, any>();
  for (const row of prevPagesRes.data?.rows || []) {
    const page = row?.keys?.[0];
    if (page) prevByPage.set(page, row);
  }

  const currRows: any[] = currPagesRes.data?.rows || [];
  let totalClicks = 0;
  let totalImpressions = 0;
  let weightedPosSum = 0;

  const pageMetrics: GscPageMetric[] = currRows.map((row) => {
    const page = String(row?.keys?.[0] || "");
    const clicks = Number(row?.clicks || 0);
    const impressions = Number(row?.impressions || 0);
    const ctr = Number(row?.ctr || 0);
    const position = Number(row?.position || 0);
    const prev = prevByPage.get(page);
    const prevClicks = Number(prev?.clicks || 0);
    const prevImpressions = Number(prev?.impressions || 0);
    const prevPosition = Number(prev?.position || 0);
    const clickDeltaPct =
      prevClicks > 0 ? Math.round(((clicks - prevClicks) / prevClicks) * 100) : 0;

    totalClicks += clicks;
    totalImpressions += impressions;
    weightedPosSum += position * Math.max(1, impressions);

    const isDecaying = prevClicks >= 5 && clickDeltaPct <= -20;
    const isStriking = position >= 7.5 && position <= 22 && impressions >= 15;

    return {
      page,
      clicks,
      impressions,
      ctr,
      position,
      prevClicks,
      prevImpressions,
      prevPosition,
      clickDeltaPct,
      bucket: isDecaying ? "decaying" : isStriking ? "striking_distance" : "top",
    };
  });

  const strikingDistancePages = pageMetrics
    .filter((p) => p.position >= 7.5 && p.position <= 22 && p.impressions >= 15)
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 15);

  const decayingPages = pageMetrics
    .filter((p) => p.prevClicks >= 5 && p.clickDeltaPct <= -20)
    .sort((a, b) => a.clickDeltaPct - b.clickDeltaPct)
    .slice(0, 15);

  const topPages = [...pageMetrics]
    .sort((a, b) => b.clicks - a.clicks)
    .slice(0, 15);

  const topQueries: GscQueryMetric[] = (currQueriesRes.data?.rows || [])
    .map((r: any) => ({
      query: String(r?.keys?.[0] || ""),
      clicks: Number(r?.clicks || 0),
      impressions: Number(r?.impressions || 0),
      ctr: Number(r?.ctr || 0),
      position: Number(r?.position || 0),
    }))
    .slice(0, 20);

  return {
    siteUrl: activeProperty,
    fetchedAt: Date.now(),
    periodDays,
    totalClicks,
    totalImpressions,
    avgCtr: totalImpressions > 0 ? totalClicks / totalImpressions : 0,
    avgPosition: totalImpressions > 0 ? weightedPosSum / totalImpressions : 0,
    strikingDistancePages,
    decayingPages,
    topPages,
    topQueries,
  };
}

function getServerGeminiClient(customApiKey?: string) {
  const apiKey = customApiKey || process.env.GEMINI_API_KEY || process.env.API_KEY;
  if (!apiKey) {
    throw new Error("Gemini API key is not configured on the server.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

export async function generateCrossSiteRewrite(params: {
  title: string;
  content: string;
  excerpt?: string;
  seoKeywords?: string[];
  targetSiteName: string;
  apiKey?: string;
}) {
  if (!resolveGeminiKeyConfig(params.apiKey).hasAnyKey) {
    throw new Error("Gemini API key is not configured on the server.");
  }
  const compactContent = compactHtmlAttributes(params.content, 16000);
  const quota = getQuotaStatus();
  const hasCustomKey = Boolean(params.apiKey);

  const prompt = `Adapt this Kenyan education article for "${params.targetSiteName}" so BOTH sites rank independently without duplicate-content penalties.

TITLE: ${params.title}
EXCERPT: ${params.excerpt || ""}
KEYWORDS: ${(params.seoKeywords || []).join(", ")}

SOURCE HTML:
${compactContent}

REQUIREMENTS:
1. Keep 100% of verified facts, dates, KES figures, and official portals intact. Never invent links or numbers.
2. Fresh angle, distinct H2/H3 order, rewritten opening hook, varied teacher examples, fresh FAQs tailored to "${params.targetSiteName}".
3. Preserve clean HTML (<h2>, <h3>, <p>, <ul>, <table>) and valid <a href="..."> links.
4. Distinct seoTitle (<=60 chars), urlSlug, and meta excerpt (<=155 chars).`;

  const preferFlashLite =
    !hasCustomKey &&
    (quota.paidCreditDepleted || quota.freeDailyTokensRemaining > 2000);
  let modelName = preferFlashLite ? "gemini-3.1-flash-lite" : "gemini-4-hydrogen";

  const schemaConfig: any = {
    responseMimeType: "application/json",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        seoTitle: { type: Type.STRING },
        urlSlug: { type: Type.STRING },
        excerpt: { type: Type.STRING },
        content: { type: Type.STRING },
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
        summaryOfChanges: { type: Type.STRING },
      },
      required: ["title", "seoTitle", "urlSlug", "excerpt", "content"],
    },
  };

  if (modelName.startsWith("gemini-4-")) {
    schemaConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
  }

  let response;
  let keyTier: "FREE" | "PAID" = "PAID";
  try {
    const wf = await generateContentWithWaterfall({
      model: modelName,
      contents: prompt,
      config: schemaConfig,
      customPaidApiKey: params.apiKey,
    });
    response = wf.response;
    keyTier = wf.keyTier;
  } catch (err: any) {
    const lower = String(err?.message || "").toLowerCase();
    if ((lower.includes("402") || lower.includes("prepayment credits") || lower.includes("429")) && modelName !== "gemini-3.1-flash-lite") {
      if (lower.includes("402") || lower.includes("prepayment credits")) markServerCreditDepleted();
      modelName = "gemini-3.1-flash-lite";
      const { thinkingConfig: _t, ...fallbackConfig } = schemaConfig;
      const wf = await generateContentWithWaterfall({
        model: modelName,
        contents: prompt,
        config: fallbackConfig,
        customPaidApiKey: params.apiKey,
      });
      response = wf.response;
      keyTier = wf.keyTier;
    } else {
      throw err;
    }
  }

  recordServerAiUsage({
    model: modelName,
    taskType: "article_long",
    source: "seo_ops",
    promptTokens: response.usageMetadata?.promptTokenCount || 1200,
    candidatesTokens: response.usageMetadata?.candidatesTokenCount || 1200,
    hasCustomKey,
    apiKeyTier: keyTier,
  });

  return JSON.parse(response.text || "{}");
}

export async function refreshArticleForTargetYear(params: {
  title: string;
  content: string;
  excerpt?: string;
  seoTitle?: string;
  urlSlug?: string;
  targetYear: string;
  apiKey?: string;
}) {
  if (!resolveGeminiKeyConfig(params.apiKey).hasAnyKey) {
    throw new Error("Gemini API key is not configured on the server.");
  }
  const cleanYear = String(params.targetYear || new Date().getFullYear()).trim();
  const compactContent = compactHtmlAttributes(params.content, 16000);
  const quota = getQuotaStatus();
  const hasCustomKey = Boolean(params.apiKey);

  const prompt = `Update this Kenyan educational post for the "${cleanYear}" academic/curriculum cycle.

TITLE: ${params.title}
SEO TITLE: ${params.seoTitle || params.title}
EXCERPT: ${params.excerpt || ""}
HTML CONTENT:
${compactContent}

INSTRUCTIONS:
1. Update outdated active-cycle year labels (e.g. 2024, 2025, 2026) in headings, titles, intro, tables to "${cleanYear}" — NEVER rewrite historical dates (e.g. "CBC launched in 2017").
2. Preserve all valid download links (<a href="...">) and HTML structure cleanly. Never fabricate URLs or dates.
3. Keep seoTitle (<=60 chars) and excerpt (<=155 chars) for ${cleanYear}. Return valid JSON.`;

  let modelName = !hasCustomKey && (quota.paidCreditDepleted || quota.freeDailyTokensRemaining > 2000)
    ? "gemini-3.1-flash-lite"
    : "gemini-4-hydrogen";

  const config: any = {
    ...(!quota.paidCreditDepleted ? { tools: [{ googleSearch: {} }] } : {}),
    responseMimeType: "application/json",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        seoTitle: { type: Type.STRING },
        excerpt: { type: Type.STRING },
        content: { type: Type.STRING },
        changesSummary: { type: Type.STRING },
      },
      required: ["title", "seoTitle", "excerpt", "content", "changesSummary"],
    },
  };

  if (modelName.startsWith("gemini-4-")) {
    config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
  }

  let response;
  let refreshKeyTier: "FREE" | "PAID" = "PAID";
  try {
    const wf = await generateContentWithWaterfall({
      model: modelName,
      contents: prompt,
      config,
      customPaidApiKey: params.apiKey,
    });
    response = wf.response;
    refreshKeyTier = wf.keyTier;
  } catch (err: any) {
    const lower = String(err?.message || "").toLowerCase();
    if ((lower.includes("402") || lower.includes("prepayment credits") || lower.includes("429")) && (modelName !== "gemini-3.1-flash-lite" || Boolean(config.tools))) {
      if (lower.includes("402") || lower.includes("prepayment credits")) markServerCreditDepleted();
      modelName = "gemini-3.1-flash-lite";
      const { thinkingConfig: _t, tools: _g, ...fallbackConfig } = config;
      const wf = await generateContentWithWaterfall({
        model: modelName,
        contents: prompt,
        config: fallbackConfig,
        customPaidApiKey: params.apiKey,
      });
      response = wf.response;
      refreshKeyTier = wf.keyTier;
    } else {
      throw err;
    }
  }

  recordServerAiUsage({
    model: modelName,
    taskType: "utility",
    source: "seo_ops",
    promptTokens: response.usageMetadata?.promptTokenCount || 900,
    candidatesTokens: response.usageMetadata?.candidatesTokenCount || 900,
    hasCustomKey,
    apiKeyTier: refreshKeyTier,
  });

  return JSON.parse(response.text || "{}");
}
