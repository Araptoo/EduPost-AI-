import { collection, doc, getDoc, getDocs, query, setDoc, where } from "firebase/firestore";
import { db, handleFirestoreError, OperationType, sanitizeForFirestore } from "./firebase";
import {
  ArticleDraft,
  PublishedCatalogEntry,
  PublishedCatalogPostType,
  PublishedCatalogSource,
  RelatedLinksOrganizationStyle,
  WPSite,
} from "../types";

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

export function decodeHtmlText(str: string): string {
  return String(str || "")
    .replace(/&amp;/gi, "&")
    .replace(/&#0*38;/gi, "&")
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

export function extractRelatedMetadataFromText(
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

function makeClientCatalogId(siteHost: string, postType: PublishedCatalogPostType, url: string, wpPostId?: string | null): string {
  const normalizedUrl = url.trim().toLowerCase().replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/+$/, "");
  const basis = `${siteHost}_${postType}_${wpPostId || normalizedUrl}`;
  let h1 = 5381;
  let h2 = 52711;
  for (let i = 0; i < basis.length; i++) {
    const ch = basis.charCodeAt(i);
    h1 = ((h1 << 5) + h1 + ch) >>> 0;
    h2 = ((h2 << 5) + h2 ^ ch) >>> 0;
  }
  const safeHost = siteHost.replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 28);
  return `cat_${safeHost}_${h1.toString(36)}${h2.toString(36)}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
}

function clampCatalogEntryForFirestore(
  entry: PublishedCatalogEntry,
  existingCreatedAt?: number
): PublishedCatalogEntry {
  const now = Date.now();
  return {
    id: String(entry.id || makeClientCatalogId(entry.siteHost, entry.postType, entry.url, entry.wpPostId))
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 120),
    userId: String(entry.userId).slice(0, 128),
    siteId: String(entry.siteId || entry.siteHost || "default").slice(0, 128),
    siteName: String(entry.siteName || entry.siteHost || "WordPress").slice(0, 150),
    siteHost: String(entry.siteHost || normalizeCatalogHost(entry.url)).slice(0, 200),
    wpPostId: entry.wpPostId ? String(entry.wpPostId).slice(0, 64) : null,
    postType: entry.postType === "page" || entry.postType === "doc" ? entry.postType : "post",
    title: decodeHtmlText(entry.title).slice(0, 390) || "Untitled Resource",
    url: String(entry.url).trim().slice(0, 990),
    excerpt: entry.excerpt ? decodeHtmlText(entry.excerpt).slice(0, 990) : null,
    categories: Array.from(new Set((entry.categories || []).map((c) => decodeHtmlText(c).slice(0, 80)).filter(Boolean))).slice(0, 20),
    tags: Array.from(new Set((entry.tags || []).map((t) => decodeHtmlText(t).slice(0, 80)).filter(Boolean))).slice(0, 25),
    grade: entry.grade ? String(entry.grade).slice(0, 60) : null,
    term: entry.term ? String(entry.term).slice(0, 40) : null,
    year: entry.year ? String(entry.year).slice(0, 16) : null,
    source: entry.source || "eduauto_publish",
    publishedAt: typeof entry.publishedAt === "number" ? entry.publishedAt : now,
    createdAt: typeof existingCreatedAt === "number" ? existingCreatedAt : (typeof entry.createdAt === "number" ? entry.createdAt : now),
    updatedAt: now,
  };
}

export function buildCatalogEntriesFromDrafts(
  drafts: ArticleDraft[],
  sites: WPSite[],
  userId: string
): PublishedCatalogEntry[] {
  const siteMap = new Map(sites.map((s) => [s.id, s]));
  const result: PublishedCatalogEntry[] = [];

  for (const d of drafts || []) {
    const active = (d.versions || []).find((v) => v.id === d.activeVersionId) || (d.versions || [])[0];
    const url = String(active?.publishedUrl || d.publishedUrl || "").trim();
    if (!isLivePublishedPermalink(url)) continue;

    const targetSiteId = active?.targetSiteId || d.targetSiteId || "";
    const site = targetSiteId ? siteMap.get(targetSiteId) : undefined;
    const siteHost = normalizeCatalogHost(url) || normalizeCatalogHost(site?.wpUrl);
    if (!siteHost) continue;

    const postType: PublishedCatalogPostType =
      d.notesDestination?.type === "docs"
        ? "doc"
        : d.notesDestination?.type === "pages"
        ? "page"
        : "post";
    const categories = active?.categories || [];
    const tags = active?.tags || [];
    const title = decodeHtmlText(active?.title || "Untitled");
    const meta = extractRelatedMetadataFromText(`${title} ${active?.excerpt || ""}`, categories, tags);
    const wpPostId = active?.wpPostId || d.wpPostId || null;

    result.push({
      id: makeClientCatalogId(siteHost, postType, url, wpPostId),
      userId: d.userId || userId,
      siteId: targetSiteId || siteHost,
      siteName: site?.name || active?.siteName || siteHost,
      siteHost,
      wpPostId,
      postType,
      title,
      url,
      excerpt: active?.excerpt ? decodeHtmlText(active.excerpt).slice(0, 360) : null,
      categories,
      tags,
      grade: d.notesHierarchy?.grade || active?.resourceData?.grade || meta.grade,
      term: active?.resourceData?.term || meta.term,
      year: active?.resourceData?.year || meta.year,
      source:
        d.type === "resource"
          ? "resource_hub"
          : d.generationSource === "notes_pipeline"
          ? "notes_pipeline"
          : "eduauto_publish",
      publishedAt: active?.createdAt || d.createdAt || Date.now(),
      createdAt: d.createdAt || Date.now(),
      updatedAt: active?.createdAt || Date.now(),
    });
  }

  return result;
}

function normalizeCatalogUrlKey(rawUrl: string): string {
  return rawUrl
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:www\.)?/i, "")
    .replace(/\/+$/, "");
}

export function mergeCatalogEntryLists(
  ...lists: PublishedCatalogEntry[][]
): PublishedCatalogEntry[] {
  const byUrl = new Map<string, PublishedCatalogEntry>();
  const byId = new Map<string, PublishedCatalogEntry>();

  for (const list of lists) {
    for (const item of list || []) {
      if (!item?.url || !isLivePublishedPermalink(item.url)) continue;
      const urlKey = normalizeCatalogUrlKey(item.url);
      if (!urlKey) continue;
      const idKey = String(item.id || "").trim();

      const prevByUrl = byUrl.get(urlKey);
      const prevById = idKey ? byId.get(idKey) : undefined;
      const prev =
        prevByUrl && prevById
          ? (prevByUrl.updatedAt || 0) >= (prevById.updatedAt || 0)
            ? prevByUrl
            : prevById
          : prevByUrl || prevById;

      if (!prev || (item.updatedAt || 0) >= (prev.updatedAt || 0)) {
        // Remove stale records if merging replaces an entry with a different URL or ID
        if (prevByUrl?.id) {
          byId.delete(prevByUrl.id);
        }
        if (prevById?.url) {
          const oldUrlKey = normalizeCatalogUrlKey(prevById.url);
          if (oldUrlKey) {
            byUrl.delete(oldUrlKey);
          }
        }

        const mergedItem: PublishedCatalogEntry = {
          ...prev,
          ...item,
          id: idKey || prev?.id || makeClientCatalogId(item.siteHost, item.postType, item.url, item.wpPostId),
          categories:
            item.categories && item.categories.length > 0
              ? item.categories
              : prev?.categories || [],
          tags:
            item.tags && item.tags.length > 0
              ? item.tags
              : prev?.tags || [],
          grade: item.grade || prev?.grade || null,
          term: item.term || prev?.term || null,
          year: item.year || prev?.year || null,
        };

        byUrl.set(urlKey, mergedItem);
        byId.set(mergedItem.id, mergedItem);
      }
    }
  }

  return Array.from(byId.values()).sort(
    (a, b) => (b.publishedAt || 0) - (a.publishedAt || 0)
  );
}

export async function loadPublishedCatalog(params: {
  userId: string;
  isSuperAdmin?: boolean;
  drafts?: ArticleDraft[];
  sites?: WPSite[];
}): Promise<PublishedCatalogEntry[]> {
  const { userId, isSuperAdmin = false, drafts = [], sites = [] } = params;
  if (!userId) return [];

  let firestoreEntries: PublishedCatalogEntry[] = [];
  try {
    const colRef = collection(db, "published_catalog");
    const q = isSuperAdmin
      ? query(colRef)
      : query(colRef, where("userId", "==", userId));
    const snap = await getDocs(q);
    firestoreEntries = snap.docs
      .map((docSnap) => docSnap.data() as PublishedCatalogEntry)
      .filter((e) => e && isLivePublishedPermalink(e.url));
  } catch (err) {
    console.warn("Firestore published_catalog read warning:", err);
  }

  let serverEntries: PublishedCatalogEntry[] = [];
  try {
    const res = await fetch(
      `/api/catalog?userId=${encodeURIComponent(userId)}&all=${isSuperAdmin ? "true" : "false"}`
    );
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (Array.isArray(data?.entries)) {
        serverEntries = data.entries;
      }
    }
  } catch {
    // Non-blocking fallback to Firestore + drafts
  }

  const draftEntries = buildCatalogEntriesFromDrafts(drafts, sites, userId);
  return mergeCatalogEntryLists(draftEntries, serverEntries, firestoreEntries);
}

export async function persistCatalogEntriesToFirestore(
  entries: PublishedCatalogEntry[],
  existingCreatedAtMap?: Map<string, number>
): Promise<void> {
  const limited = entries.slice(0, 200);
  await Promise.all(
    limited.map(async (raw) => {
      if (!raw.userId || !isLivePublishedPermalink(raw.url)) return;
      const existingCreated = existingCreatedAtMap?.get(raw.id);
      const clamped = clampCatalogEntryForFirestore(raw, existingCreated);
      try {
        await setDoc(
          doc(db, "published_catalog", clamped.id),
          sanitizeForFirestore(clamped)
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `published_catalog/${clamped.id}`);
      }
    })
  );
}

export async function syncWordPressCatalog(params: {
  userId: string;
  wpSite: WPSite;
  existingCatalog?: PublishedCatalogEntry[];
  maxPerType?: number;
}): Promise<{
  entries: PublishedCatalogEntry[];
  counts: { posts: number; pages: number; docs: number };
}> {
  const { userId, wpSite, existingCatalog = [], maxPerType = 80 } = params;
  const res = await fetch("/api/catalog/sync-wp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, wpSite, maxPerType }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || "Failed to sync WordPress URLs into catalog.");
  }
  const synced: PublishedCatalogEntry[] = Array.isArray(data?.entries) ? data.entries : [];
  const createdMap = new Map(existingCatalog.map((e) => [e.id, e.createdAt]));
  await persistCatalogEntriesToFirestore(synced, createdMap).catch(() => {});

  return {
    entries: synced,
    counts: data?.counts || { posts: 0, pages: 0, docs: 0 },
  };
}

export async function recordPublishedUrlInCatalog(params: {
  userId: string;
  siteId: string;
  siteName: string;
  siteUrl: string;
  wpPostId?: string | null;
  postType?: PublishedCatalogPostType;
  title: string;
  url: string;
  excerpt?: string | null;
  categories?: string[];
  tags?: string[];
  grade?: string | null;
  term?: string | null;
  year?: string | null;
  source?: PublishedCatalogSource;
  existingCreatedAt?: number;
}): Promise<PublishedCatalogEntry | null> {
  if (!params.userId || !isLivePublishedPermalink(params.url)) return null;
  const siteHost = normalizeCatalogHost(params.url) || normalizeCatalogHost(params.siteUrl);
  if (!siteHost) return null;

  const postType = params.postType || "post";
  const categories = params.categories || [];
  const tags = params.tags || [];
  const inferred = extractRelatedMetadataFromText(
    `${params.title} ${params.excerpt || ""}`,
    categories,
    tags
  );

  const catalogId = makeClientCatalogId(siteHost, postType, params.url, params.wpPostId);
  let resolvedCreatedAt = params.existingCreatedAt;
  if (typeof resolvedCreatedAt !== "number") {
    try {
      const existingSnap = await getDoc(doc(db, "published_catalog", catalogId));
      if (existingSnap.exists()) {
        const prevCreated = existingSnap.data()?.createdAt;
        if (typeof prevCreated === "number") {
          resolvedCreatedAt = prevCreated;
        }
      }
    } catch {
      // Proceed with fallback timestamp if offline or unreadable
    }
  }

  const now = Date.now();
  const entry: PublishedCatalogEntry = clampCatalogEntryForFirestore(
    {
      id: catalogId,
      userId: params.userId,
      siteId: params.siteId || siteHost,
      siteName: params.siteName || siteHost,
      siteHost,
      wpPostId: params.wpPostId || null,
      postType,
      title: params.title,
      url: params.url,
      excerpt: params.excerpt || null,
      categories,
      tags,
      grade: params.grade || inferred.grade,
      term: params.term || inferred.term,
      year: params.year || inferred.year,
      source: params.source || "eduauto_publish",
      publishedAt: now,
      createdAt: typeof resolvedCreatedAt === "number" ? resolvedCreatedAt : now,
      updatedAt: now,
    },
    resolvedCreatedAt
  );

  fetch("/api/catalog/upsert", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId: params.userId, entry }),
  }).catch(() => {});

  const createdMap = new Map<string, number>([[entry.id, entry.createdAt]]);
  await persistCatalogEntriesToFirestore([entry], createdMap).catch(() => {});
  return entry;
}

export function findSmartRelatedCatalogLinks(params: {
  catalog: PublishedCatalogEntry[];
  drafts?: ArticleDraft[];
  sites?: WPSite[];
  userId?: string;
  targetSiteId?: string;
  targetSiteHost?: string;
  grade?: string | null;
  term?: string | null;
  category?: string | null;
  keywords?: string[];
  currentTitle?: string;
  currentUrl?: string | null;
  maxLinks?: number;
}): PublishedCatalogEntry[] {
  const {
    catalog,
    drafts = [],
    sites = [],
    userId = "",
    targetSiteId,
    targetSiteHost,
    grade,
    term,
    category,
    keywords = [],
    currentTitle = "",
    currentUrl = "",
    maxLinks = 5,
  } = params;

  const targetSite = targetSiteId ? sites.find((s) => s.id === targetSiteId) : undefined;
  const resolvedHost = (targetSiteHost || normalizeCatalogHost(targetSite?.wpUrl) || "").toLowerCase();

  const merged = mergeCatalogEntryLists(
    catalog,
    buildCatalogEntriesFromDrafts(drafts, sites, userId)
  );

  const normGrade = (grade || "").trim().toLowerCase();
  const normTerm = (term || "").trim().toLowerCase();
  const normCategory = (category || "").trim().toLowerCase();
  const normTitle = currentTitle.trim().toLowerCase();
  const normCurrentUrl = (currentUrl || "").trim().toLowerCase().replace(/\/+$/, "");
  const keywordTokens = new Set(
    [
      ...keywords,
      ...(category ? [category] : []),
      ...(grade ? [grade] : []),
    ]
      .join(" ")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3)
  );

  const scored = merged
    .filter((entry) => {
      if (!isLivePublishedPermalink(entry.url)) return false;
      const entryUrlNorm = entry.url.trim().toLowerCase().replace(/\/+$/, "");
      if (normCurrentUrl && entryUrlNorm === normCurrentUrl) return false;
      if (normTitle && entry.title.trim().toLowerCase() === normTitle) return false;
      return true;
    })
    .map((entry) => {
      let score = 0;
      const entryHost = entry.siteHost.toLowerCase();
      if (resolvedHost && entryHost === resolvedHost) {
        score += 55;
      } else if (resolvedHost && entryHost !== resolvedHost) {
        // Prefer same domain first so internal links stay intra-site
        score -= 10;
      }

      const entryGrade = (entry.grade || "").trim().toLowerCase();
      if (normGrade && entryGrade === normGrade) {
        score += 40;
      }

      const entryCats = entry.categories.map((c) => c.toLowerCase());
      const entryTags = entry.tags.map((t) => t.toLowerCase());
      if (normCategory && entryCats.some((c) => c.includes(normCategory) || normCategory.includes(c))) {
        score += 28;
      }

      const entryTerm = (entry.term || "").trim().toLowerCase();
      if (normGrade && entryGrade === normGrade && normTerm && entryTerm && entryTerm !== normTerm) {
        // Adjacent terms for the same grade (e.g. Term 1/3 when viewing Term 2)
        score += 18;
      } else if (normTerm && entryTerm === normTerm) {
        score += 8;
      }

      const hay = `${entry.title} ${entryCats.join(" ")} ${entryTags.join(" ")}`.toLowerCase();
      for (const tok of keywordTokens) {
        if (hay.includes(tok)) score += 6;
      }

      // Slight recency boost
      const ageDays = Math.max(0, (Date.now() - (entry.publishedAt || 0)) / 86400000);
      score += Math.max(0, 6 - ageDays * 0.05);

      return { entry, score };
    })
    .sort((a, b) => b.score - a.score || (b.entry.publishedAt || 0) - (a.entry.publishedAt || 0));

  return scored.slice(0, maxLinks).map((s) => s.entry);
}

function escapeHtmlAttr(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildOrganizedRelatedLinksHtml(params: {
  links: PublishedCatalogEntry[];
  heading: string;
  style?: RelatedLinksOrganizationStyle;
}): string {
  const { links, heading, style = "grouped" } = params;
  const cleanLinks = (links || []).filter((l) => isLivePublishedPermalink(l.url));
  if (cleanLinks.length === 0) return "";

  const cleanHeading = escapeHtmlAttr(heading || "Related CBC Teaching Resources");

  if (style === "list") {
    const items = cleanLinks
      .map(
        (l) =>
          `    <li><a href="${escapeHtmlAttr(l.url)}">${escapeHtmlAttr(l.title)}</a>${l.categories[0] ? ` <span>(${escapeHtmlAttr(l.categories[0])})</span>` : ""}</li>`
      )
      .join("\n");
    return `<div class="eduauto-related-resources" data-related-hub="true">\n  <h3>${cleanHeading}</h3>\n  <ul>\n${items}\n  </ul>\n</div>`;
  }

  if (style === "grid") {
    const cards = cleanLinks
      .map((l) => {
        const badge = [l.grade, l.categories[0]].filter(Boolean).join(" · ") || "Resource";
        return `    <div class="eduauto-related-card">\n      <p><strong>${escapeHtmlAttr(badge)}</strong><br /><a href="${escapeHtmlAttr(l.url)}">${escapeHtmlAttr(l.title)}</a></p>\n    </div>`;
      })
      .join("\n");
    return `<div class="eduauto-related-resources eduauto-related-grid" data-related-hub="true">\n  <h3>${cleanHeading}</h3>\n  <div class="eduauto-related-cards">\n${cards}\n  </div>\n</div>`;
  }

  // Default: "grouped" organized neatly by Category (falling back to Grade or General)
  const groupOrder: string[] = [];
  const groups = new Map<string, PublishedCatalogEntry[]>();
  for (const l of cleanLinks) {
    const groupLabel =
      l.categories.find((c) => c.toLowerCase() !== "uncategorized") ||
      l.grade ||
      "Related Resources";
    if (!groups.has(groupLabel)) {
      groups.set(groupLabel, []);
      groupOrder.push(groupLabel);
    }
    groups.get(groupLabel)!.push(l);
  }

  if (groupOrder.length === 1) {
    const items = cleanLinks
      .map((l) => `    <li><a href="${escapeHtmlAttr(l.url)}">${escapeHtmlAttr(l.title)}</a></li>`)
      .join("\n");
    return `<div class="eduauto-related-resources" data-related-hub="true">\n  <h3>${cleanHeading}</h3>\n  <ul>\n${items}\n  </ul>\n</div>`;
  }

  const groupBlocks = groupOrder
    .map((groupLabel) => {
      const items = (groups.get(groupLabel) || [])
        .map((l) => `      <li><a href="${escapeHtmlAttr(l.url)}">${escapeHtmlAttr(l.title)}</a></li>`)
        .join("\n");
      return `  <div class="eduauto-related-group">\n    <h4>${escapeHtmlAttr(groupLabel)}</h4>\n    <ul>\n${items}\n    </ul>\n  </div>`;
    })
    .join("\n");

  return `<div class="eduauto-related-resources eduauto-related-grouped" data-related-hub="true">\n  <h3>${cleanHeading}</h3>\n${groupBlocks}\n</div>`;
}

export function detectUnverifiedRelatedLinks(params: {
  html: string;
  verifiedUrls: Set<string>;
  downloadUrls?: Set<string>;
}): {
  suspiciousLinks: { href: string; text: string; reason: string }[];
  hasRelatedSection: boolean;
} {
  const { html, verifiedUrls, downloadUrls = new Set() } = params;
  const src = String(html || "");
  if (!src.trim()) return { suspiciousLinks: [], hasRelatedSection: false };

  const hasRelatedSection =
    /<(?:h[2-4]|div|section|strong)[^>]*>[\s\S]{0,60}(?:related|interlink|recommended reading|more resources)/i.test(src) ||
    src.includes("data-related-hub=\"true\"");

  const suspiciousLinks: { href: string; text: string; reason: string }[] = [];
  const normalizedVerified = new Set(
    Array.from(verifiedUrls).map((u) => u.trim().toLowerCase().replace(/\/+$/, ""))
  );
  const normalizedDownloads = new Set(
    Array.from(downloadUrls).map((u) => u.trim().toLowerCase().replace(/\/+$/, ""))
  );

  // Inspect links either inside related sections OR suspicious unverified patterns across the post
  const anchorRegex = /<a\b[^>]*href=(["'])([^"']*)\1[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(src)) !== null) {
    const href = String(match[2] || "").trim();
    const text = decodeHtmlText(match[3] || "");
    const normHref = href.toLowerCase().replace(/\/+$/, "");

    if (!href || href === "#" || href.startsWith("#")) {
      suspiciousLinks.push({ href: href || "#", text: text || "Link", reason: "Placeholder '#' anchor link" });
      continue;
    }

    if (/t\.me\/|whatsapp\.com|facebook\.com|youtube\.com/i.test(href)) {
      continue;
    }

    if (normalizedDownloads.has(normHref)) continue;
    if (normalizedVerified.has(normHref)) continue;

    // Ignore uploaded document media files (PDF/DOCX/PPTX/ZIP)
    if (/\.(?:pdf|docx?|pptx?|xlsx?|zip|jpg|jpeg|png|webp)(?:\?|$)/i.test(href)) {
      continue;
    }

    const looksLikeRelativeFakeUrl = href.startsWith("/") && !href.startsWith("//");
    const looksLikeRelatedResourceText =
      /\b(download\s+20\d{2}|schemes of work|lesson plan|assessment exam|rationalized|term\s+[1-3]|notes)\b/i.test(text);

    if (looksLikeRelativeFakeUrl) {
      suspiciousLinks.push({
        href,
        text: text || href,
        reason: "Relative URL not confirmed on live WordPress",
      });
    } else if (looksLikeRelatedResourceText && /^https?:\/\//i.test(href) && normalizedVerified.size > 0) {
      // Only flag external/internal resource page URLs that aren't in verified catalog when catalog is loaded
      suspiciousLinks.push({
        href,
        text: text || href,
        reason: "URL not found in synced Published Link Database",
      });
    }
  }

  return { suspiciousLinks, hasRelatedSection };
}

function removeMatchingDivBlocks(html: string, openTagPattern: RegExp): string {
  let result = html;
  let guard = 0;
  while (guard++ < 15) {
    const m = openTagPattern.exec(result);
    if (!m || m.index === undefined) break;
    const startIdx = m.index;
    const tagScanner = /<\/?div\b[^>]*>/gi;
    tagScanner.lastIndex = startIdx;
    let depth = 0;
    let endIdx = -1;
    let tok: RegExpExecArray | null;
    while ((tok = tagScanner.exec(result)) !== null) {
      if (tok[0].startsWith("</")) {
        depth--;
        if (depth <= 0) {
          endIdx = tagScanner.lastIndex;
          break;
        }
      } else {
        depth++;
      }
    }
    if (endIdx === -1) break;
    result = `${result.slice(0, startIdx).trimEnd()}\n\n${result.slice(endIdx).trimStart()}`;
    openTagPattern.lastIndex = 0;
  }
  return result;
}

export function replaceOrInjectRelatedLinksHtml(
  rawHtml: string,
  relatedBlockHtml: string
): string {
  let out = String(rawHtml || "").trim();

  // 1. Remove any previously generated EduAuto related hub or AI-hallucinated related sections cleanly (including nested divs)
  out = removeMatchingDivBlocks(
    out,
    /<div\b[^>]*(?:data-related-hub=["']true["']|class=["'][^"']*(?:eduauto-related-resources|wp-block-interlinks-(?:list|callout|grid))[^"']*["'])[^>]*>/i
  );
  out = out
    .replace(
      /<section\b[^>]*>\s*<h[2-4][^>]*>[^<]*(?:Related|Recommended\s+Reading|Interlinks|More\s+CBC)[^<]*<\/h[2-4]>[\s\S]*?<\/section>\s*/gi,
      ""
    )
    .replace(
      /<h[2-4][^>]*>[^<]*(?:Related(?:\s+[A-Za-z0-9\s]+)?Resources|Recommended\s+Reading|Interlinks)[^<]*<\/h[2-4]>\s*(?:<ul[\s\S]*?<\/ul>|<ol[\s\S]*?<\/ol>|<p[\s\S]*?<\/p>(?:\s*<p[\s\S]*?<\/p>){0,4})\s*/gi,
      ""
    )
    .trim();

  if (!relatedBlockHtml.trim()) {
    return out;
  }

  // Insert cleanly before publisher footer or FAQ JSON-LD script if present
  const scriptIdx = out.search(/<script\b[^>]*application\/ld\+json/i);
  const footerIdx = out.search(/<p>\s*<em>\s*Compiled and reviewed for/i);
  const insertIdx =
    footerIdx !== -1 && (scriptIdx === -1 || footerIdx < scriptIdx)
      ? footerIdx
      : scriptIdx;

  if (insertIdx !== -1) {
    return `${out.slice(0, insertIdx).trim()}\n\n${relatedBlockHtml}\n\n${out.slice(insertIdx).trim()}`;
  }

  return `${out}\n\n${relatedBlockHtml}`;
}
