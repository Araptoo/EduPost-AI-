import { ArticleGenerationOptions, ArticleLengthPreset, PostPurpose } from "../types";

export interface PurposePresetMeta {
  id: PostPurpose;
  label: string;
  shortDesc: string;
  defaultLengthPreset: ArticleLengthPreset;
  defaultWords: number;
  recommendEvergreen: boolean;
}

export const POST_PURPOSE_PRESETS: PurposePresetMeta[] = [
  {
    id: "news_brief",
    label: "News Update",
    shortDesc: "Fast 5Ws reporting & urgent updates",
    defaultLengthPreset: "brief",
    defaultWords: 600,
    recommendEvergreen: false,
  },
  {
    id: "seo_article",
    label: "Standard SEO Post",
    shortDesc: "Balanced search-optimized editorial",
    defaultLengthPreset: "standard",
    defaultWords: 1000,
    recommendEvergreen: false,
  },
  {
    id: "evergreen_pillar",
    label: "Evergreen Pillar Guide",
    shortDesc: "Researched, fact-compiled 1,500–2,500+ word authority post",
    defaultLengthPreset: "pillar",
    defaultWords: 2000,
    recommendEvergreen: true,
  },
  {
    id: "how_to_guide",
    label: "Step-by-Step Guide",
    shortDesc: "Practical tutorial with checklists & FAQs",
    defaultLengthPreset: "detailed",
    defaultWords: 1600,
    recommendEvergreen: true,
  },
  {
    id: "policy_analysis",
    label: "Deep Policy Analysis",
    shortDesc: "Comprehensive breakdown with background & timelines",
    defaultLengthPreset: "detailed",
    defaultWords: 1800,
    recommendEvergreen: true,
  },
];

export interface LengthPresetMeta {
  id: ArticleLengthPreset;
  label: string;
  rangeLabel: string;
  words: number;
}

export const WORD_LENGTH_PRESETS: LengthPresetMeta[] = [
  { id: "brief", label: "Brief", rangeLabel: "~600 words", words: 600 },
  { id: "standard", label: "Standard", rangeLabel: "~1,000 words", words: 1000 },
  { id: "detailed", label: "SEO Deep-Dive", rangeLabel: "~1,600 words", words: 1600 },
  { id: "pillar", label: "Evergreen Long", rangeLabel: "~2,400 words", words: 2400 },
  { id: "custom", label: "Custom", rangeLabel: "Set exact words", words: 1500 },
];

export const DEFAULT_GENERATION_OPTIONS: ArticleGenerationOptions = {
  purpose: "seo_article",
  lengthPreset: "standard",
  targetWordCount: 1000,
  evergreenResearch: false,
  includeFaq: true,
  includeKeyTakeaways: true,
};

export function countWordsFromHtml(htmlOrText: string | undefined | null): number {
  if (!htmlOrText) return 0;
  const plain = htmlOrText
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return 0;
  return plain.split(/\s+/).filter(Boolean).length;
}

export function estimateReadingMinutes(wordCount: number): number {
  return Math.max(1, Math.ceil(wordCount / 220));
}

export function getPurposeLabel(purpose?: PostPurpose | null): string {
  return POST_PURPOSE_PRESETS.find((p) => p.id === purpose)?.label || "Standard SEO Post";
}
