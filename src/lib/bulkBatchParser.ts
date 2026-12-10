import { EditorialPostType } from "./editorialConfig";
import { ScheduledBulkBatchItem } from "../types";

export const BULK_BATCH_CSV_COLUMNS = [
  "Publish_Date_Time_EAT",
  "Site_Name",
  "Post_Type",
  "Target_Words",
  "Article_Title",
  "Primary_Keyword",
  "Secondary_Keywords",
  "FAQ_Prompts",
  "Internal_Link_Target",
  "Batch_Fact_Sheet",
] as const;

export interface ParsedBulkBatchResult {
  items: ScheduledBulkBatchItem[];
  format: "csv" | "json" | "empty";
  errors: string[];
  pillarCount: number;
  scheduledCount: number;
}

/**
 * Parses an EAT timestamp string like "2026-12-11 08:00" or "2026-12-11T08:00:00+03:00"
 * into an explicit ISO-8601 +03:00 string, epoch ms, and YYYY-MM-DD cluster key.
 */
export function parseEatDateTime(raw?: string | null): {
  scheduledAtIso?: string;
  scheduledAtMs?: number;
  dateClusterKey?: string;
} {
  const val = String(raw || "").trim();
  if (!val) return {};

  // Match "YYYY-MM-DD HH:mm" or "YYYY-MM-DD HH:mm:ss" or "YYYY-MM-DDTHH:mm(:ss)" without offset
  const localMatch = val.match(
    /^(\d{4}-\d{2}-\d{2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?$/
  );
  if (localMatch) {
    const [, datePart, hhRaw, mm, ssRaw] = localMatch;
    const hh = hhRaw.padStart(2, "0");
    const ss = (ssRaw || "00").padStart(2, "0");
    const iso = `${datePart}T${hh}:${mm}:${ss}+03:00`;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) {
      return {
        scheduledAtIso: iso,
        scheduledAtMs: ms,
        dateClusterKey: datePart,
      };
    }
  }

  // Already includes timezone offset or Z
  const parsedMs = Date.parse(val);
  if (Number.isFinite(parsedMs)) {
    const dateClusterKey = val.match(/^(\d{4}-\d{2}-\d{2})/)?.[1] ||
      new Date(parsedMs + 3 * 3600 * 1000).toISOString().slice(0, 10);
    // Preserve explicit offset if supplied, otherwise represent in +03:00
    const hasOffset = /(?:Z|[+-]\d{2}:\d{2})$/i.test(val);
    const iso = hasOffset
      ? val
      : `${new Date(parsedMs + 3 * 3600 * 1000).toISOString().slice(0, 19)}+03:00`;
    return {
      scheduledAtIso: iso,
      scheduledAtMs: parsedMs,
      dateClusterKey,
    };
  }

  return {};
}

export function normalizeBatchPostType(raw?: string | null, targetWords?: number): EditorialPostType {
  const clean = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (clean === "news" || clean === "news_brief" || clean === "news_update") return "news";
  if (
    clean === "evergreen" ||
    clean === "evergreen_pillar" ||
    clean === "pillar" ||
    clean === "policy_analysis"
  ) {
    return "evergreen";
  }
  if (clean === "how_to" || clean === "how_to_guide" || clean === "guide" || clean === "seo_article") {
    return "how_to";
  }
  return targetWords && targetWords >= 1600 ? "evergreen" : "how_to";
}

export function isSelfPillarTarget(target?: string | null): boolean {
  const clean = String(target || "").trim().toUpperCase();
  return clean === "SELF_PILLAR" || clean === "PILLAR" || clean === "SELF";
}

export function getBatchClusterKey(item: Pick<ScheduledBulkBatchItem, "siteName" | "dateClusterKey" | "publishDateTimeEat">): string {
  const site = (item.siteName || "default").trim().toLowerCase();
  const dateKey =
    item.dateClusterKey ||
    parseEatDateTime(item.publishDateTimeEat).dateClusterKey ||
    "unscheduled";
  return `${site}__${dateKey}`;
}

/**
 * Returns row execution indices ordering all SELF_PILLAR items first so pillar URLs
 * lock before child cluster articles run, while preserving original array indices for UI/storage.
 */
export function buildBatchExecutionOrder(items: ScheduledBulkBatchItem[]): number[] {
  const pillarIndices: number[] = [];
  const childIndices: number[] = [];

  items.forEach((item, idx) => {
    if (isSelfPillarTarget(item.internalLinkTarget)) {
      pillarIndices.push(idx);
    } else {
      childIndices.push(idx);
    }
  });

  return [...pillarIndices, ...childIndices];
}

/**
 * RFC-4180 compliant CSV parser handling quoted commas, escaped quotes (""), and multiline cells.
 */
function parseCsvRows(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field);
        field = "";
      } else if (ch === "\n") {
        row.push(field);
        if (row.some((c) => c.trim().length > 0)) {
          rows.push(row);
        }
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
  }

  row.push(field);
  if (row.some((c) => c.trim().length > 0)) {
    rows.push(row);
  }

  return rows;
}

function normalizeHeaderKey(header: string): string {
  return header.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function mapRawRecordToBatchItem(
  record: Record<string, any>,
  rowIndex: number
): { item?: ScheduledBulkBatchItem; error?: string } {
  const byNorm = new Map<string, any>();
  for (const [k, v] of Object.entries(record)) {
    byNorm.set(normalizeHeaderKey(k), v);
  }

  const pick = (...aliases: string[]): string => {
    for (const a of aliases) {
      const val = byNorm.get(normalizeHeaderKey(a));
      if (val !== undefined && val !== null && String(val).trim() !== "") {
        return String(val).trim();
      }
    }
    return "";
  };

  const articleTitle = pick("Article_Title", "title", "topic", "articleTitle");
  if (!articleTitle) {
    return { error: `Row ${rowIndex + 1}: Missing Article_Title / title.` };
  }

  const rawWords = pick("Target_Words", "targetWordCount", "targetWords", "words", "word_count");
  const parsedWords = rawWords ? Number(rawWords.replace(/[^0-9]/g, "")) : undefined;
  const targetWordCount =
    parsedWords && Number.isFinite(parsedWords) && parsedWords >= 300
      ? Math.min(5000, Math.round(parsedWords))
      : undefined;

  const publishRaw = pick(
    "Publish_Date_Time_EAT",
    "publishAt",
    "publish_at",
    "scheduledAt",
    "publishDate",
    "date"
  );
  const { scheduledAtIso, scheduledAtMs, dateClusterKey } = parseEatDateTime(publishRaw);
  const postTypeRaw = pick("Post_Type", "postType", "type", "purpose");
  const postType = normalizeBatchPostType(postTypeRaw, targetWordCount);
  const siteName = pick("Site_Name", "siteName", "site") || undefined;
  const primaryKeyword = pick("Primary_Keyword", "primaryKeyword", "targetKeyword", "keyword") || undefined;
  const secondaryKeywords = pick("Secondary_Keywords", "secondaryKeywords") || undefined;
  const faqPrompts = pick("FAQ_Prompts", "faqPrompts", "faqs") || undefined;
  const internalLinkTarget = pick("Internal_Link_Target", "internalLinkTarget", "pillarUrl", "pillar_link") || undefined;
  const batchFactSheet = pick("Batch_Fact_Sheet", "batchFactSheet", "rawFacts", "factSheet", "facts") || undefined;

  return {
    item: {
      rowIndex,
      publishDateTimeEat: publishRaw || undefined,
      scheduledAtIso,
      scheduledAtMs,
      dateClusterKey,
      siteName,
      postType,
      targetWordCount,
      articleTitle,
      primaryKeyword,
      secondaryKeywords,
      faqPrompts,
      internalLinkTarget,
      batchFactSheet,
    },
  };
}

export function parseBulkBatchInput(rawInput: string): ParsedBulkBatchResult {
  const trimmed = (rawInput || "").trim();
  if (!trimmed) {
    return { items: [], format: "empty", errors: [], pillarCount: 0, scheduledCount: 0 };
  }

  const errors: string[] = [];
  const items: ScheduledBulkBatchItem[] = [];

  // JSON array or { items: [...] } support
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.items)
          ? parsed.items
          : Array.isArray(parsed?.rows)
            ? parsed.rows
            : null;
      if (arr) {
        arr.forEach((obj: any, idx: number) => {
          if (!obj || typeof obj !== "object") return;
          const mapped = mapRawRecordToBatchItem(obj, idx);
          if (mapped.item) items.push(mapped.item);
          if (mapped.error) errors.push(mapped.error);
        });
        return {
          items,
          format: "json",
          errors,
          pillarCount: items.filter((i) => isSelfPillarTarget(i.internalLinkTarget)).length,
          scheduledCount: items.filter((i) => Boolean(i.scheduledAtIso)).length,
        };
      }
    } catch (err: any) {
      return {
        items: [],
        format: "json",
        errors: [`Invalid JSON batch: ${err?.message || "parse error"}`],
        pillarCount: 0,
        scheduledCount: 0,
      };
    }
  }

  // CSV parsing
  const rows = parseCsvRows(trimmed);
  if (rows.length < 2) {
    return {
      items: [],
      format: "csv",
      errors: ["CSV must include a header row and at least one data row."],
      pillarCount: 0,
      scheduledCount: 0,
    };
  }

  const headers = rows[0];
  const hasTitleHeader = headers.some((h) =>
    ["articletitle", "title", "topic"].includes(normalizeHeaderKey(h))
  );
  if (!hasTitleHeader) {
    return {
      items: [],
      format: "csv",
      errors: ["Missing required CSV column header: Article_Title (or title/topic)."],
      pillarCount: 0,
      scheduledCount: 0,
    };
  }

  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    const record: Record<string, string> = {};
    headers.forEach((h, cIdx) => {
      record[h] = cells[cIdx] ?? "";
    });
    const mapped = mapRawRecordToBatchItem(record, items.length);
    if (mapped.item) items.push(mapped.item);
    if (mapped.error) errors.push(mapped.error);
  }

  return {
    items,
    format: "csv",
    errors,
    pillarCount: items.filter((i) => isSelfPillarTarget(i.internalLinkTarget)).length,
    scheduledCount: items.filter((i) => Boolean(i.scheduledAtIso)).length,
  };
}
