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
  estimatedCost?: number;
  timestamp: number;
}

export type ArticleLengthPreset = "brief" | "standard" | "detailed" | "pillar" | "custom";

export type PostPurpose =
  | "news_brief"
  | "seo_article"
  | "evergreen_pillar"
  | "how_to_guide"
  | "policy_analysis";

export type PublicationSiteName = "Teacher.co.ke" | "Teacher.ac" | "Education.co.ke";

export interface FaqItem {
  question: string;
  answer: string;
}

export interface ArticleGenerationOptions {
  purpose: PostPurpose;
  lengthPreset: ArticleLengthPreset;
  targetWordCount: number;
  evergreenResearch: boolean;
  includeFaq?: boolean;
  includeKeyTakeaways?: boolean;
  siteName?: PublicationSiteName | string;
  targetKeyword?: string;
  rawFacts?: string;
  strictRawFacts?: boolean;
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
  featuredImageUrl?: string | null;
  createdAt: number;
  status: "draft" | "published" | "scheduled";
  publishedUrl?: string | null;
  targetSiteId?: string | null;
  wpPostId?: string | null;
  scheduledAt?: number | null;
  socialMediaSnippets?: SocialMediaSnippet[];
  personaId?: string | null;
  resourceData?: ResourceData; // New field for structured resource data
  repurposedContent?: { [platform: string]: any }; // Change to object
  postPurpose?: PostPurpose | null;
  lengthPreset?: ArticleLengthPreset | null;
  targetWordCount?: number | null;
  wordCount?: number | null;
  isEvergreen?: boolean;
  siteName?: string | null;
  seoTitle?: string | null;
  urlSlug?: string | null;
  faqs?: FaqItem[];
}

export interface ResourceData {
  grade: string;
  term: string;
  examType?: string;
  year: string;
  category: string; // e.g., "Assessments", "Notes", "Schemes of Work"
  files: ResourceFile[];
}

export interface ResourceFile {
  id: string;
  name: string;
  url: string;
  subject: string;
  format: "pdf" | "doc" | "docx" | "xls" | "xlsx" | "zip";
  size?: string;
}

export interface UploadedImageMetadata {
  id: string;
  url: string;
  name: string;
  alt?: string;
  caption?: string;
  description?: string;
  tags?: string[];
  seoFileName?: string;
  optimized?: boolean;
  originalSizeKB?: number;
  optimizedSizeKB?: number;
  mimeType?: string;
}

export interface ArticleDraft {
  id: string;
  userId: string;
  activeVersionId: string;
  type: "article" | "resource"; // New field to distinguish types
  status?: "draft" | "published" | "scheduled";
  targetSiteId?: string | null;
  wpPostId?: string | null;
  publishedUrl?: string | null;
  versions: ArticleVersion[];
  imageSuggestions: ImageSuggestion[];
  uploadedImages: UploadedImageMetadata[];
  createdAt: number;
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
  generationOptions?: ArticleGenerationOptions;
  estimatedCost?: number;
  createdAt: number;
}

export interface BrandAssets {
  logoUrl?: string;
  primaryColor?: string;
  secondaryColor?: string;
  textColor?: string;
  boxColor?: string;
  fontFamily?: string;
  borderStyle?: "none" | "thin" | "thick";
  logoSize?: number; // percentage of canvas width
}

export interface BrandingPreset {
  id: string;
  name: string;
  brandAssets: BrandAssets;
  textOverlay: string;
  position: "bottom" | "top" | "center";
  boxWidth: number;
  boxHeight: number;
  showBox: boolean;
  showDate: boolean;
  datePosition: "bottom-right" | "bottom-left" | "top-right" | "top-left";
  dateColor: string;
  specificText: string;
  showSpecificText: boolean;
  specificTextPosition: "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";
  specificTextColor: string;
  specificTextBoxColor: string;
}

export enum AiType {
  TYPE_UNSPECIFIED = "TYPE_UNSPECIFIED",
  STRING = "STRING",
  NUMBER = "NUMBER",
  INTEGER = "INTEGER",
  BOOLEAN = "BOOLEAN",
  ARRAY = "ARRAY",
  OBJECT = "OBJECT",
  NULL = "NULL",
}

export type AiProviderType = 'gemini' | 'openai' | 'groq' | 'anthropic' | 'openrouter';

export interface AiProvider {
  id: string;
  name: string;
  type: AiProviderType;
  apiKey?: string;
  isEnabled: boolean;
  priority: number; // Higher number = higher priority
  models: string[];
  isFree?: boolean;
}

export interface ApiOptimizationSettings {
  level: "quality" | "balanced" | "cost";
  dailyTokenBudget: number; // 0 for unlimited
  autoFlashForUtilities: boolean;
  enableCaching: boolean;
  maxArticleTokens: number;
  maxUtilityTokens: number;
  contextLimit: number;
  enableSearchGrounding?: boolean;
  aiProviders?: AiProvider[];
  activeProviderId?: string;
  fallbackToNextProvider?: boolean;
}

export interface ImageOptimizationSettings {
  enabled: boolean;
  maxWidth: number;
  maxSizeKB: number;
  format: "jpeg" | "png" | "webp";
}

export interface WPSettings {
  userId?: string;
  sites: WPSite[];
  brandVoice?: string;
  apiOptimization?: "quality" | "balanced" | "cost"; // Keep for backward compatibility
  apiOptimizationSettings?: ApiOptimizationSettings;
  imageOptimization?: ImageOptimizationSettings;
  socialMedia?: SocialMediaConfig;
  backup?: BackupSettings;
  defaultPersonaId?: string;
  brandAssets?: BrandAssets;
  presets?: BrandingPreset[];
  competitors?: Competitor[];
  categories?: string[];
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
