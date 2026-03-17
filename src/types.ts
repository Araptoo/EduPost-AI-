export interface TrendingTopic {
  title: string;
  platform: string;
  relevance: string;
  description: string;
}

export interface TrendingFilters {
  period: string;
  location: string;
  keywords: string;
}

export interface ArticleVersion {
  id: string;
  draftId: string;
  userId: string;
  versionNumber: number;
  title: string;
  content: string;
  excerpt: string;
  seoKeywords: string[];
  tags: string[];
  categories: string[];
  scores: {
    seo: number;
    plagiarism: number;
    aiSearch: number;
  };
  featuredImageUrl?: string;
  createdAt: number;
}

export interface ArticleDraft {
  id: string;
  userId: string;
  activeVersionId: string;
  versions: ArticleVersion[];
  imageSuggestions: ImageSuggestion[];
  uploadedImages: {
    id: string;
    url: string;
    name: string;
  }[];
  status: "draft" | "published";
  featuredImageUrl?: string;
  createdAt: number;
  publishedUrl?: string;
  targetSiteId?: string;
  wpPostId?: string;
  scheduledAt?: number;
  socialMediaSnippets?: SocialMediaSnippet[];
}

export interface ImageSuggestion {
  type: "ai" | "search" | "screenshot";
  description: string;
  prompt?: string;
  url?: string;
}

export interface SocialMediaSnippet {
  platform: "twitter" | "linkedin" | "facebook";
  content: string;
}

export interface WPSite {
  id: string;
  name: string;
  wpUrl: string;
  username: string;
  appPassword: string;
}

export interface WPSettings {
  userId?: string;
  sites: WPSite[];
  brandVoice?: string;
}

export interface Competitor {
  id: string;
  name: string;
  url: string;
  contentGaps: string[];
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: "admin" | "editor" | "writer";
}

export interface PerformanceMetric {
  date: string;
  views: number;
  clicks: number;
}

export interface AnalyticsData {
  siteId: string;
  metrics: PerformanceMetric[];
}
