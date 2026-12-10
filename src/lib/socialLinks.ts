import { CommunitySocialLinks, CustomSocialLink, WPSettings, WPSite } from "../types";

export interface ResolvedSocialLinkItem {
  key: string;
  platform: string;
  label: string;
  url: string;
  bgColor: string;
  textColor: string;
  borderColor: string;
}

function escapeHtml(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function normalizeSocialUrl(raw?: string | null): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed || trimmed === "#") return "";
  if (/^(javascript|data|mailto|tel):/i.test(trimmed)) return "";
  const withProto = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.startsWith("//")
      ? `https:${trimmed}`
      : `https://${trimmed.replace(/^\/+/, "")}`;
  try {
    const parsed = new URL(withProto);
    if (!parsed.hostname || !parsed.hostname.includes(".")) return "";
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

export function resolveEffectiveSocialLinks(
  settings?: Pick<WPSettings, "communitySocialLinks"> | null,
  site?: Pick<WPSite, "communitySocialLinks"> | null
): CommunitySocialLinks {
  const globalLinks = settings?.communitySocialLinks || {};
  const siteLinks = site?.communitySocialLinks || {};

  const pickUrl = (siteVal?: string, globalVal?: string) => {
    const sNorm = normalizeSocialUrl(siteVal);
    if (sNorm) return sNorm;
    return normalizeSocialUrl(globalVal);
  };

  const pickText = (siteVal?: string, globalVal?: string) => {
    const s = String(siteVal || "").trim();
    if (s) return s;
    const g = String(globalVal || "").trim();
    return g || undefined;
  };

  // Combine customLinks: site overrides matching label (case-insensitive) or appends distinct links
  const mergedCustomMap = new Map<string, CustomSocialLink>();
  for (const item of globalLinks.customLinks || []) {
    const cleanUrl = normalizeSocialUrl(item?.url);
    const cleanLabel = String(item?.label || "").trim();
    if (!cleanUrl) continue;
    const key = (cleanLabel || cleanUrl).toLowerCase();
    mergedCustomMap.set(key, {
      id: item.id || key,
      label: cleanLabel || cleanUrl.replace(/^https?:\/\/(www\.)?/i, "").split("/")[0],
      url: cleanUrl,
    });
  }
  for (const item of siteLinks.customLinks || []) {
    const cleanUrl = normalizeSocialUrl(item?.url);
    const cleanLabel = String(item?.label || "").trim();
    if (!cleanUrl) continue;
    const key = (cleanLabel || cleanUrl).toLowerCase();
    mergedCustomMap.set(key, {
      id: item.id || key,
      label: cleanLabel || cleanUrl.replace(/^https?:\/\/(www\.)?/i, "").split("/")[0],
      url: cleanUrl,
    });
  }

  return {
    facebookGroupUrl: pickUrl(siteLinks.facebookGroupUrl, globalLinks.facebookGroupUrl),
    facebookGroupLabel: pickText(siteLinks.facebookGroupLabel, globalLinks.facebookGroupLabel),
    facebookPageUrl: pickUrl(siteLinks.facebookPageUrl, globalLinks.facebookPageUrl),
    twitterUrl: pickUrl(siteLinks.twitterUrl, globalLinks.twitterUrl),
    youtubeUrl: pickUrl(siteLinks.youtubeUrl, globalLinks.youtubeUrl),
    telegramUrl: pickUrl(siteLinks.telegramUrl, globalLinks.telegramUrl),
    whatsappUrl: pickUrl(siteLinks.whatsappUrl, globalLinks.whatsappUrl),
    instagramUrl: pickUrl(siteLinks.instagramUrl, globalLinks.instagramUrl),
    tiktokUrl: pickUrl(siteLinks.tiktokUrl, globalLinks.tiktokUrl),
    linkedinUrl: pickUrl(siteLinks.linkedinUrl, globalLinks.linkedinUrl),
    customLinks: Array.from(mergedCustomMap.values()),
    ctaHeading: pickText(siteLinks.ctaHeading, globalLinks.ctaHeading),
    ctaDescription: pickText(siteLinks.ctaDescription, globalLinks.ctaDescription),
  };
}

export function getFilledSocialLinkItems(links?: CommunitySocialLinks | null): ResolvedSocialLinkItem[] {
  if (!links) return [];
  const items: ResolvedSocialLinkItem[] = [];
  const seenUrls = new Set<string>();

  const pushIfValid = (
    key: string,
    platform: string,
    label: string,
    rawUrl: string | undefined,
    bgColor: string,
    textColor: string,
    borderColor: string
  ) => {
    const url = normalizeSocialUrl(rawUrl);
    if (!url) return;
    const norm = url.toLowerCase().replace(/\/+$/, "");
    if (seenUrls.has(norm)) return;
    seenUrls.add(norm);
    items.push({ key, platform, label, url, bgColor, textColor, borderColor });
  };

  pushIfValid(
    "facebook_group",
    "Facebook Group",
    (links.facebookGroupLabel || "").trim() || "Join Facebook Group",
    links.facebookGroupUrl,
    "#1877F2",
    "#FFFFFF",
    "#1464D0"
  );
  pushIfValid(
    "facebook_page",
    "Facebook Page",
    "Follow Facebook Page",
    links.facebookPageUrl,
    "#EFF6FF",
    "#1D4ED8",
    "#BFDBFE"
  );
  pushIfValid(
    "whatsapp",
    "WhatsApp",
    "Join WhatsApp Channel",
    links.whatsappUrl,
    "#16A34A",
    "#FFFFFF",
    "#15803D"
  );
  pushIfValid(
    "telegram",
    "Telegram",
    "Join Telegram Channel",
    links.telegramUrl,
    "#0284C7",
    "#FFFFFF",
    "#0369A1"
  );
  pushIfValid(
    "youtube",
    "YouTube",
    "Subscribe on YouTube",
    links.youtubeUrl,
    "#DC2626",
    "#FFFFFF",
    "#B91C1C"
  );
  pushIfValid(
    "twitter",
    "X (Twitter)",
    "Follow on X",
    links.twitterUrl,
    "#0F172A",
    "#FFFFFF",
    "#1E293B"
  );
  pushIfValid(
    "instagram",
    "Instagram",
    "Follow on Instagram",
    links.instagramUrl,
    "#FDF2F8",
    "#BE185D",
    "#FBCFE8"
  );
  pushIfValid(
    "tiktok",
    "TikTok",
    "Follow on TikTok",
    links.tiktokUrl,
    "#F8FAFC",
    "#0F172A",
    "#CBD5E1"
  );
  pushIfValid(
    "linkedin",
    "LinkedIn",
    "Connect on LinkedIn",
    links.linkedinUrl,
    "#0A66C2",
    "#FFFFFF",
    "#004182"
  );

  for (const custom of links.customLinks || []) {
    const cleanLabel = String(custom?.label || "").trim() || "Community Link";
    pushIfValid(
      `custom_${custom?.id || cleanLabel}`,
      cleanLabel,
      cleanLabel,
      custom?.url,
      "#F1F5F9",
      "#1E293B",
      "#CBD5E1"
    );
  }

  return items;
}

export function buildCommunityCtaHtml(
  links?: CommunitySocialLinks | null,
  siteName?: string
): string {
  const items = getFilledSocialLinkItems(links);
  if (items.length === 0) return "";

  const heading = (links?.ctaHeading || "").trim() || "Join Our Learning Community";
  const cleanSite = (siteName || "").trim();
  const description =
    (links?.ctaDescription || "").trim() ||
    (cleanSite
      ? `Get instant alerts whenever new ${cleanSite} revision notes, assessments, and curriculum updates are uploaded:`
      : "Get instant updates on new CBC revision notes, assessments, schemes of work, and teaching guides across our official channels:");

  const buttonsHtml = items
    .map(
      (item) =>
        `    <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:9px 15px;border-radius:8px;background:${item.bgColor};color:${item.textColor};border:1px solid ${item.borderColor};font-weight:700;font-size:14px;line-height:1.25;text-decoration:none;">${escapeHtml(item.label)}</a>`
    )
    .join("\n");

  return `<div class="eduauto-community-cta" data-community-cta="true" style="margin:24px 0;padding:18px 20px;border-radius:12px;background:#f8fafc;border:1px solid #cbd5e1;border-left:4px solid #0284c7;">
  <h3 style="margin:0 0 8px 0;font-size:18px;font-weight:700;color:#0f172a;">${escapeHtml(heading)}</h3>
  <p style="margin:0 0 14px 0;font-size:14px;line-height:1.55;color:#334155;">${escapeHtml(description)}</p>
  <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
${buttonsHtml}
  </div>
</div>`;
}

export function formatPromptSocialLinksContext(links?: CommunitySocialLinks | null): string {
  const items = getFilledSocialLinkItems(links);
  if (items.length === 0) {
    return "- STRICT SOCIAL LINK RULE: Do NOT write a Telegram CTA or invent any social media links (like t.me/teacher_co_ke).";
  }
  return `- STRICT SOCIAL LINK RULE: Do NOT write any Telegram or social CTA block inside the article body (and NEVER invent t.me/teacher_co_ke); the configured community box (${items
    .map((i) => i.platform)
    .join(", ")}) will be attached automatically.`;
}

function removeCommunityDivBlocks(html: string): { html: string; removed: boolean } {
  let result = String(html || "");
  let removed = false;
  const startRegex = /<div\b[^>]*(?:data-community-cta=["']true["']|class=["'][^"']*eduauto-community-cta[^"']*["'])[^>]*>/gi;

  let safety = 0;
  while (safety < 20) {
    safety++;
    startRegex.lastIndex = 0;
    const match = startRegex.exec(result);
    if (!match) break;

    const startIdx = match.index;
    let cursor = startIdx + match[0].length;
    let depth = 1;
    const tagRegex = /<\/?div\b[^>]*>/gi;
    tagRegex.lastIndex = cursor;

    let tagMatch: RegExpExecArray | null;
    while ((tagMatch = tagRegex.exec(result)) !== null) {
      if (tagMatch[0].toLowerCase().startsWith("</div")) {
        depth -= 1;
        if (depth === 0) {
          const endIdx = tagMatch.index + tagMatch[0].length;
          result = (result.slice(0, startIdx).trimEnd() + "\n\n" + result.slice(endIdx).trimStart()).trim();
          removed = true;
          break;
        }
      } else {
        depth += 1;
      }
    }

    if (depth !== 0) break;
  }

  return { html: result, removed };
}

export function stripOutdatedTelegramAndCommunityBlocks(rawHtml: string): {
  html: string;
  removedOutdated: boolean;
} {
  let result = String(rawHtml || "");
  let removedOutdated = false;

  // 1. Remove previously injected structured community CTA boxes
  const divClean = removeCommunityDivBlocks(result);
  result = divClean.html;

  // 2. Remove AI-generated "Join Our Telegram Community/Channel/Group" headings + immediately following paragraph/list
  const headingPlusParagraphRegex =
    /<h[2-4][^>]*>\s*(?:Join\s+(?:Our\s+)?)?Telegram(?:\s+(?:Community|Channel|Group))?[^<]*<\/h[2-4]>\s*(?:<p[^>]*>[\s\S]*?<\/p>\s*)?(?:<ul[^>]*>[\s\S]*?<\/ul>\s*)?/gi;
  if (headingPlusParagraphRegex.test(result)) {
    removedOutdated = true;
    result = result.replace(headingPlusParagraphRegex, "\n\n");
  }

  // 3. Remove standalone paragraphs referencing t.me/teacher_co_ke or generic outdated Telegram group CTAs
  const outdatedParaRegex =
    /<p[^>]*>(?:(?!(<\/p>)).)*(?:t\.me\/teacher_co_ke|Join\s+(?:Our\s+)?Teacher\.co\.ke\s+Telegram|joining\s+our\s+Telegram\s+(?:channel|group)|Join\s+Our\s+Telegram\s+(?:Community|Group|Channel))[\s\S]*?<\/p>/gi;
  if (outdatedParaRegex.test(result)) {
    removedOutdated = true;
    result = result.replace(outdatedParaRegex, "\n\n");
  }

  // 4. Remove any remaining bare outdated Telegram list items or blockquote notices referencing t.me/teacher_co_ke
  const outdatedLiRegex = /<li[^>]*>[\s\S]*?t\.me\/teacher_co_ke[\s\S]*?<\/li>/gi;
  if (outdatedLiRegex.test(result)) {
    removedOutdated = true;
    result = result.replace(outdatedLiRegex, "");
  }

  // Clean up excessive blank newlines created by removals
  result = result.replace(/\n{3,}/g, "\n\n").trim();

  return { html: result, removedOutdated: removedOutdated || divClean.removed };
}

export function hasOutdatedSocialLinks(
  rawHtml: string,
  expectedLinks?: CommunitySocialLinks | null,
  siteName?: string
): boolean {
  const src = String(rawHtml || "");
  if (!src.trim()) return false;

  if (
    /t\.me\/teacher_co_ke/i.test(src) ||
    /<h[2-4][^>]*>\s*(?:Join\s+(?:Our\s+)?)?Telegram(?:\s+(?:Community|Channel|Group))?/i.test(src) ||
    /joining\s+our\s+Telegram\s+(?:channel|group)/i.test(src)
  ) {
    return true;
  }

  const desiredCta = buildCommunityCtaHtml(expectedLinks, siteName);
  const hasStructuredCta = src.includes('data-community-cta="true"') || src.includes("eduauto-community-cta");

  if (!desiredCta) {
    // If user cleared all community social links, any existing community CTA box is stale
    return hasStructuredCta;
  }

  if (!hasStructuredCta) {
    // User has configured social links, and this resource page doesn't have the community CTA box yet
    return true;
  }

  // Compare rendered CTA block against current desired CTA block
  return !src.includes(desiredCta);
}

export function replaceOrInjectCommunityCtaHtml(rawHtml: string, ctaHtml: string): string {
  const { html: cleaned } = stripOutdatedTelegramAndCommunityBlocks(rawHtml);
  const block = (ctaHtml || "").trim();
  if (!block) return cleaned;

  if (!cleaned.trim()) return block;

  // 1. Insert right before the Download heading / Resource Files / Subject Directory section so users see it cleanly after intro
  const downloadHeadingMatch = cleaned.match(
    /<h[2-4][^>]*>[^<]*(?:Download|Resource Files|Subject Directory|All Subjects|Master Files|Individual Subject)/i
  );
  if (downloadHeadingMatch && typeof downloadHeadingMatch.index === "number" && downloadHeadingMatch.index > 40) {
    const idx = downloadHeadingMatch.index;
    return `${cleaned.slice(0, idx).trimEnd()}\n\n${block}\n\n${cleaned.slice(idx).trimStart()}`.trim();
  }

  // 2. Otherwise insert before related resources hub or publisher footer
  const relatedIdx = cleaned.search(/<div[^>]*data-related-hub=["']true["']/i);
  if (relatedIdx > 0) {
    return `${cleaned.slice(0, relatedIdx).trimEnd()}\n\n${block}\n\n${cleaned.slice(relatedIdx).trimStart()}`.trim();
  }

  const footerIdx = cleaned.search(/<hr\b|<div[^>]*class=["'][^"']*eduauto-publisher-footer/i);
  if (footerIdx > 0) {
    return `${cleaned.slice(0, footerIdx).trimEnd()}\n\n${block}\n\n${cleaned.slice(footerIdx).trimStart()}`.trim();
  }

  return `${cleaned.trimEnd()}\n\n${block}`;
}
