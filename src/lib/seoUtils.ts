import { ArticleVersion } from "../types";

export interface SEOAnalysis {
  score: number;
  suggestions: string[];
  keywordDensity: Record<string, number>;
}

export const analyzeSEO = (title: string, content: string, keywords: string[]): SEOAnalysis => {
  const suggestions: string[] = [];
  let score = 100;

  // Title length check
  if (title.length < 30 || title.length > 60) {
    suggestions.push("Title should be between 30 and 60 characters.");
    score -= 10;
  }

  // Keyword density check
  const keywordDensity: Record<string, number> = {};
  keywords.forEach(keyword => {
    const regex = new RegExp(keyword, 'gi');
    const matches = content.match(regex);
    const count = matches ? matches.length : 0;
    const density = (count * keyword.split(' ').length) / content.split(' ').length;
    keywordDensity[keyword] = density;
    
    if (density < 0.01 || density > 0.03) {
      suggestions.push(`Keyword "${keyword}" density is ${ (density * 100).toFixed(2) }%. Aim for 1-3%.`);
      score -= 5;
    }
  });

  return { score: Math.max(0, score), suggestions, keywordDensity };
};

export const generateSchemaMarkup = (article: ArticleVersion) => {
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    "headline": article.title,
    "description": article.excerpt,
    "datePublished": new Date(article.createdAt).toISOString(),
    "author": {
      "@type": "Person",
      "name": "Author Name" // Should be dynamic
    }
  };
};

export const generateImageMetadata = (alt: string, caption: string, description: string) => {
  return {
    alt: alt || "Article image",
    title: caption || "Article image",
    description: description || "Article image"
  };
};
