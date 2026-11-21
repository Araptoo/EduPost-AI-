import { PublisherProfile, WPSite } from "../types";
import { EditorialPostType } from "./editorialConfig";

export const DEFAULT_PUBLISHER_ID = "fred_araptoo";

const PUBLISHERS_STORAGE_KEY = "eduauto_publishers_v1";
const SELECTED_PUBLISHER_STORAGE_KEY = "eduauto_selected_publisher_v1";

export const DEFAULT_NEWS_FOOTER = `---
*Compiled and reviewed for {{SITE_NAME}} by Fred ArapToo (B.Ed. Science, Egerton University; M.Ed. Education Administration candidate, University of Kabianga; Experience AI Certified Educator; secondary school science educator with 15+ years of experience).*

**More resources:** [Teacher.co.ke](https://teacher.co.ke) | [Education.co.ke](https://education.co.ke) | [Teacher.ac](https://teacher.ac) | [CareerMap.co.ke](https://careermap.co.ke) | [ShuleMax.co.ke](https://shulemax.co.ke)`;

export const DEFAULT_GUIDE_FOOTER = `---
*Compiled and reviewed for {{SITE_NAME}} by Fred ArapToo (B.Ed. Physics & Chemistry, Egerton University; M.Ed. Education Administration candidate, University of Kabianga; Experience AI Certified Educator — Google DeepMind, Raspberry Pi Foundation & YSK, 2025; national KSEF facilitator, patron and evaluator; EdTech and open-access education platforms innovator; secondary school science educator with 15+ years of experience).*

**Looking for more resources?**
- Revision & past papers: [Teacher.co.ke](https://teacher.co.ke) | [Education.co.ke](https://education.co.ke) | [Teacher.ac](https://teacher.ac)
- Career pathways & university placement guide: [CareerMap.co.ke](https://careermap.co.ke)
- School management systems & related digital applications: Contact us via [Teacher.co.ke](https://teacher.co.ke) or [ShuleMax.co.ke](https://shulemax.co.ke)`;

export const DEFAULT_PUBLISHERS: PublisherProfile[] = [
  {
    id: DEFAULT_PUBLISHER_ID,
    display_name: "Fred ArapToo",
    expertise_summary:
      "B.Ed. Physics & Chemistry (Egerton University); M.Ed. Education Administration candidate (University of Kabianga); Experience AI Certified Educator; national KSEF facilitator, patron and evaluator; secondary school science educator with 15+ years of experience.",
    wp_author_ids: {
      "Teacher.co.ke": 2,
      "Teacher.ac": 2,
      "Education.co.ke": 2,
    },
    news_footer: DEFAULT_NEWS_FOOTER,
    guide_footer: DEFAULT_GUIDE_FOOTER,
  },
];

function clonePublishers(list: PublisherProfile[]): PublisherProfile[] {
  return list.map((p) => ({
    ...p,
    wp_author_ids: { ...(p.wp_author_ids || {}) },
  }));
}

export function normalizePublisherProfile(input: Partial<PublisherProfile> & { id: string }): PublisherProfile {
  const authorIds: Record<string, number> = {};
  if (input.wp_author_ids && typeof input.wp_author_ids === "object") {
    for (const [site, rawId] of Object.entries(input.wp_author_ids)) {
      const parsed = Number(rawId);
      if (Number.isFinite(parsed) && parsed > 0) {
        authorIds[site] = Math.floor(parsed);
      }
    }
  }

  return {
    id: input.id.trim(),
    display_name: (input.display_name || input.id).trim(),
    expertise_summary: (input.expertise_summary || "").trim(),
    wp_author_ids: authorIds,
    news_footer: (input.news_footer || "").trim(),
    guide_footer: (input.guide_footer || "").trim(),
  };
}

export function loadPublishers(settingsPublishers?: PublisherProfile[]): PublisherProfile[] {
  if (Array.isArray(settingsPublishers) && settingsPublishers.length > 0) {
    return settingsPublishers.map((p) => normalizePublisherProfile(p));
  }

  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(PUBLISHERS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((p: any) => normalizePublisherProfile(p));
        }
      }
    }
  } catch (err) {
    console.warn("Failed to load publishers from localStorage:", err);
  }

  return clonePublishers(DEFAULT_PUBLISHERS);
}

export function savePublishers(publishers: PublisherProfile[]): PublisherProfile[] {
  const normalized = (publishers.length > 0 ? publishers : DEFAULT_PUBLISHERS).map((p) =>
    normalizePublisherProfile(p)
  );
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(PUBLISHERS_STORAGE_KEY, JSON.stringify(normalized));
    }
  } catch (err) {
    console.warn("Failed to save publishers to localStorage:", err);
  }
  return normalized;
}

export function getSelectedPublisherId(fallbackId?: string): string {
  try {
    if (typeof localStorage !== "undefined") {
      const stored = localStorage.getItem(SELECTED_PUBLISHER_STORAGE_KEY);
      if (stored && stored.trim()) return stored.trim();
    }
  } catch {
    // Ignore storage read failure
  }
  return fallbackId?.trim() || DEFAULT_PUBLISHER_ID;
}

export function saveSelectedPublisherId(publisherId: string): void {
  try {
    if (typeof localStorage !== "undefined" && publisherId) {
      localStorage.setItem(SELECTED_PUBLISHER_STORAGE_KEY, publisherId);
    }
  } catch {
    // Ignore storage write failure
  }
}

export function resolvePublisherById(
  publisherId?: string | null,
  customPublishers?: PublisherProfile[]
): PublisherProfile {
  const registry = loadPublishers(customPublishers);
  if (publisherId) {
    const match = registry.find((p) => p.id === publisherId);
    if (match) return match;
  }
  const defaultMatch = registry.find((p) => p.id === DEFAULT_PUBLISHER_ID);
  return defaultMatch || registry[0] || clonePublishers(DEFAULT_PUBLISHERS)[0];
}

export function resolvePublisherFooter(
  publisher: PublisherProfile,
  postType: EditorialPostType,
  siteName?: string | null
): string {
  const safeSiteName = (siteName || "Teacher.co.ke").trim() || "Teacher.co.ke";
  const template =
    postType === "news"
      ? publisher.news_footer || publisher.guide_footer || DEFAULT_NEWS_FOOTER
      : publisher.guide_footer || publisher.news_footer || DEFAULT_GUIDE_FOOTER;

  return template.replace(/\{\{\s*SITE_NAME\s*\}\}/gi, safeSiteName).trim();
}

/**
 * Strips any accidental trailing author footer emitted by the LLM and deterministically appends
 * the publisher's resolved Markdown footer onto `article_markdown`.
 */
export function appendPublisherFooterToMarkdown(
  markdownBody: string,
  publisher: PublisherProfile,
  postType: EditorialPostType,
  siteName?: string | null
): string {
  let cleanBody = (markdownBody || "").replace(/\r\n/g, "\n").trim();

  // Guard against any trailing --- + "Compiled and reviewed" / "Looking for more resources" block
  cleanBody = cleanBody.replace(
    /\n+(?:---|\*\*\*|___)\s*\n+\*?Compiled and reviewed[\s\S]*$/i,
    ""
  ).trim();
  cleanBody = cleanBody.replace(
    /\n+\*?Compiled and reviewed for[^\n]+[\s\S]*$/i,
    ""
  ).trim();

  const resolvedFooter = resolvePublisherFooter(publisher, postType, siteName);
  if (!resolvedFooter) return cleanBody;
  if (!cleanBody) return resolvedFooter;

  return `${cleanBody}\n\n${resolvedFooter}`;
}

/**
 * Resolves the WordPress user/author ID for a publisher given the target WP site and/or editorial site name.
 */
export function resolveWpAuthorId(
  publisher?: PublisherProfile | null,
  targetSite?: Pick<WPSite, "name" | "wpUrl"> | null,
  versionSiteName?: string | null
): number | undefined {
  if (!publisher || !publisher.wp_author_ids) return undefined;

  const map = publisher.wp_author_ids;
  const entries = Object.entries(map).filter(
    ([, id]) => typeof id === "number" && Number.isInteger(id) && id > 0
  );
  if (entries.length === 0) return undefined;

  // 1. Exact key matches against versionSiteName or targetSite.name
  const candidates = [versionSiteName, targetSite?.name].filter(
    (v): v is string => typeof v === "string" && v.trim().length > 0
  );
  for (const cand of candidates) {
    const exact = map[cand.trim()];
    if (typeof exact === "number" && Number.isInteger(exact) && exact > 0) {
      return exact;
    }
    const ciMatch = entries.find(([k]) => k.toLowerCase() === cand.trim().toLowerCase());
    if (ciMatch) return ciMatch[1];
  }

  // 2. Hostname / domain substring match against wpUrl and site name
  const haystacks = [targetSite?.wpUrl, targetSite?.name, versionSiteName]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, ""));

  for (const hay of haystacks) {
    for (const [siteKey, authorId] of entries) {
      const normalizedKey = siteKey.toLowerCase().replace(/^www\./, "");
      if (hay.includes(normalizedKey) || normalizedKey.includes(hay.split("/")[0])) {
        return authorId;
      }
    }
  }

  return undefined;
}
