import { ArticleVersion, FaqItem } from "../types";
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

export const generateSchemaMarkup = (article: ArticleVersion) => {
  const articleSchema: Record<string, any> = {
    "@type": "Article",
    headline: article.seoTitle || article.title,
    description: article.excerpt,
    wordCount: article.wordCount || countWordsFromHtml(article.content),
    keywords: Array.isArray(article.seoKeywords) ? article.seoKeywords.join(", ") : "",
    datePublished: new Date(article.createdAt).toISOString(),
    author: {
      "@type": "Person",
      name: article.publisherName || "Fred ArapToo",
    },
    publisher: {
      "@type": "Organization",
      name: article.siteName || "Teacher.co.ke",
    },
  };

  if (article.urlSlug) {
    articleSchema.url = article.urlSlug;
  }

  const faqSchema = generateFaqSchemaMarkup(article.faqs || []);
  if (faqSchema) {
    const { "@context": _ctx, ...faqNode } = faqSchema;
    return {
      "@context": "https://schema.org",
      "@graph": [articleSchema, faqNode],
    };
  }

  return {
    "@context": "https://schema.org",
    ...articleSchema,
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
