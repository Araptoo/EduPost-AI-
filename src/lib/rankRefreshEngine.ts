import {
  CannibalizationPeer,
  GscCachedPageRow,
  GscPageQueryItem,
  RankRefreshOpportunity,
  RankRefreshSectionPatchOutput,
  RefreshDifficultyTier,
  RefreshEditMode,
  SyncedWpContentItem,
} from "../types";

export function normalizeUrlForJoin(rawUrl?: string | null): {
  hostAndPath: string;
  pathname: string;
  slug: string;
} {
  const raw = String(rawUrl || "").trim();
  if (!raw) return { hostAndPath: "", pathname: "", slug: "" };
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    const host = u.hostname.replace(/^www\./i, "").toLowerCase();
    const pathname = u.pathname.replace(/\/+$/, "").toLowerCase() || "/";
    const slug = pathname.split("/").filter(Boolean).pop() || "";
    return {
      hostAndPath: `${host}${pathname === "/" ? "" : pathname}`,
      pathname,
      slug,
    };
  } catch {
    const cleaned = raw
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./i, "")
      .split("?")[0]
      .split("#")[0]
      .replace(/\/+$/, "")
      .toLowerCase();
    const slashIdx = cleaned.indexOf("/");
    const pathname = slashIdx >= 0 ? cleaned.slice(slashIdx) || "/" : "/";
    const slug = pathname.split("/").filter(Boolean).pop() || "";
    return {
      hostAndPath: cleaned,
      pathname,
      slug,
    };
  }
}

export function computeCtrAndScoring(params: {
  position: number;
  ctr: number;
  impressions: number;
  clicks: number;
  wordCount: number;
  daysSinceModified: number;
}): {
  targetCtr: number;
  estPage1Clicks: number;
  estClickUplift: number;
  difficultyTier: RefreshDifficultyTier;
  easeMultiplier: number;
  freshnessBoost: number;
  priorityScore: number;
  editMode: RefreshEditMode;
} {
  const impressions = Math.max(0, Number(params.impressions || 0));
  const clicks = Math.max(0, Number(params.clicks || 0));
  const position = Math.max(1, Number(params.position || 50));
  const actualCtr =
    typeof params.ctr === "number" && params.ctr >= 0
      ? params.ctr
      : impressions > 0
        ? clicks / impressions
        : 0;

  const rPos = Math.max(1, Math.round(position));

  let targetCtr = 0.03;
  let easeMultiplier = 0.25;
  let difficultyTier: RefreshDifficultyTier = "Hard";

  if (rPos <= 3) {
    targetCtr = actualCtr < 0.10 ? 0.22 : actualCtr;
    easeMultiplier = 1.0;
    difficultyTier = actualCtr < 0.08 ? "Easy" : "Medium";
  } else if (rPos <= 10) {
    targetCtr = 0.12;
    easeMultiplier = 1.3;
    difficultyTier = "Easy";
  } else if (rPos <= 15) {
    targetCtr = 0.08;
    easeMultiplier = 1.0;
    difficultyTier = "Easy";
  } else if (rPos <= 30) {
    targetCtr = 0.05;
    easeMultiplier = 0.65;
    difficultyTier = "Medium";
  } else {
    targetCtr = 0.03;
    easeMultiplier = 0.25;
    difficultyTier = "Hard";
  }

  const estPage1Clicks = Math.round(impressions * targetCtr);
  const estClickUplift = Math.round(impressions * Math.max(0, targetCtr - actualCtr));
  const freshnessBoost = params.daysSinceModified > 180 ? 1.25 : 1.0;
  const priorityScore = Number((estClickUplift * easeMultiplier * freshnessBoost).toFixed(2));
  const editMode: RefreshEditMode =
    params.wordCount >= 900 && position <= 12 ? "SECTION_PATCH" : "FULL_REWRITE";

  return {
    targetCtr,
    estPage1Clicks,
    estClickUplift,
    difficultyTier,
    easeMultiplier,
    freshnessBoost,
    priorityScore,
    editMode,
  };
}

export function daysBetweenIsoAndNow(isoDate?: string, nowMs = Date.now()): number {
  if (!isoDate) return 0;
  const ts = Date.parse(isoDate);
  if (Number.isNaN(ts)) return 0;
  return Math.max(0, Math.floor((nowMs - ts) / (24 * 60 * 60 * 1000)));
}

export function scoreGscWpOpportunities(params: {
  siteId: string;
  siteName: string;
  wpItems: SyncedWpContentItem[];
  gscPages: GscCachedPageRow[];
  nowMs?: number;
}): RankRefreshOpportunity[] {
  const { siteId, siteName, wpItems, gscPages, nowMs = Date.now() } = params;

  const byHostAndPath = new Map<string, SyncedWpContentItem>();
  const byPathname = new Map<string, SyncedWpContentItem>();
  const bySlug = new Map<string, SyncedWpContentItem>();

  for (const item of wpItems) {
    const norm = normalizeUrlForJoin(item.link);
    if (norm.hostAndPath) byHostAndPath.set(norm.hostAndPath, item);
    if (norm.pathname && !byPathname.has(norm.pathname)) byPathname.set(norm.pathname, item);
    const slugKey = (item.slug || norm.slug || "").toLowerCase();
    if (slugKey && !bySlug.has(slugKey)) bySlug.set(slugKey, item);
  }

  const findWpMatch = (pageUrl: string): SyncedWpContentItem | undefined => {
    const norm = normalizeUrlForJoin(pageUrl);
    if (norm.hostAndPath && byHostAndPath.has(norm.hostAndPath)) {
      return byHostAndPath.get(norm.hostAndPath);
    }
    if (norm.pathname && byPathname.has(norm.pathname)) {
      return byPathname.get(norm.pathname);
    }
    if (norm.slug && bySlug.has(norm.slug)) {
      return bySlug.get(norm.slug);
    }
    return undefined;
  };

  // Build preliminary records (from GSC pages joined with WP metadata, plus unmatched WP items if zero GSC pages)
  const prelim: Array<{
    wpItem?: SyncedWpContentItem;
    gscRow: GscCachedPageRow;
  }> = [];

  const matchedWpIds = new Set<string>();

  for (const gscRow of gscPages) {
    const wpItem = findWpMatch(gscRow.page);
    if (wpItem) {
      matchedWpIds.add(`${wpItem.endpointBase}:${wpItem.wpPostId}`);
    }
    prelim.push({ wpItem, gscRow });
  }

  // Also include WP items not yet in GSC so users can still audit/refresh thin/old posts manually if needed (scored at 0 impressions)
  for (const wpItem of wpItems) {
    const key = `${wpItem.endpointBase}:${wpItem.wpPostId}`;
    if (matchedWpIds.has(key)) continue;
    prelim.push({
      wpItem,
      gscRow: {
        page: wpItem.link,
        clicks: 0,
        impressions: 0,
        ctr: 0,
        position: 50,
        topQueries: [],
      },
    });
  }

  // Cannibalization Map: shared query -> list of pages
  interface QueryPosting {
    normKey: string;
    url: string;
    title: string;
    wpPostId: string | null;
    position: number;
    impressions: number;
    clicks: number;
    queryImpressions: number;
  }

  const queryPostings = new Map<string, QueryPosting[]>();
  for (const entry of prelim) {
    const normKey = normalizeUrlForJoin(entry.gscRow.page).hostAndPath || entry.gscRow.page;
    const title = entry.wpItem?.title || entry.gscRow.page;
    const wpPostId = entry.wpItem?.wpPostId || null;
    for (const q of entry.gscRow.topQueries || []) {
      const qKey = String(q.query || "").trim().toLowerCase();
      if (!qKey) continue;
      const arr = queryPostings.get(qKey) || [];
      arr.push({
        normKey,
        url: entry.wpItem?.link || entry.gscRow.page,
        title,
        wpPostId,
        position: q.position || entry.gscRow.position,
        impressions: entry.gscRow.impressions,
        clicks: entry.gscRow.clicks,
        queryImpressions: q.impressions,
      });
      queryPostings.set(qKey, arr);
    }
  }

  const cannibalMap = new Map<string, Map<string, CannibalizationPeer>>();
  for (const [sharedQuery, postings] of queryPostings.entries()) {
    if (postings.length < 2) continue;
    // Flag when 2+ URLs share a top query with >500 impressions (either total query impressions >500 or at least one >500)
    const highImp = postings.some((p) => p.queryImpressions > 500);
    if (!highImp) continue;

    for (const self of postings) {
      let peerMap = cannibalMap.get(self.normKey);
      if (!peerMap) {
        peerMap = new Map<string, CannibalizationPeer>();
        cannibalMap.set(self.normKey, peerMap);
      }
      for (const other of postings) {
        if (other.normKey === self.normKey) continue;
        const existing = peerMap.get(other.normKey);
        if (!existing || other.queryImpressions > existing.queryImpressions) {
          peerMap.set(other.normKey, {
            url: other.url,
            title: other.title,
            wpPostId: other.wpPostId,
            position: Number(other.position.toFixed(1)),
            impressions: other.impressions,
            clicks: other.clicks,
            sharedQuery,
            queryImpressions: other.queryImpressions,
          });
        }
      }
    }
  }

  const opportunities: RankRefreshOpportunity[] = prelim.map(({ wpItem, gscRow }, idx) => {
    const url = wpItem?.link || gscRow.page;
    const norm = normalizeUrlForJoin(url);
    const wordCount = wpItem?.wordCount ?? 0;
    const daysSinceModified = wpItem ? daysBetweenIsoAndNow(wpItem.modified || wpItem.date, nowMs) : 0;

    const scoring = computeCtrAndScoring({
      position: gscRow.position,
      ctr: gscRow.ctr,
      impressions: gscRow.impressions,
      clicks: gscRow.clicks,
      wordCount,
      daysSinceModified,
    });

    const cannibalKey = normalizeUrlForJoin(gscRow.page).hostAndPath || gscRow.page;
    const peers = Array.from(cannibalMap.get(cannibalKey)?.values() || []).sort(
      (a, b) => b.queryImpressions - a.queryImpressions
    );

    return {
      id: wpItem ? `${siteId}_${wpItem.endpointBase}_${wpItem.wpPostId}` : `${siteId}_gsc_${idx}`,
      siteId,
      siteName,
      wpPostId: wpItem?.wpPostId || null,
      endpointBase: wpItem?.endpointBase || "posts",
      postType: wpItem?.postType || "post",
      slug: wpItem?.slug || norm.slug || "",
      url,
      title: wpItem?.title || decodeSlugToTitle(norm.slug || url),
      excerpt: wpItem?.excerpt || "",
      modified: wpItem?.modified || wpItem?.date || "",
      daysSinceModified,
      wordCount,
      headingsOutline: wpItem?.headingsOutline || [],
      first200Words: wpItem?.first200Words || "",
      shortcodes: wpItem?.shortcodes || [],
      clicks: gscRow.clicks,
      impressions: gscRow.impressions,
      ctr: Number(gscRow.ctr.toFixed(4)),
      position: Number(gscRow.position.toFixed(1)),
      topQueries: gscRow.topQueries || [],
      ...scoring,
      cannibalizationPeers: peers,
      unmatchedWp: !wpItem,
    };
  });

  // Sort by priorityScore descending, then impressions descending
  return opportunities.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    return b.impressions - a.impressions;
  });
}

function decodeSlugToTitle(slugOrUrl: string): string {
  const cleaned = slugOrUrl
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .pop() || slugOrUrl;
  return cleaned
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (m) => m.toUpperCase())
    .trim();
}

export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let current = "";
  let inQuotes = false;

  const text = String(csvText || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(current.trim());
        current = "";
      } else if (ch === "\n") {
        row.push(current.trim());
        if (row.some((cell) => cell.length > 0)) rows.push(row);
        row = [];
        current = "";
      } else if (ch === "\r") {
        // Ignore CR
      } else {
        current += ch;
      }
    }
  }
  row.push(current.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

function parseNumberCell(val?: string): number {
  const cleaned = String(val || "")
    .replace(/,/g, "")
    .replace(/%$/, "")
    .trim();
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function parseCtrCell(val?: string): number {
  const raw = String(val || "").trim();
  const num = parseNumberCell(raw);
  if (raw.includes("%") || num > 1) {
    return Number((num / 100).toFixed(4));
  }
  return Number(num.toFixed(4));
}

export function parseGscCsvUpload(csvText: string, siteUrl?: string): GscCachedPageRow[] {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return [];

  const header = rows[0].map((h) => h.toLowerCase());
  const pageIdx = header.findIndex((h) => h === "page" || h === "top pages" || h === "url" || h.includes("page"));
  const queryIdx = header.findIndex((h) => h === "query" || h === "top queries" || h.includes("query"));
  const clicksIdx = header.findIndex((h) => h.includes("click"));
  const impIdx = header.findIndex((h) => h.includes("impression"));
  const ctrIdx = header.findIndex((h) => h === "ctr" || h.includes("ctr"));
  const posIdx = header.findIndex((h) => h.includes("position") || h === "pos");

  if (pageIdx < 0 || impIdx < 0) {
    throw new Error("CSV must include Page (or Top pages) and Impressions columns.");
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

  const normalizedOrigin = (() => {
    try {
      if (!siteUrl) return "";
      const u = new URL(/^https?:\/\//i.test(siteUrl) ? siteUrl : `https://${siteUrl}`);
      return u.origin;
    } catch {
      return "";
    }
  })();

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    let page = (r[pageIdx] || "").trim();
    if (!page) continue;
    if (!/^https?:\/\//i.test(page) && normalizedOrigin) {
      page = `${normalizedOrigin}${page.startsWith("/") ? "" : "/"}${page}`;
    }

    const clicks = clicksIdx >= 0 ? parseNumberCell(r[clicksIdx]) : 0;
    const impressions = impIdx >= 0 ? parseNumberCell(r[impIdx]) : 0;
    const pos = posIdx >= 0 ? Math.max(1, parseNumberCell(r[posIdx])) : 15;
    const ctr =
      ctrIdx >= 0 && r[ctrIdx]
        ? parseCtrCell(r[ctrIdx])
        : impressions > 0
          ? clicks / impressions
          : 0;
    const query = queryIdx >= 0 ? (r[queryIdx] || "").trim() : "";

    const existing = byPage.get(page) || {
      page,
      clicks: 0,
      impressions: 0,
      weightedPosSum: 0,
      queries: [],
    };

    if (query) {
      existing.clicks += clicks;
      existing.impressions += impressions;
      existing.weightedPosSum += pos * Math.max(1, impressions);
      existing.queries.push({
        query,
        clicks,
        impressions,
        ctr,
        position: pos,
      });
    } else {
      // Summary row without query
      existing.clicks = Math.max(existing.clicks, clicks);
      existing.impressions = Math.max(existing.impressions, impressions);
      existing.weightedPosSum = pos * Math.max(1, impressions);
    }

    byPage.set(page, existing);
  }

  const result: GscCachedPageRow[] = [];
  for (const entry of byPage.values()) {
    const impressions = Math.max(0, Math.round(entry.impressions));
    const clicks = Math.max(0, Math.round(entry.clicks));
    const position =
      impressions > 0
        ? Number((entry.weightedPosSum / impressions).toFixed(1))
        : Number((entry.weightedPosSum || 20).toFixed(1));
    const ctr = impressions > 0 ? Number((clicks / impressions).toFixed(4)) : 0;

    result.push({
      page: entry.page,
      clicks,
      impressions,
      ctr,
      position,
      topQueries: entry.queries
        .sort((a, b) => b.impressions - a.impressions)
        .slice(0, 8),
    });
  }

  return result.sort((a, b) => b.impressions - a.impressions).slice(0, 1500);
}

export interface CustomBatchEntry {
  urlOrSlug: string;
  topic?: string;
  factSheet?: string;
  editMode?: RefreshEditMode;
}

export function parseCustomBatchInput(rawInput: string): CustomBatchEntry[] {
  const text = String(rawInput || "").trim();
  if (!text) return [];

  const firstLine = text.split(/\r?\n/)[0]?.toLowerCase() || "";
  const looksLikeCsv =
    firstLine.includes(",") &&
    (firstLine.includes("url") || firstLine.includes("slug") || firstLine.includes("topic"));

  if (looksLikeCsv) {
    const rows = parseCsvRows(text);
    if (rows.length < 2) return [];
    const header = rows[0].map((h) => h.toLowerCase());
    const urlIdx = header.findIndex((h) => h.includes("url") || h.includes("slug") || h === "link");
    const topicIdx = header.findIndex((h) => h.includes("topic") || h.includes("title"));
    const factIdx = header.findIndex((h) => h.includes("fact") || h.includes("note") || h.includes("context"));
    const modeIdx = header.findIndex((h) => h.includes("mode"));

    const entries: CustomBatchEntry[] = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const urlOrSlug = (urlIdx >= 0 ? r[urlIdx] : r[0] || "").trim();
      if (!urlOrSlug) continue;
      const modeRaw = modeIdx >= 0 ? (r[modeIdx] || "").trim().toUpperCase() : "";
      const editMode: RefreshEditMode | undefined =
        modeRaw === "SECTION_PATCH" || modeRaw === "FULL_REWRITE"
          ? (modeRaw as RefreshEditMode)
          : undefined;
      entries.push({
        urlOrSlug,
        topic: topicIdx >= 0 ? (r[topicIdx] || "").trim() : undefined,
        factSheet: factIdx >= 0 ? (r[factIdx] || "").trim() : undefined,
        editMode,
      });
    }
    return entries;
  }

  // Plain newline or pipe-separated lines: url | optional factSheet
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .map((line) => {
      const parts = line.split("|").map((p) => p.trim());
      return {
        urlOrSlug: parts[0],
        factSheet: parts.slice(1).join(" | ") || undefined,
      };
    });
}

function wrapSectionBlock(attrName: string, html: string): string {
  const trimmed = String(html || "").trim();
  if (!trimmed) return "";
  if (trimmed.includes(attrName)) return trimmed;
  return `<div ${attrName}="true">\n${trimmed}\n</div>`;
}

function stripExistingPatchBlock(html: string, attrName: string): string {
  const regex = new RegExp(
    `<div\\b[^>]*${attrName}=["']true["'][^>]*>[\\s\\S]*?<\\/div>\\s*`,
    "gi"
  );
  return html.replace(regex, "");
}

/**
 * Merges Stage B SECTION_PATCH blocks into existing WordPress HTML cleanly,
 * replacing any prior EduAuto patch containers while preserving all original body paragraphs and [shortcodes].
 */
export function mergeSectionPatchIntoHtml(
  originalHtml: string,
  patch: RankRefreshSectionPatchOutput
): string {
  let html = String(originalHtml || "");

  // Idempotently strip prior EduAuto section-patch blocks if re-run
  html = stripExistingPatchBlock(html, "data-eduauto-answer-summary");
  html = stripExistingPatchBlock(html, "data-eduauto-refresh-section");
  html = stripExistingPatchBlock(html, "data-eduauto-refresh-faq");
  html = stripExistingPatchBlock(html, "data-eduauto-refresh-links");

  const answerBlock = wrapSectionBlock("data-eduauto-answer-summary", patch.answerSummaryHtml);
  const tableOrSectionBlock = wrapSectionBlock(
    "data-eduauto-refresh-section",
    patch.updatedTableOrSectionHtml
  );
  const faqBlock = wrapSectionBlock("data-eduauto-refresh-faq", patch.faqBlockHtml);
  const linksBlock = wrapSectionBlock("data-eduauto-refresh-links", patch.internalLinksBlockHtml);

  // 1. Insert answerSummaryHtml immediately after the first </p> (or prepend if none)
  if (answerBlock) {
    const firstPClose = html.search(/<\/p>/i);
    if (firstPClose !== -1) {
      const insertAt = firstPClose + 4;
      html = `${html.slice(0, insertAt)}\n\n${answerBlock}\n\n${html.slice(insertAt)}`;
    } else {
      html = `${answerBlock}\n\n${html}`;
    }
  }

  // 2. Append updated section/table, FAQ, and internal links before trailing community CTA or JSON-LD script
  const trailingParts = [tableOrSectionBlock, faqBlock, linksBlock].filter(Boolean);
  if (trailingParts.length > 0) {
    const trailingPayload = trailingParts.join("\n\n");
    const ctaIdx = html.search(/<div\b[^>]*class=["'][^"']*eduauto-community-cta[^"']*["'][^>]*>/i);
    const ldJsonIdx = html.search(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>/i);
    const candidates = [ctaIdx, ldJsonIdx].filter((n) => n >= 0);
    if (candidates.length > 0) {
      const insertAt = Math.min(...candidates);
      html = `${html.slice(0, insertAt).trimEnd()}\n\n${trailingPayload}\n\n${html.slice(insertAt)}`;
    } else {
      html = `${html.trimEnd()}\n\n${trailingPayload}`;
    }
  }

  return html.trim();
}

export function preserveShortcodesInHtml(
  rewrittenHtml: string,
  originalShortcodes: string[]
): { html: string; restoredShortcodes: string[] } {
  let out = String(rewrittenHtml || "");
  const restoredShortcodes: string[] = [];

  for (const sc of originalShortcodes || []) {
    const cleanSc = String(sc || "").trim();
    if (!cleanSc) continue;
    if (!out.includes(cleanSc)) {
      restoredShortcodes.push(cleanSc);
    }
  }

  if (restoredShortcodes.length > 0) {
    const block = `\n\n<div data-eduauto-preserved-shortcodes="true">\n${restoredShortcodes.join("\n")}\n</div>`;
    const ldJsonIdx = out.search(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>/i);
    if (ldJsonIdx >= 0) {
      out = `${out.slice(0, ldJsonIdx).trimEnd()}${block}\n\n${out.slice(ldJsonIdx)}`;
    } else {
      out = `${out.trimEnd()}${block}`;
    }
  }

  return { html: out, restoredShortcodes };
}
