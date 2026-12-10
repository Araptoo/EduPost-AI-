import {
  ArticleDraft,
  ArticleVersion,
  CannibalizationMatch,
  FaqItem,
  PublishedCatalogEntry,
  QualityGateIssue,
  QualityGateReport,
  SchemaMarkupType,
} from "../types";
import { countWordsFromHtml } from "./articlePresets";

export interface SEOAnalysis {
  score: number;
  suggestions: string[];
  keywordDensity: Record<string, number>;
  wordCount: number;
  headingCount: number;
  hasFaq: boolean;
}

export const analyzeSEO = (
  title: string,
  content: string,
  keywords: string[],
  targetWordCount?: number | null
): SEOAnalysis => {
  const safeTitle = typeof title === "string" ? title : "";
  const safeContent = typeof content === "string" ? content : "";
  const safeKeywords = Array.isArray(keywords) ? keywords : [];
  const suggestions: string[] = [];
  let score = 100;

  // Title length check
  if (safeTitle.length < 30 || safeTitle.length > 68) {
    suggestions.push("Title should be between 30 and 68 characters for optimal search display.");
    score -= 8;
  }

  // Strip HTML for accurate word & keyword density evaluation
  const plainText = safeContent
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const totalWords = countWordsFromHtml(safeContent);

  const headingMatches = safeContent.match(/<h[23]\b[^>]*>/gi);
  const headingCount = headingMatches ? headingMatches.length : 0;
  if (headingCount < 3) {
    suggestions.push("Add structured H2/H3 subheadings (at least 3–5) for AI search extraction and scannability.");
    score -= 8;
  }

  const hasFaq = /frequently asked questions|faq|<h[23][^>]*>[^<]*\?/i.test(safeContent);
  if (!hasFaq && totalWords >= 800) {
    suggestions.push("Include an FAQ section with direct Q&A answers to boost AI Overview and featured snippet citations.");
    score -= 6;
  }

  const desiredWords = targetWordCount || 1200;
  if (totalWords < Math.min(450, desiredWords)) {
    suggestions.push(`Article length is ${totalWords} words. For stronger SEO/AI ranking, expand with verified details.`);
    score -= 12;
  } else if (targetWordCount && totalWords < Math.round(targetWordCount * 0.75)) {
    suggestions.push(`Word count (${totalWords}) is below your target of ${targetWordCount} words.`);
    score -= 8;
  }

  // Check images for missing/empty alt attributes
  const imgTags = safeContent.match(/<img\b[^>]*>/gi) || [];
  const missingAlt = imgTags.filter((tag) => !/\balt=["'][^"']+["']/i.test(tag)).length;
  if (missingAlt > 0) {
    suggestions.push(`${missingAlt} image(s) inside content are missing descriptive alt attributes.`);
    score -= Math.min(10, missingAlt * 4);
  }

  // Keyword density check
  const keywordDensity: Record<string, number> = {};
  const denom = Math.max(1, totalWords);
  safeKeywords.slice(0, 6).forEach((rawKeyword) => {
    const keyword = typeof rawKeyword === "string" ? rawKeyword.trim() : "";
    if (!keyword) return;
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, "gi");
    const matches = plainText.match(regex);
    const count = matches ? matches.length : 0;
    const density = (count * keyword.split(/\s+/).length) / denom;
    keywordDensity[keyword] = density;

    if (density === 0) {
      suggestions.push(`Primary keyword "${keyword}" does not appear in body prose.`);
      score -= 4;
    } else if (density > 0.035) {
      suggestions.push(`Keyword "${keyword}" density is ${(density * 100).toFixed(2)}%. Keep below 3% to avoid over-optimization.`);
      score -= 4;
    }
  });

  return {
    score: Math.max(0, Math.min(100, score)),
    suggestions,
    keywordDensity,
    wordCount: totalWords,
    headingCount,
    hasFaq,
  };
};

export const generateFaqSchemaMarkup = (faqs: FaqItem[]) => {
  const validFaqs = (Array.isArray(faqs) ? faqs : []).filter(
    (f) => f && typeof f.question === "string" && f.question.trim() && typeof f.answer === "string" && f.answer.trim()
  );
  if (validFaqs.length === 0) return null;

  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: validFaqs.map((faq) => ({
      "@type": "Question",
      name: faq.question.trim(),
      acceptedAnswer: {
        "@type": "Answer",
        text: faq.answer.trim(),
      },
    })),
  };
};

export const resolveEffectiveSchemaType = (article: Partial<ArticleVersion>): SchemaMarkupType => {
  if (article.schemaType === "LearningResource" || article.schemaType === "Course" || article.schemaType === "Article") {
    return article.schemaType;
  }
  if (article.resourceData) return "LearningResource";
  const hay = `${article.title || ""} ${(article.categories || []).join(" ")}`.toLowerCase();
  if (/\b(notes|lesson|scheme of work|curriculum|syllabus|exam|revision|worksheet|past paper)\b/.test(hay)) {
    return "LearningResource";
  }
  return "Article";
};

export const generateSchemaMarkup = (article: ArticleVersion, overrideType?: SchemaMarkupType) => {
  const schemaType: SchemaMarkupType = overrideType || resolveEffectiveSchemaType(article);
  const kwList = Array.from(
    new Set(
      [article.focusKeyword, ...(Array.isArray(article.seoKeywords) ? article.seoKeywords : [])]
        .map((k) => (typeof k === "string" ? k.trim() : ""))
        .filter(Boolean)
    )
  );
  const isoDate = new Date(article.createdAt || Date.now()).toISOString();
  const baseAuthor = {
    "@type": "Person",
    name: article.publisherName || "Fred ArapToo",
  };
  const basePublisher = {
    "@type": "Organization",
    name: article.siteName || "Teacher.co.ke",
  };

  let primaryNode: Record<string, any>;
  if (schemaType === "LearningResource") {
    const gradeLabel =
      article.resourceData?.grade ||
      article.title.match(/\b(?:PP\s*[0-2]|Grade\s*\d{1,2}|Form\s*[1-4])\b/i)?.[0] ||
      undefined;
    primaryNode = {
      "@type": "LearningResource",
      name: article.seoTitle || article.title,
      headline: article.seoTitle || article.title,
      description: article.excerpt,
      learningResourceType: article.resourceData?.category || "Study Notes & Revision Guide",
      educationalAlignment: gradeLabel
        ? {
            "@type": "AlignmentObject",
            alignmentType: "educationalLevel",
            educationalFramework: "Kenya CBC / 8-4-4 Curriculum",
            targetName: gradeLabel,
          }
        : undefined,
      inLanguage: "en-KE",
      isAccessibleForFree: true,
      keywords: kwList.join(", "),
      datePublished: isoDate,
      dateModified: new Date().toISOString(),
      author: baseAuthor,
      provider: basePublisher,
    };
  } else if (schemaType === "Course") {
    primaryNode = {
      "@type": "Course",
      name: article.seoTitle || article.title,
      description: article.excerpt,
      provider: basePublisher,
      inLanguage: "en-KE",
      isAccessibleForFree: true,
      keywords: kwList.join(", "),
      datePublished: isoDate,
    };
  } else {
    primaryNode = {
      "@type": "Article",
      headline: article.seoTitle || article.title,
      description: article.excerpt,
      wordCount: article.wordCount || countWordsFromHtml(article.content),
      keywords: kwList.join(", "),
      datePublished: isoDate,
      dateModified: new Date().toISOString(),
      author: baseAuthor,
      publisher: basePublisher,
    };
  }

  for (const key of Object.keys(primaryNode)) {
    if (primaryNode[key] === undefined) {
      delete primaryNode[key];
    }
  }

  const targetUrl = article.publishedUrl || article.urlSlug;
  if (targetUrl) {
    primaryNode.url = targetUrl;
  }
  if (article.featuredImageUrl) {
    primaryNode.image = article.featuredImageUrl;
  }

  const faqSchema = generateFaqSchemaMarkup(article.faqs || []);
  if (faqSchema) {
    const { "@context": _ctx, ...faqNode } = faqSchema;
    return {
      "@context": "https://schema.org",
      "@graph": [primaryNode, faqNode],
    };
  }

  return {
    "@context": "https://schema.org",
    ...primaryNode,
  };
};

export const generateImageMetadata = (alt: string, caption: string, description: string, tags?: string[]) => {
  return {
    alt: alt || "Article image",
    title: caption || "Article image",
    description: description || "Article image",
    tags: tags || [],
  };
};

export function runQualityGateCheck(params: {
  title: string;
  content: string;
  slug?: string | null;
  excerpt?: string | null;
  featuredImageUrl?: string | null;
  focusKeyword?: string | null;
  seoKeywords?: string[];
  minWords?: number;
  verifiedUrls?: Set<string>;
}): QualityGateReport {
  const title = (params.title || "").trim();
  const content = params.content || "";
  const slug = (params.slug || "").trim();
  const excerpt = (params.excerpt || "").trim();
  const minWords = typeof params.minWords === "number" ? params.minWords : 450;

  const wordCount = countWordsFromHtml(content);
  const headingMatches = content.match(/<h[23]\b[^>]*>/gi) || [];
  const headingCount = headingMatches.length;
  const hasFeaturedImage = Boolean(params.featuredImageUrl && params.featuredImageUrl.trim());
  const slugLength = slug.length;

  const imgTags = content.match(/<img\b[^>]*>/gi) || [];
  const missingAltCount = imgTags.filter((tag) => !/\balt=["'][^"']+["']/i.test(tag)).length;

  let unverifiedLinkCount = 0;
  const anchorRegex = /<a\b[^>]*href=["']([^"']*)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = anchorRegex.exec(content)) !== null) {
    const href = (m[1] || "").trim();
    if (!href || href === "#" || href.startsWith("#") || /^javascript:/i.test(href)) {
      unverifiedLinkCount++;
      continue;
    }
    if (params.verifiedUrls && params.verifiedUrls.size > 0 && href.startsWith("/")) {
      // Relative non-file URL that isn't a known download
      if (!/\.(pdf|docx?|xlsx?|pptx?|zip)$/i.test(href)) {
        const matchesVerified = Array.from(params.verifiedUrls).some((v) => v.includes(href));
        if (!matchesVerified) unverifiedLinkCount++;
      }
    }
  }

  const issues: QualityGateIssue[] = [];
  let score = 100;

  if (title.length < 15) {
    issues.push({
      id: "title_short",
      severity: "blocker",
      label: "Title too short",
      detail: "Add a clear, descriptive article title (at least 15 characters).",
    });
    score -= 20;
  }

  if (wordCount < minWords) {
    issues.push({
      id: "word_count",
      severity: wordCount < 250 ? "blocker" : "warning",
      label: `Low word count (${wordCount}w)`,
      detail: `Aim for at least ${minWords} words for stronger search depth.`,
    });
    score -= wordCount < 250 ? 25 : 12;
  }

  if (!hasFeaturedImage) {
    issues.push({
      id: "featured_image",
      severity: "warning",
      label: "Missing featured image",
      detail: "Set or generate a featured image to boost Google Discover & social CTR.",
    });
    score -= 12;
  }

  if (headingCount < 2) {
    issues.push({
      id: "headings",
      severity: "warning",
      label: "Weak heading hierarchy",
      detail: "Include at least 2 H2/H3 subheadings to structure sections cleanly.",
    });
    score -= 10;
  }

  if (slugLength > 75 || (slugLength > 0 && slugLength < 4)) {
    issues.push({
      id: "slug_length",
      severity: "warning",
      label: `Slug length (${slugLength} chars)`,
      detail: "Keep WordPress permalink slugs concise (4–75 chars, lowercase hyphenated).",
    });
    score -= 8;
  }

  if (!excerpt || excerpt.length < 50) {
    issues.push({
      id: "excerpt_short",
      severity: "warning",
      label: "Short or missing meta description",
      detail: "Write a 120–155 character SEO meta description.",
    });
    score -= 8;
  }

  if (unverifiedLinkCount > 0) {
    issues.push({
      id: "unverified_links",
      severity: "blocker",
      label: `${unverifiedLinkCount} unverified/placeholder link${unverifiedLinkCount === 1 ? "" : "s"}`,
      detail: "Remove `#` or dead relative links before publishing.",
    });
    score -= Math.min(25, unverifiedLinkCount * 10);
  }

  if (missingAltCount > 0) {
    issues.push({
      id: "missing_alt",
      severity: "warning",
      label: `${missingAltCount} image(s) missing alt text`,
      detail: "Add descriptive alt attributes for accessibility and Google Images SEO.",
    });
    score -= Math.min(12, missingAltCount * 5);
  }

  const primaryKw = (params.focusKeyword || params.seoKeywords?.[0] || "").trim().toLowerCase();
  if (primaryKw) {
    const plain = content.replace(/<[^>]+>/g, " ").toLowerCase();
    if (!title.toLowerCase().includes(primaryKw) && !plain.includes(primaryKw)) {
      issues.push({
        id: "focus_kw_missing",
        severity: "warning",
        label: `Focus keyword "${primaryKw}" absent`,
        detail: "Include your focus keyword naturally in the title or opening paragraph.",
      });
      score -= 8;
    }
  }

  const blockers = issues.filter((i) => i.severity === "blocker");
  return {
    passed: blockers.length === 0,
    score: Math.max(0, Math.min(100, score)),
    issues,
    stats: {
      wordCount,
      headingCount,
      hasFeaturedImage,
      slugLength,
      unverifiedLinkCount,
      missingAltCount,
    },
  };
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "into", "about",
  "complete", "guide", "notes", "term", "kenya", "cbc", "cbe", "free", "download",
  "pdf", "how", "what", "when", "where", "which", "2024", "2025", "2026", "2027",
]);

function extractTopicTokens(raw: string): string[] {
  return Array.from(
    new Set(
      String(raw || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, " ")
        .split(/[\s-]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2 && !STOP_WORDS.has(t))
    )
  );
}

function normalizeHostForCompare(url?: string | null): string {
  if (!url) return "";
  try {
    const norm = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    return new URL(norm).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

export function findCannibalizationMatches(params: {
  title: string;
  slug?: string | null;
  focusKeyword?: string | null;
  targetSiteId?: string | null;
  targetSiteUrl?: string | null;
  excludeDraftId?: string | null;
  catalog: PublishedCatalogEntry[];
  drafts: ArticleDraft[];
  maxResults?: number;
}): CannibalizationMatch[] {
  const title = (params.title || "").trim();
  const focus = (params.focusKeyword || "").trim();
  const slug = (params.slug || "").trim().toLowerCase().replace(/^\/+|\/+$/g, "");
  if (!title && !focus && !slug) return [];

  const targetHost = normalizeHostForCompare(params.targetSiteUrl);
  const queryTokens = extractTopicTokens(`${title} ${focus}`);
  if (queryTokens.length === 0 && !slug) return [];

  const matches: CannibalizationMatch[] = [];
  const seenKeys = new Set<string>();

  const evaluateCandidate = (cand: {
    source: "catalog" | "draft";
    id: string;
    title: string;
    url?: string | null;
    slug?: string | null;
    siteId?: string | null;
    siteHost?: string | null;
    status?: string;
    focusKeyword?: string | null;
  }) => {
    const candHost = normalizeHostForCompare(cand.siteHost || cand.url);
    const sameSiteById = Boolean(params.targetSiteId && cand.siteId && params.targetSiteId === cand.siteId);
    const sameSiteByHost = Boolean(targetHost && candHost && targetHost === candHost);
    if ((params.targetSiteId || targetHost) && !sameSiteById && !sameSiteByHost) {
      return;
    }

    const candSlug = (cand.slug || "")
      .toLowerCase()
      .replace(/^https?:\/\/[^/]+/, "")
      .replace(/^\/+|\/+$/g, "");
    const candUrlTail = cand.url
      ? cand.url.replace(/^https?:\/\/[^/]+/, "").replace(/^\/+|\/+$/g, "").toLowerCase().split("/").pop() || ""
      : "";

    let score = 0;
    const reasons: string[] = [];

    if (slug && (candSlug === slug || candUrlTail === slug)) {
      score = 100;
      reasons.push(`Exact permalink slug match ("${slug}")`);
    }

    if (focus && cand.focusKeyword && focus.toLowerCase() === cand.focusKeyword.trim().toLowerCase()) {
      score = Math.max(score, 95);
      reasons.push(`Identical focus keyword "${focus}"`);
    }

    const candTokens = extractTopicTokens(`${cand.title} ${cand.focusKeyword || ""}`);
    if (queryTokens.length > 0 && candTokens.length > 0) {
      const candSet = new Set(candTokens);
      const shared = queryTokens.filter((t) => candSet.has(t));
      const unionSize = new Set([...queryTokens, ...candTokens]).size;
      const jaccard = Math.round((shared.length / Math.max(1, unionSize)) * 100);
      const coverage = Math.round((shared.length / Math.max(1, queryTokens.length)) * 100);
      const tokenScore = Math.round(jaccard * 0.6 + coverage * 0.4);
      if (shared.length >= 2 && tokenScore >= 52) {
        score = Math.max(score, Math.min(96, tokenScore));
        reasons.push(`High topic overlap (${shared.slice(0, 4).join(", ")})`);
      }
    }

    if (score >= 52) {
      const dedupKey = `${cand.url || cand.title.toLowerCase()}`;
      if (seenKeys.has(dedupKey)) return;
      seenKeys.add(dedupKey);
      matches.push({
        source: cand.source,
        id: cand.id,
        title: cand.title,
        url: cand.url || null,
        slug: candSlug || candUrlTail || null,
        overlapScore: score,
        reason: reasons.join(" · "),
        status: cand.status,
      });
    }
  };

  for (const entry of params.catalog || []) {
    if (!entry?.title) continue;
    evaluateCandidate({
      source: "catalog",
      id: entry.id,
      title: entry.title,
      url: entry.url,
      siteId: entry.siteId,
      siteHost: entry.siteHost,
      status: "published",
    });
  }

  for (const draft of params.drafts || []) {
    if (params.excludeDraftId && draft.id === params.excludeDraftId) continue;
    const activeV = draft.versions?.find((v) => v.id === draft.activeVersionId) || draft.versions?.[0];
    if (!activeV?.title) continue;
    evaluateCandidate({
      source: "draft",
      id: draft.id,
      title: activeV.title,
      url: activeV.publishedUrl || draft.publishedUrl,
      slug: activeV.urlSlug || null,
      siteId: activeV.targetSiteId || draft.targetSiteId,
      siteHost: normalizeHostForCompare(activeV.publishedUrl || draft.publishedUrl),
      status: activeV.status || draft.status || "draft",
      focusKeyword: activeV.focusKeyword || activeV.seoKeywords?.[0] || null,
    });
  }

  return matches
    .sort((a, b) => b.overlapScore - a.overlapScore)
    .slice(0, params.maxResults || 5);
}

