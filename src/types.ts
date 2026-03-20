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
  sortBy: "recent" | "hits" | "traffic";
}

export interface ActivityLog {
  id: string;
  userId: string;
  userEmail: string;
  action: string;
  details: string;
  timestamp: number;
}

export interface ApiUsage {
  id: string;
  userId: string;
  userEmail?: string;
  model: string;
  promptTokens: number;
  candidatesTokens: number;
  totalTokens: number;
  timestamp: number;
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
    alt?: string;
    caption?: string;
    description?: string;
  }[];
  status: "draft" | "published" | "scheduled";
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
  allowedUserIds?: string[]; // IDs of users allowed to publish to this site
  brandAssets?: BrandAssets;
}

export interface SocialMediaConfig {
  facebook?: {
    pageId: string;
    accessToken: string;
  };
  twitter?: {
    apiKey: string;
    apiSecret: string;
    accessToken: string;
    accessSecret: string;
  };
  telegram?: {
    botToken: string;
    chatId: string;
  };
}

export interface BackupSettings {
  autoBackup: boolean;
  googleDriveEnabled: boolean;
  lastBackupAt?: number;
}

export interface Persona {
  id: string;
  name: string;
  description: string;
  instructions: string;
  tone?: string;
  isDefault?: boolean;
}

export interface BulkJob {
  id: string;
  userId: string;
  topics: string[];
  status: "pending" | "processing" | "completed" | "failed";
  progress: number;
  results: { topic: string; draftId?: string; error?: string }[];
  personaId?: string;
  createdAt: number;
}

export interface BrandAssets {
  logoUrl?: string;
  primaryColor?: string;
  secondaryColor?: string;
  fontFamily?: string;
  borderStyle?: "none" | "thin" | "thick";
}

export interface ApiOptimizationSettings {
  level: "quality" | "balanced" | "cost";
  dailyTokenBudget: number; // 0 for unlimited
  autoFlashForUtilities: boolean;
  enableCaching: boolean;
  maxArticleTokens: number;
  maxUtilityTokens: number;
  contextLimit: number;
}

export interface WPSettings {
  userId?: string;
  sites: WPSite[];
  brandVoice?: string;
  apiOptimization?: "quality" | "balanced" | "cost"; // Keep for backward compatibility
  apiOptimizationSettings?: ApiOptimizationSettings;
  socialMedia?: SocialMediaConfig;
  backup?: BackupSettings;
  defaultPersonaId?: string;
  brandAssets?: BrandAssets;
  competitors?: Competitor[];
}

export interface Competitor {
  id: string;
  name: string;
  url: string;
  contentGaps?: string[];
  lastChecked?: number;
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: "superadmin" | "admin" | "editor" | "writer";
  allowedSiteIds?: string[]; // IDs of sites this user can access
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

export interface AppUser {
  id: string;
  name: string;
  email: string;
  role: "superadmin" | "admin" | "editor" | "writer";
  allowedSiteIds?: string[];
  createdAt: number;
}
