import crypto from "crypto";
import fs from "fs";
import path from "path";
import net from "net";
import {
  PublishedCatalogEntry,
  PublishedCatalogPostType,
  PublishedCatalogSource,
  WPSite,
} from "../src/types";
import { isValidUserId } from "./securityPin";

const DATA_ROOT = path.resolve(process.cwd(), "data");
const CATALOG_FILE = path.resolve(DATA_ROOT, "published-catalog.json");

function ensureCatalogFilePath(): string {
  if (!fs.existsSync(DATA_ROOT)) {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
  }
  const resolved = path.resolve(CATALOG_FILE);
  if (!resolved.startsWith(DATA_ROOT + path.sep)) {
    throw new Error("Invalid published catalog storage path.");
  }
  return resolved;
}

export function normalizeCatalogHost(rawUrl?: string | null): string {
  if (!rawUrl) return "";
  try {
    const normalized = /^https?:\/\//i.test(rawUrl.trim())
      ? rawUrl.trim()
      : `https://${rawUrl.trim()}`;
    return new URL(normalized).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

export function isLivePublishedPermalink(rawUrl?: string | null): boolean {
  const clean = String(rawUrl || "").trim();
  if (!clean || !/^https?:\/\//i.test(clean)) return false;
  if (
    clean.includes("?p=") ||
    clean.includes("&p=") ||
    clean.includes("preview=true") ||
    clean.includes("preview_id=")
  ) {
    return false;
  }
  return true;
}

function isPrivateOrBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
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
    if (lower === "::1" || lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd")) {
      return true;
    }
  }
  return false;
}

export function assertSafeWpBaseUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid WordPress URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("WordPress URL must start with http:// or https://.");
  }
  if (isPrivateOrBlockedHostname(parsed.hostname)) {
    throw new Error("WordPress URL hostname is not permitted.");
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

function decodeHtmlEntities(str: string): string {
  return String(str || "")
    .replace(/&amp;/gi, "&")
    .replace(/&#038;/gi, "&")
    .replace(/&ndash;/gi, "–")
    .replace(/&#8211;/gi, "–")
    .replace(/&mdash;/gi, "—")
    .replace(/&#8212;/gi, "—")
    .replace(/&rsquo;/gi, "'")
    .replace(/&#8217;/gi, "'")
    .replace(/&lsquo;/gi, "'")
    .replace(/&#8216;/gi, "'")
    .replace(/&rdquo;/gi, '"')
    .replace(/&#8221;/gi, '"')
    .replace(/&ldquo;/gi, '"')
    .replace(/&#8220;/gi, '"')
    .replace(/&nbsp;/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractGradeTermYear(
  text: string,
  categories: string[] = [],
  tags: string[] = []
): { grade: string | null; term: string | null; year: string | null } {
  const combined = [text, ...categories, ...tags].join(" ");
  const ppMatch = combined.match(/\b(PP\s*[0-2])\b/i);
  const gradeMatch = combined.match(/\b(Grade\s*(?:1[0-2]|[1-9]))\b/i);
  const formMatch = combined.match(/\b(Form\s*[1-4])\b/i);
  const grade = ppMatch
    ? ppMatch[1].replace(/\s+/g, "").toUpperCase()
    : gradeMatch
    ? gradeMatch[1].replace(/\s+/g, " ").replace(/^g/i, "G")
    : formMatch
    ? formMatch[1].replace(/\s+/g, " ").replace(/^f/i, "F")
    : /\bKCSE\b/i.test(combined)
    ? "Form 4"
    : /\bKPSEA\b/i.test(combined)
    ? "Grade 6"
    : /\bKJSEA\b/i.test(combined)
    ? "Grade 9"
    : null;

  const termMatch = combined.match(/\b(Term\s*[1-3])\b/i);
  const term = termMatch ? termMatch[1].replace(/\s+/g, " ").replace(/^t/i, "T") : null;

  const yearMatch = combined.match(/\b(202[0-9])\b/);
  const year = yearMatch ? yearMatch[1] : null;

  return { grade, term, year };
}

export function buildCatalogId(
  userId: string,
  siteHost: string,
  postType: PublishedCatalogPostType,
  url: string,
  wpPostId?: string | null
): string {
  const basis = `${userId}|${siteHost}|${postType}|${wpPostId ? `wp_${wpPostId}` : url.toLowerCase().replace(/\/+$/, "")}`;
  const hash = crypto.createHash("sha1").update(basis).digest("hex").slice(0, 20);
  return `cat_${hash}`;
}

export function readPublishedCatalogStore(): PublishedCatalogEntry[] {
  try {
    const file = ensureCatalogFilePath();
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writePublishedCatalogStore(entries: PublishedCatalogEntry[]): void {
  const file = ensureCatalogFilePath();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

function normalizeCatalogPostType(raw?: string): PublishedCatalogPostType {
  if (raw === "page" || raw === "pages") return "page";
  if (raw === "doc" || raw === "docs") return "doc";
  return "post";
}

function normalizeCatalogSource(raw?: string): PublishedCatalogSource {
  if (
    raw === "wordpress_sync" ||
    raw === "eduauto_publish" ||
    raw === "notes_pipeline" ||
    raw === "resource_hub"
  ) {
    return raw;
  }
  return "eduauto_publish";
}

export function sanitizeCatalogEntryInput(
  raw: Partial<PublishedCatalogEntry>
): PublishedCatalogEntry | null {
  const userId = String(raw.userId || "").trim();
  const url = String(raw.url || "").trim();
  const title = decodeHtmlEntities(String(raw.title || "")).slice(0, 400);
  if (!isValidUserId(userId) || !isLivePublishedPermalink(url) || !title) {
    return null;
  }

  const siteHost = normalizeCatalogHost(raw.siteHost || url);
  if (!siteHost) return null;

  const postType = normalizeCatalogPostType(raw.postType);
  const categories = Array.from(
    new Set(
      (Array.isArray(raw.categories) ? raw.categories : [])
        .map((c) => decodeHtmlEntities(String(c || "")).slice(0, 80))
        .filter(Boolean)
    )
  ).slice(0, 20);
  const tags = Array.from(
    new Set(
      (Array.isArray(raw.tags) ? raw.tags : [])
        .map((t) => decodeHtmlEntities(String(t || "")).slice(0, 80))
        .filter(Boolean)
    )
  ).slice(0, 25);

  const inferred = extractGradeTermYear(`${title} ${raw.excerpt || ""}`, categories, tags);
  const now = Date.now();
  const wpPostId = raw.wpPostId ? String(raw.wpPostId).slice(0, 64) : null;
  const id =
    raw.id && /^[a-zA-Z0-9_-]{4,128}$/.test(raw.id)
      ? raw.id
      : buildCatalogId(userId, siteHost, postType, url, wpPostId);

  return {
    id,
    userId,
    siteId: String(raw.siteId || siteHost).slice(0, 128),
    siteName: String(raw.siteName || siteHost).slice(0, 150),
    siteHost,
    wpPostId,
    postType,
    title,
    url: url.slice(0, 1000),
    excerpt: raw.excerpt ? decodeHtmlEntities(String(raw.excerpt)).slice(0, 1000) : null,
    categories,
    tags,
    grade: (raw.grade || inferred.grade || null)?.slice(0, 60) || null,
    term: (raw.term || inferred.term || null)?.slice(0, 40) || null,
    year: (raw.year || inferred.year || null)?.slice(0, 16) || null,
    source: normalizeCatalogSource(raw.source),
    publishedAt:
      typeof raw.publishedAt === "number" && Number.isFinite(raw.publishedAt)
        ? raw.publishedAt
        : now,
    createdAt:
      typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt)
        ? raw.createdAt
        : now,
    updatedAt: now,
  };
}

export function upsertPublishedCatalogEntries(
  inputs: Partial<PublishedCatalogEntry>[]
): PublishedCatalogEntry[] {
  const existing = readPublishedCatalogStore();
  const byKey = new Map<string, PublishedCatalogEntry>();
  const normalizedUrlIndex = new Map<string, string>();

  for (const item of existing) {
    byKey.set(item.id, item);
    normalizedUrlIndex.set(
      `${item.userId}|${item.url.toLowerCase().replace(/\/+$/, "")}`,
      item.id
    );
  }

  const saved: PublishedCatalogEntry[] = [];
  for (const raw of inputs) {
    const clean = sanitizeCatalogEntryInput(raw);
    if (!clean) continue;

    const urlKey = `${clean.userId}|${clean.url.toLowerCase().replace(/\/+$/, "")}`;
    const existingIdByUrl = normalizedUrlIndex.get(urlKey);
    const prev = byKey.get(clean.id) || (existingIdByUrl ? byKey.get(existingIdByUrl) : undefined);

    const merged: PublishedCatalogEntry = prev
      ? {
          ...prev,
          ...clean,
          id: prev.id,
          createdAt: prev.createdAt,
          categories: clean.categories.length > 0 ? clean.categories : prev.categories,
          tags: clean.tags.length > 0 ? clean.tags : prev.tags,
          grade: clean.grade || prev.grade || null,
          term: clean.term || prev.term || null,
          year: clean.year || prev.year || null,
          excerpt: clean.excerpt || prev.excerpt || null,
          updatedAt: Date.now(),
        }
      : clean;

    byKey.set(merged.id, merged);
    normalizedUrlIndex.set(urlKey, merged.id);
    saved.push(merged);
  }

  if (saved.length > 0) {
    const nextList = Array.from(byKey.values()).sort(
      (a, b) => (b.publishedAt || 0) - (a.publishedAt || 0)
    );
    writePublishedCatalogStore(nextList);
  }

  return saved;
}

export function listPublishedCatalog(params: {
  userId?: string;
  isSuperAdmin?: boolean;
  siteHost?: string;
  siteId?: string;
  category?: string;
  tag?: string;
  grade?: string;
  postType?: string;
  search?: string;
}): PublishedCatalogEntry[] {
  const all = readPublishedCatalogStore();
  const siteHostFilter = params.siteHost ? normalizeCatalogHost(params.siteHost) : "";
  const categoryFilter = (params.category || "").trim().toLowerCase();
  const tagFilter = (params.tag || "").trim().toLowerCase();
  const gradeFilter = (params.grade || "").trim().toLowerCase();
  const postTypeFilter = (params.postType || "").trim().toLowerCase();
  const searchFilter = (params.search || "").trim().toLowerCase();

  return all
    .filter((entry) => {
      if (!params.isSuperAdmin && params.userId && entry.userId !== params.userId) {
        return false;
      }
      if (siteHostFilter && entry.siteHost !== siteHostFilter) return false;
      if (params.siteId && entry.siteId !== params.siteId) return false;
      if (postTypeFilter && postTypeFilter !== "all" && entry.postType !== postTypeFilter) {
        return false;
      }
      if (gradeFilter && gradeFilter !== "all" && (entry.grade || "").toLowerCase() !== gradeFilter) {
        return false;
      }
      if (
        categoryFilter &&
        categoryFilter !== "all" &&
        !entry.categories.some((c) => c.toLowerCase() === categoryFilter)
      ) {
        return false;
      }
      if (
        tagFilter &&
        tagFilter !== "all" &&
        !entry.tags.some((t) => t.toLowerCase() === tagFilter)
      ) {
        return false;
      }
      if (searchFilter) {
        const hay = `${entry.title} ${entry.url} ${entry.categories.join(" ")} ${entry.tags.join(" ")} ${entry.grade || ""} ${entry.term || ""}`.toLowerCase();
        if (!hay.includes(searchFilter)) return false;
      }
      return true;
    })
    .sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
}

export function deletePublishedCatalogEntry(
  id: string,
  userId: string,
  isSuperAdmin = false
): boolean {
  if (!id || (!isSuperAdmin && !isValidUserId(userId))) return false;
  const all = readPublishedCatalogStore();
  const idx = all.findIndex((e) => e.id === id);
  if (idx === -1) return false;
  if (!isSuperAdmin && all[idx].userId !== userId) {
    throw new Error("Forbidden");
  }
  all.splice(idx, 1);
  writePublishedCatalogStore(all);
  return true;
}

export async function syncWpSiteToCatalog(params: {
  userId: string;
  wpSite: WPSite;
  maxPerType?: number;
}): Promise<{
  entries: PublishedCatalogEntry[];
  counts: { posts: number; pages: number; docs: number };
}> {
  const { userId, wpSite } = params;
  if (!isValidUserId(userId)) {
    throw new Error("Invalid userId.");
  }
  const cleanWpUrl = assertSafeWpBaseUrl(wpSite.wpUrl);
  const siteHost = normalizeCatalogHost(cleanWpUrl);
  const cleanUser = String(wpSite.username || "").trim();
  const cleanPass = String(wpSite.appPassword || "").trim();
  const perPage = Math.min(100, Math.max(10, Number(params.maxPerType || 80)));

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (cleanUser && cleanPass) {
    headers.Authorization = `Basic ${Buffer.from(`${cleanUser}:${cleanPass}`).toString("base64")}`;
  }

  const fetchEndpoint = async (
    restBase: "posts" | "pages" | "docs",
    postType: PublishedCatalogPostType
  ): Promise<Partial<PublishedCatalogEntry>[]> => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const embedParam = restBase === "pages" ? "" : "&_embed";
      const res = await fetch(
        `${cleanWpUrl}/wp-json/wp/v2/${restBase}?status=publish&per_page=${perPage}${embedParam}`,
        { headers, signal: controller.signal }
      );
      if (!res.ok) {
        return [];
      }
      const rows: any = await res.json().catch(() => []);
      if (!Array.isArray(rows)) return [];

      return rows
        .map((row: any): Partial<PublishedCatalogEntry> | null => {
          const link = String(row?.link || "").trim();
          if (!isLivePublishedPermalink(link)) return null;

          const termGroups: any[][] = Array.isArray(row?._embedded?.["wp:term"])
            ? row._embedded["wp:term"]
            : [];
          const catGroup = termGroups[0] || [];
          const tagGroup = termGroups[1] || [];
          const categories = Array.isArray(catGroup)
            ? catGroup.map((t: any) => decodeHtmlEntities(t?.name || "")).filter(Boolean)
            : [];
          const tags = Array.isArray(tagGroup)
            ? tagGroup.map((t: any) => decodeHtmlEntities(t?.name || "")).filter(Boolean)
            : [];

          const parsedDate = row?.date_gmt
            ? Date.parse(`${row.date_gmt}Z`)
            : row?.date
            ? Date.parse(row.date)
            : NaN;

          return {
            userId,
            siteId: wpSite.id || siteHost,
            siteName: wpSite.name || siteHost,
            siteHost,
            wpPostId: row?.id != null ? String(row.id) : null,
            postType,
            title: decodeHtmlEntities(row?.title?.rendered || row?.slug || ""),
            url: link,
            excerpt: decodeHtmlEntities(row?.excerpt?.rendered || "").slice(0, 360) || null,
            categories,
            tags,
            source: "wordpress_sync",
            publishedAt: Number.isFinite(parsedDate) ? parsedDate : Date.now(),
          };
        })
        .filter((x): x is Partial<PublishedCatalogEntry> => Boolean(x));
    } catch {
      return [];
    } finally {
      clearTimeout(timeout);
    }
  };

  const [posts, pages, docs] = await Promise.all([
    fetchEndpoint("posts", "post"),
    fetchEndpoint("pages", "page"),
    fetchEndpoint("docs", "doc"),
  ]);

  const saved = upsertPublishedCatalogEntries([...posts, ...pages, ...docs]);
  return {
    entries: saved,
    counts: {
      posts: posts.length,
      pages: pages.length,
      docs: docs.length,
    },
  };
}
