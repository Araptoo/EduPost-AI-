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
  providerId?: string;
  taskType?: string;
  billableTier?: "free_daily" | "paid_credit" | "cached";
  source?: string;
  promptTokens: number;
  candidatesTokens: number;
  totalTokens: number;
  estimatedCost?: number;
  listCost?: number;
  timestamp: number;
}

export type ArticleLengthPreset = "brief" | "standard" | "detailed" | "pillar" | "custom";

export type PostPurpose =
  | "news_brief"
  | "seo_article"
  | "evergreen_pillar"
  | "how_to_guide"
  | "policy_analysis";

export type PublicationSiteName =
  | "Teacher.co.ke"
  | "Teacher.ac"
  | "Education.co.ke"
  | "CareerMap.co.ke"
  | (string & {});

export interface FaqItem {
  question: string;
  answer: string;
}

export interface PublisherProfile {
  id: string;
  display_name: string;
  expertise_summary: string;
  wp_author_ids: Record<string, number>;
  news_footer: string;
  guide_footer: string;
}

export interface ArticleGenerationOptions {
  purpose: PostPurpose;
  lengthPreset: ArticleLengthPreset;
  targetWordCount: number;
  evergreenResearch: boolean;
  includeFaq?: boolean;
  includeKeyTakeaways?: boolean;
  siteName?: PublicationSiteName | string;
  targetSiteId?: string;
  targetKeyword?: string;
  rawFacts?: string;
  strictRawFacts?: boolean;
  publisherId?: string;
  postTypeOverride?: "news" | "how_to" | "evergreen";
  secondaryKeywords?: string;
  faqPrompts?: string;
  internalLinkTarget?: string;
}

export type SchemaMarkupType = "Article" | "LearningResource" | "Course";

export interface ArticleVersion {
  id: string;
  draftId: string;
  userId: string;
  versionNumber: number;
  title: string;
  content: string;
  excerpt: string;
  seoKeywords: string[];
  focusKeyword?: string | null;
  schemaType?: SchemaMarkupType | null;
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
  publisherId?: string | null;
  publisherName?: string | null;
  articleMarkdown?: string | null;
  liveAudit?: LiveContentAuditResult;
}

export interface LiveAuditWebSource {
  title: string;
  url: string;
  domain: string;
}

export interface LiveAuditInternalMatch {
  draftId: string;
  title: string;
  similarityPct: number;
  status?: string;
}

export interface LiveContentAuditResult {
  auditedAt: number;
  mode: "live_web" | "ai_only";
  webUniquenessScore: number;
  webOverlapPct: number;
  internalOverlapPct: number;
  seoScore: number;
  aiSearchScore: number;
  report: string;
  matchedPhrases: string[];
  competitorGaps: string[];
  webSources: LiveAuditWebSource[];
  internalMatches: LiveAuditInternalMatch[];
}

export interface ResourceData {
  grade: string;
  term: string;
  examType?: string;
  year: string;
  category: string; // e.g., "Assessments", "Notes", "Schemes of Work"
  files: ResourceFile[];
  masterHubMeta?: {
    layoutMode: "pages_grid" | "files_table" | "combined";
    sourceDraftIds: string[];
    targetWpPostType: "page" | "post";
  };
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
  bulkJobId?: string;
  generationSource?: "single" | "bulk_background" | "bulk_foreground" | "gap_analysis" | "resource" | "notes_pipeline";
  sourceGapReportId?: string;
  sourceTopic?: string;
  notesJobId?: string;
  notesSessionId?: string;
  notesUnitSlug?: string;
  notesDestination?: NotesPublishDestinationConfig;
  notesHierarchy?: NotesCurriculumHierarchy;
  notesMenuOrder?: number;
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

export interface CustomSocialLink {
  id: string;
  label: string;
  url: string;
}

export interface CommunitySocialLinks {
  facebookGroupUrl?: string;
  facebookGroupLabel?: string;
  facebookPageUrl?: string;
  twitterUrl?: string;
  youtubeUrl?: string;
  telegramUrl?: string;
  whatsappUrl?: string;
  instagramUrl?: string;
  tiktokUrl?: string;
  linkedinUrl?: string;
  customLinks?: CustomSocialLink[];
  ctaHeading?: string;
  ctaDescription?: string;
}

export interface WPSite {
  id: string;
  name: string;
  wpUrl: string;
  username: string;
  appPassword: string;
  allowedUserIds?: string[]; // IDs of users allowed to publish to this site
  brandAssets?: BrandAssets;
  indexNowKey?: string;
  autoIndexNow?: boolean;
  sitemapUrl?: string;
  defaultQualityGate?: boolean;
  communitySocialLinks?: CommunitySocialLinks;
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

export interface ScheduledBulkBatchItem {
  rowIndex: number;
  publishDateTimeEat?: string;
  scheduledAtIso?: string;
  scheduledAtMs?: number;
  dateClusterKey?: string;
  siteName?: string;
  targetSiteId?: string;
  postType?: "news" | "how_to" | "evergreen";
  targetWordCount?: number;
  articleTitle: string;
  primaryKeyword?: string;
  secondaryKeywords?: string;
  faqPrompts?: string;
  internalLinkTarget?: string;
  batchFactSheet?: string;
}

export interface BulkJob {
  id: string;
  userId: string;
  topics: string[];
  batchItems?: ScheduledBulkBatchItem[];
  autoAuditFix?: boolean;
  autoScheduleWp?: boolean;
  status: "pending" | "processing" | "completed" | "failed";
  progress: number;
  results: {
    topic: string;
    draftId?: string;
    articleTitle?: string;
    wordCount?: number;
    siteName?: string;
    publisherName?: string;
    scheduledAtIso?: string;
    scheduledAtMs?: number;
    wpStatus?: "draft" | "scheduled" | "published";
    publishedUrl?: string;
    auditApplied?: boolean;
    completedAt?: number;
    error?: string;
  }[];
  personaId?: string;
  publisherId?: string;
  generationOptions?: ArticleGenerationOptions;
  sourceGapReportId?: string;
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
  preferFreeDailyLimit?: boolean;
  freeDailyTokenLimit?: number;
  freeDailyRequestLimit?: number;
  creditBalanceUsd?: number;
  creditLimitUsd?: number;
  conserveCredits?: boolean;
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
  publishers?: PublisherProfile[];
  defaultPublisherId?: string;
  communitySocialLinks?: CommunitySocialLinks;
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

export type GapTopicStatus = "pending" | "queued" | "addressed";

export interface GapTopicItem {
  id: string;
  topic: string;
  status: GapTopicStatus;
  draftId?: string;
  bulkJobId?: string;
  updatedAt?: number;
}

export interface CompetitorGapReport {
  id: string;
  userId: string;
  targetSiteUrl: string;
  targetSiteName?: string;
  competitorUrls: string[];
  gaps: GapTopicItem[];
  tokensEstimated?: number;
  createdAt: number;
  updatedAt: number;
}

export interface BulkPrefillPayload {
  topics: string[];
  siteName?: string;
  targetSiteId?: string;
  sourceGapReportId?: string;
  sourceGapIds?: string[];
}

export interface BackgroundBulkArticlePayload {
  title: string;
  seoTitle?: string;
  urlSlug?: string;
  excerpt: string;
  content: string;
  articleMarkdown?: string;
  faqs?: FaqItem[];
  siteName?: string;
  publisherId?: string;
  publisherName?: string;
  seoKeywords: string[];
  tags: string[];
  categories: string[];
  imageSuggestions: ImageSuggestion[];
  scores: {
    seo: number;
    plagiarism: number;
    aiSearch: number;
  };
  socialMediaSnippets?: SocialMediaSnippet[];
  wordCount?: number;
}

export interface BackgroundBulkTopicResult {
  index: number;
  topic: string;
  status: "pending" | "processing" | "done" | "error";
  article?: BackgroundBulkArticlePayload;
  liveAudit?: LiveContentAuditResult;
  syncedDraftId?: string;
  articleTitle?: string;
  wordCount?: number;
  siteName?: string;
  publisherName?: string;
  seoScore?: number;
  postType?: string;
  scheduledAtIso?: string;
  scheduledAtMs?: number;
  wpPostId?: string;
  wpStatus?: "draft" | "scheduled" | "published";
  publishedUrl?: string;
  internalLinkTarget?: string;
  auditApplied?: boolean;
  auditSummary?: string;
  wpPublishError?: string;
  completedAt?: number;
  error?: string;
}

export interface BackgroundBulkJob {
  id: string;
  userId: string;
  topics: string[];
  batchItems?: ScheduledBulkBatchItem[];
  autoAuditFix?: boolean;
  autoScheduleWp?: boolean;
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
  progress: number;
  currentTopicIndex: number;
  results: BackgroundBulkTopicResult[];
  personaId?: string;
  publisherId?: string;
  generationOptions: ArticleGenerationOptions;
  sourceGapReportId?: string;
  estimatedCost: number;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  error?: string;
}

export interface SecurityPinStatus {
  configured: boolean;
  enabled: boolean;
  requireForDelete: boolean;
  requireForCriticalSettings: boolean;
  updatedAt?: number;
}

export type NotesFileType = "pdf" | "docx" | "xlsx" | "csv" | "pptx" | "txt";
export type NotesSplitMode = "sub_strands" | "strands" | "compact_sections";
export type NotesOriginalityMode = "preserve" | "rewrite";
export type NotesOutputPackaging = "single" | "merge" | "split";
export type NotesPublishDestinationType = "docs" | "posts" | "pages" | "custom";
export type NotesInputMode =
  | "KICD_CURRICULUM_DESIGN"
  | "SAMPLE_EXISTING_NOTES"
  | "HYBRID_DUAL_INPUT";

export type VisualBudgetTier = "TIER_1_CODE" | "TIER_2_TABLE" | "TIER_3_IMAGE";
export type VisualBudgetPriority = "P1" | "P2" | "P3";

export interface VisualBudgetItem {
  id: string;
  title: string;
  sectionCode?: string;
  tier: VisualBudgetTier;
  priority: VisualBudgetPriority;
  included: boolean;
  reason?: string;
}

export interface VisualBudgetSummary {
  totalCandidates: number;
  tier1CodeCount: number;
  tier2TableCount: number;
  tier3ImageCount: number;
  p1Count: number;
  p2Count: number;
  p3Count: number;
  approvedImageCount: number;
  imageCap: number | null;
  items: VisualBudgetItem[];
}

export interface KicdCurriculumReference {
  level: string;
  grade: string;
  subject: string;
  portalUrl: string;
  strand?: string;
  subStrand?: string;
  learningOutcomes: string[];
  keyInquiryQuestions: string[];
  learningExperiences: string[];
  sources: { title: string; url: string }[];
  groundingUsed?: boolean;
  fetchedAt: number;
}

export type NotesResourceType =
  | "Study Notes"
  | "Schemes of Work"
  | "Lesson Plans"
  | "Curriculum Design"
  | "Exams"
  | "Power Point Notes"
  | "Circulars";

export type NotesSchoolLevel =
  | "Pre-Primary (PP0-PP2)"
  | "Lower Primary (Grade 1-3)"
  | "Upper Primary (Grade 4-6)"
  | "Junior School (Grade 7-9)"
  | "Senior School (Grade 10-12)";

export interface NotesCurriculumHierarchy {
  resourceType: string;
  schoolLevel: string;
  grade: string;
  subject: string;
}

export interface NotesPublishDestinationConfig {
  type: NotesPublishDestinationType;
  docsBaseSlug?: string; // Default "study-notes" for BetterDocs docs
  parentPageId?: number | null; // Optional WP parent page ID for Pages
  parentPageSlug?: string; // Optional parent slug for predicted Page URLs
  createParentPagePerSeries?: boolean; // Auto-create Grade+Subject parent page when publishing Pages without explicit parentPageId
  customPostType?: string; // REST base slug or path for custom CPT
  customCategoryTaxonomy?: string; // Optional category REST taxonomy slug for custom CPT
  customTagTaxonomy?: string; // Optional tag REST taxonomy slug for custom CPT
  sequentialMenuOrder?: boolean; // Assign sequential menu_order (0, 10000, 10200, ...)
}

export interface NotesMediaItem {
  mediaId: string;
  originalFileName: string;
  seoFileName: string;
  url: string;
  wpMediaUrl?: string;
  wpMediaId?: number;
  sourceLocation: string;
  sourcePage?: number;
  width: number;
  height: number;
  altText?: string;
  caption?: string;
  contextSnippet: string;
  isFeaturedCandidate?: boolean;
}

export interface NotesUnitRef {
  code: string;
  title: string;
  slug: string;
}

export interface NotesLessonUnit {
  id: string;
  index: number;
  strandCode: string;
  strandTitle: string;
  canonicalStrandTitle?: string;
  subStrandCode: string;
  title: string;
  slug: string;
  menuOrder?: number;
  sourceRange: string;
  sourceCharCount: number;
  sourceWordCount: number;
  estimatedInputTokens: number;
  rawTextPreview?: string;
  mediaIds: string[];
  selected: boolean;
  isFrontMatter?: boolean;
  slos?: string[];
  scopeHints?: string[];
  kiqs?: string[];
  visualTier?: "tier1_svg" | "tier2_table" | "tier3_ai" | "none";
  pathway?: string;
  learningArea?: string;
  allocatedLessons?: number;
  targetWordCount?: number;
  referenceContext?: string;
  validationWarnings?: string[];
  prevUnit?: NotesUnitRef | null;
  nextUnit?: NotesUnitRef | null;
}

export interface NotesExtractionSession {
  id: string;
  userId: string;
  fileName: string;
  sourceFileNames?: string[];
  fileType: NotesFileType;
  fileSizeBytes: number;
  pageOrSlideCount: number;
  level: string;
  subject: string;
  hierarchy?: NotesCurriculumHierarchy;
  splitMode: NotesSplitMode;
  outputPackaging?: NotesOutputPackaging;
  inputMode?: NotesInputMode;
  blueprintFileNames?: string[];
  referenceFileNames?: string[];
  kicdWeeklyLessons?: number;
  bookTargetWordCount?: number;
  kicdReference?: KicdCurriculumReference;
  strippedWatermarksCount: number;
  filteredWatermarkImagesCount: number;
  units: NotesLessonUnit[];
  media: NotesMediaItem[];
  createdAt: number;
  updatedAt: number;
}

export type HybridDiagramType =
  | "flowchart"
  | "graph"
  | "number_line"
  | "technical_diagram"
  | "scientific_illustration";

export interface NotesMediaPlacement {
  mediaId: string;
  anchorId?: string;
  targetSection?: string;
  seoFileName: string;
  altText: string;
  caption: string;
  title?: string;
  diagramType?: HybridDiagramType;
  steps?: string[];
  keyPoint?: string;
  imagePrompt?: string;
  reusedFromLibrary?: boolean;
  libraryEntryId?: string;
  url: string;
  pngUrl?: string;
  svgUrl?: string;
  sourceType?: "original_svg" | "ai_raster" | "extracted";
  wpMediaUrl?: string;
  isFeatured?: boolean;
}

export interface DiagramLibraryEntry {
  id: string;
  subject: string;
  grade?: string;
  conceptKeywords: string[];
  diagramType: HybridDiagramType;
  title: string;
  caption: string;
  altText: string;
  seoFileName: string;
  steps?: string[];
  keyPoint?: string;
  imagePrompt?: string;
  pngUrl: string;
  svgUrl?: string;
  sourceType: "original_svg" | "ai_raster";
  usageCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface DryRunDiagramProposal {
  id: string;
  anchorId: string;
  sectionCode?: string;
  sectionTitle: string;
  diagramType: HybridDiagramType;
  title: string;
  caption: string;
  altText: string;
  imagePrompt: string;
  steps: string[];
  keyPoint: string;
  approved: boolean;
  libraryMatch?: DiagramLibraryEntry | null;
  useLibraryMatch?: boolean;
}

export type ImageDistributionMode = "auto" | "unlimited" | "custom";
export type WorkedExamplesMode = "auto" | "standard" | "extended" | "unlimited" | "custom";
export type AssessmentTasksMode = "auto" | "standard" | "comprehensive";

export interface NotesGenerationSettings {
  limitImagesPerDocument: boolean;
  maxImages: number;
  imageDistributionMode: ImageDistributionMode;
  dryRunDiagrams?: boolean;
  workedExamplesMode: WorkedExamplesMode;
  customWorkedExamplesCount?: number;
  includeSubStrandExercises?: boolean;
  subStrandExercisesCount?: number;
  assessmentTasksMode: AssessmentTasksMode;
  assessmentTasksCount?: number;
  includeAnswerKey?: boolean;
  queueAsBatchJob?: boolean;
}

export interface MasterDocWorkedExample {
  id: string;
  number: number;
  difficulty: "Easy" | "Moderate" | "Challenging";
  problem: string;
  solutionHtml: string;
}

export interface MasterDocDiagram {
  id: string;
  anchorId: string;
  diagramType: HybridDiagramType;
  title: string;
  caption: string;
  altText: string;
  steps: string[];
  keyPoint: string;
  imagePrompt?: string;
  pngUrl?: string;
  svgUrl?: string;
  sourceType?: "original_svg" | "ai_raster" | "extracted";
  reusedFromLibrary?: boolean;
}

export interface MasterDocExercise {
  id: string;
  number: number;
  questionHtml: string;
  answerHtml: string;
  marks?: number;
  difficulty?: "Easy" | "Moderate" | "Challenging";
  cognitiveLevel?: "Remember" | "Understand" | "Apply" | "Analyze" | "Evaluate";
}

export interface MasterDocSection {
  id: string;
  code: string;
  heading: string;
  isParentOverview?: boolean;
  bodyHtml: string;
  tablesHtml: string[];
  worked_examples: MasterDocWorkedExample[];
  diagrams: MasterDocDiagram[];
  exercises: MasterDocExercise[];
}

export interface MasterDocEndMatter {
  summaryHtml: string;
  checklistHtml: string;
  glossaryHtml: string;
  mixedExamHtml: string;
  faqs: FaqItem[];
}

export interface MasterDocVersionSnapshot {
  versionId: string;
  label: string;
  createdAt: number;
  sections: MasterDocSection[];
  end_matter: MasterDocEndMatter;
}

export interface MasterDocJson {
  metadata: {
    level: string;
    subject: string;
    strandNumber: string;
    strandTitle: string;
    subStrandCode: string;
    unitTitle: string;
    term: string;
    siteName: string;
  };
  sections: MasterDocSection[];
  end_matter: MasterDocEndMatter;
  version_history: MasterDocVersionSnapshot[];
}

export interface PreflightLintIssue {
  id: string;
  severity: "error" | "warning";
  category:
    | "truncation"
    | "unreplaced_anchor"
    | "entity_leak"
    | "duplicate_overview"
    | "worked_example_sequence"
    | "metadata_leak"
    | "numbering_mismatch"
    | "arithmetic_mismatch"
    | "html_structure"
    | "duplicate_heading"
    | "diagram_mismatch"
    | "qa_hygiene";
  sectionId?: string;
  sectionCode?: string;
  message: string;
  autoRepairable: boolean;
}

export interface PreflightLintReport {
  checkedAt: number;
  passed: boolean;
  errorCount: number;
  warningCount: number;
  issues: PreflightLintIssue[];
}

export interface QuestionBankItem {
  id: string;
  strand: string;
  sub_strand: string;
  difficulty: "Easy" | "Moderate" | "Challenging";
  marks: number;
  cognitive_level: "Remember" | "Understand" | "Apply" | "Analyze" | "Evaluate";
  question_text: string;
  marking_points: string[];
  answer_explanation?: string;
}

export type ExamType =
  | "Opener"
  | "Mid-Term"
  | "End-Term 1"
  | "End-Term 2"
  | "End-Term 3"
  | "End-Year"
  | "Topical Exam / CAT"
  | "Random Quiz"
  | "Full Question Data Bank + Answers";

export type ExamPaperFormat =
  | "Section A Structured + Section B Long"
  | "MCQ + Structured"
  | "Practical / CBC Project";

export interface GeneratedExamSection {
  sectionTitle: string;
  instructions: string;
  questions: QuestionBankItem[];
}

export interface GeneratedExamPack {
  id: string;
  examType: ExamType;
  title: string;
  level: string;
  subject: string;
  term: string;
  totalMarks: number;
  duration: string;
  paperFormat: ExamPaperFormat;
  instructions: string[];
  sections: GeneratedExamSection[];
  createdAt: number;
  modelUsed?: string;
  cachedTokensSaved?: number;
}

export interface CbcLessonPlan {
  id: string;
  week: number;
  lesson: number;
  strand: string;
  sub_strand: string;
  specific_learning_outcomes: string[];
  key_inquiry_question: string;
  core_competencies: string[];
  values: string[];
  pcis: string[];
  learning_resources: string[];
  lesson_development: {
    introduction: string;
    exploration: string;
    guided_practice: string;
    independent_application: string;
    conclusion_reflection: string;
  };
  assessment: string;
  reflection_notes?: string;
}

export interface RecordOfWorkRow {
  id: string;
  week: number;
  lessonRange: string;
  strand: string;
  subStrand: string;
  workCovered: string;
  teachingLearningResources: string;
  reference: string;
  remarks: string;
}

export interface SecondaryResourcesBundle {
  questionBank?: QuestionBankItem[];
  exams?: GeneratedExamPack[];
  lessonPlans?: CbcLessonPlan[];
  recordsOfWork?: RecordOfWorkRow[];
  updatedAt?: number;
}

export interface BatchQueueRecord {
  id: string;
  userId: string;
  jobId: string;
  unitId?: string;
  resourceKind: "notes_unit" | "question_bank" | "exam_pack" | "lesson_plans";
  label: string;
  providerBatchName?: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  model: string;
  discountPct: number;
  estimatedCostUsd: number;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  error?: string;
}

export interface NotesSubSectionProgress {
  code: string;
  title: string;
  status: "pending" | "processing" | "done" | "error";
  wordCount?: number;
  error?: string;
}

export interface NotesGenerationUnitResult {
  unitId: string;
  index: number;
  strandCode: string;
  strandTitle: string;
  canonicalStrandTitle?: string;
  subStrandCode: string;
  title: string;
  slug: string;
  menuOrder?: number;
  hierarchyChain?: string[];
  destinationType?: NotesPublishDestinationType;
  wpPostEndpoint?: string;
  status: "pending" | "processing" | "done" | "error" | "skipped";
  error?: string;
  syncedDraftId?: string;
  wpSiteId?: string;
  wpSiteUrl?: string;
  wpPostId?: string;
  publishedUrl?: string;
  lastWpSyncAt?: number;
  wordCount?: number;
  sourceWordCount?: number;
  targetWordCount?: number;
  visualBudgetSummary?: VisualBudgetSummary;
  promptTokens?: number;
  candidatesTokens?: number;
  mediaCount?: number;
  seoScore?: number;
  primaryCategory?: string;
  secondaryCategories?: string[];
  tags?: string[];
  seoKeywords?: string[];
  seoTitle?: string;
  metaDescription?: string;
  excerpt?: string;
  contentHtml?: string;
  featuredImageUrl?: string | null;
  faqs?: FaqItem[];
  mediaPlacements?: NotesMediaPlacement[];
  masterDoc?: MasterDocJson;
  lintReport?: PreflightLintReport;
  dryRunDiagrams?: DryRunDiagramProposal[];
  secondaryResources?: SecondaryResourcesBundle;
  internalLinksUsed?: string[];
  flaggedNotes?: string[];
  scores?: {
    seo: number;
    plagiarism: number;
    aiSearch: number;
  };
  subSections?: NotesSubSectionProgress[];
  completedSectionsCount?: number;
  totalSectionsCount?: number;
  currentStageLabel?: string;
  qaWarnings?: string[];
  completedAt?: number;
}

export interface NotesGenerationJob {
  id: string;
  sessionId: string;
  userId: string;
  fileName: string;
  level: string;
  subject: string;
  hierarchy?: NotesCurriculumHierarchy;
  destination?: NotesPublishDestinationConfig;
  siteName: string;
  siteLogoUrl?: string;
  targetSiteId?: string;
  urlBasePrefix: string;
  publishMode: "draft" | "publish";
  publisherId?: string;
  publisherName?: string;
  personaId?: string;
  modelMode: "balanced" | "quality" | "cost";
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
  currentStage?: "parsing" | "outlining" | "generating" | "diagrams_docx" | "completed" | "failed";
  currentStageLabel?: string;
  completedSectionsCount?: number;
  totalSectionsCount?: number;
  progress: number;
  currentUnitIndex: number;
  totalPromptTokens: number;
  totalCandidatesTokens: number;
  estimatedCost: number;
  cachedTokensSaved?: number;
  batchQueued?: boolean;
  results: NotesGenerationUnitResult[];
  designTheme?: string;
  visualMode?: "original_svg" | "hybrid" | "extracted";
  originalityMode?: NotesOriginalityMode;
  outputPackaging?: NotesOutputPackaging;
  inputMode?: NotesInputMode;
  generationSettings?: NotesGenerationSettings;
  kicdReference?: KicdCurriculumReference;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  error?: string;
}

export type PublishedCatalogPostType = "post" | "page" | "doc";

export type PublishedCatalogSource =
  | "wordpress_sync"
  | "eduauto_publish"
  | "notes_pipeline"
  | "resource_hub";

export interface PublishedCatalogEntry {
  id: string;
  userId: string;
  siteId: string;
  siteName: string;
  siteHost: string;
  wpPostId?: string | null;
  postType: PublishedCatalogPostType;
  title: string;
  url: string;
  excerpt?: string | null;
  categories: string[];
  tags: string[];
  grade?: string | null;
  term?: string | null;
  year?: string | null;
  source: PublishedCatalogSource;
  publishedAt: number;
  createdAt: number;
  updatedAt: number;
}

export type RelatedLinksOrganizationStyle = "grouped" | "list" | "grid";

export interface QualityGateIssue {
  id: string;
  severity: "blocker" | "warning";
  label: string;
  detail: string;
}

export interface QualityGateReport {
  passed: boolean;
  score: number;
  issues: QualityGateIssue[];
  stats: {
    wordCount: number;
    headingCount: number;
    hasFeaturedImage: boolean;
    slugLength: number;
    unverifiedLinkCount: number;
    missingAltCount: number;
  };
}

export interface CannibalizationMatch {
  source: "catalog" | "draft";
  id: string;
  title: string;
  url?: string | null;
  slug?: string | null;
  overlapScore: number;
  reason: string;
  status?: string;
}

export interface IndexNowPingResult {
  ok: boolean;
  indexNowSubmitted: boolean;
  indexNowStatus?: number;
  indexNowMessage?: string;
  sitemapChecked?: boolean;
  sitemapUrl?: string;
  sitemapStatus?: number;
  urlsSubmitted: string[];
}

export interface ReverseInterlinkCandidate {
  wpPostId: string;
  restBase: string;
  title: string;
  url: string;
  score: number;
  matchedKeywords: string[];
  snippet?: string;
}

export interface BrokenLinkIssue {
  kind: "broken_link" | "placeholder_link" | "broken_media" | "missing_alt";
  url?: string;
  anchorText?: string;
  statusCode?: number;
  detail: string;
}

export interface BrokenLinkPostAudit {
  wpPostId: string;
  restBase: string;
  title: string;
  url: string;
  issues: BrokenLinkIssue[];
}

export interface SiteBrokenLinkAuditReport {
  siteHost: string;
  scannedPosts: number;
  postsWithIssues: number;
  totalIssues: number;
  auditedAt: number;
  posts: BrokenLinkPostAudit[];
}

export interface GscPageMetric {
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  prevClicks: number;
  prevImpressions: number;
  prevPosition: number;
  clickDeltaPct: number;
  bucket: "striking_distance" | "decaying" | "top";
  topQuery?: string;
}

export interface GscQueryMetric {
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface GscAnalyticsReport {
  siteUrl: string;
  fetchedAt: number;
  periodDays: number;
  totalClicks: number;
  totalImpressions: number;
  avgCtr: number;
  avgPosition: number;
  strikingDistancePages: GscPageMetric[];
  decayingPages: GscPageMetric[];
  topPages: GscPageMetric[];
  topQueries: GscQueryMetric[];
}

export interface AnnualRefreshTarget {
  draftId: string;
  title: string;
  detectedYears: string[];
  publishedUrl?: string | null;
  targetSiteId?: string | null;
  wpPostId?: string | null;
  status: string;
}

export type WpEndpointBase = "posts" | "pages" | "docs";

export interface SyncedWpContentItem {
  wpPostId: string;
  endpointBase: WpEndpointBase;
  postType: "post" | "page" | "doc";
  slug: string;
  link: string;
  status: string;
  date: string;
  modified: string;
  title: string;
  excerpt: string;
  wordCount: number;
  headingsOutline: string[];
  first200Words: string;
  shortcodes: string[];
  internalLinkCount: number;
}

export interface GscPageQueryItem {
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface GscCachedPageRow {
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  topQueries: GscPageQueryItem[];
}

export interface GscPageQueryCacheDoc {
  id: string;
  userId: string;
  siteId: string;
  siteUrl: string;
  periodDays: 28 | 90;
  source: "gsc_api" | "csv_upload";
  totalClicks: number;
  totalImpressions: number;
  pagesCount: number;
  pages: GscCachedPageRow[];
  cachedAt: number;
  expiresAt: number;
}

export type RefreshDifficultyTier = "Easy" | "Medium" | "Hard";
export type RefreshEditMode = "SECTION_PATCH" | "FULL_REWRITE";

export interface CannibalizationPeer {
  url: string;
  title: string;
  wpPostId?: string | null;
  position: number;
  impressions: number;
  clicks: number;
  sharedQuery: string;
  queryImpressions: number;
}

export interface RankRefreshOpportunity {
  id: string;
  siteId: string;
  siteName: string;
  wpPostId: string | null;
  endpointBase: WpEndpointBase;
  postType: "post" | "page" | "doc";
  slug: string;
  url: string;
  title: string;
  excerpt: string;
  modified: string;
  daysSinceModified: number;
  wordCount: number;
  headingsOutline: string[];
  first200Words: string;
  shortcodes: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  topQueries: GscPageQueryItem[];
  targetCtr: number;
  estPage1Clicks: number;
  estClickUplift: number;
  difficultyTier: RefreshDifficultyTier;
  easeMultiplier: number;
  freshnessBoost: number;
  priorityScore: number;
  editMode: RefreshEditMode;
  cannibalizationPeers: CannibalizationPeer[];
  unmatchedWp?: boolean;
  customFactSheet?: string;
}

export interface RankRefreshStageAAudit {
  seoTitle: string;
  metaDesc: string;
  difficulty: RefreshDifficultyTier;
  editMode: RefreshEditMode;
  targetKeywords: string[];
  summaryOfChanges: string[];
  missingSections: string[];
  internalLinksToAdd: Array<{
    anchorText: string;
    targetUrl: string;
    reason: string;
  }>;
  modelUsed: string;
  promptTokens: number;
  candidatesTokens: number;
  estimatedCostUsd: number;
}

export interface RankRefreshSectionPatchOutput {
  seoTitle: string;
  metaDesc: string;
  answerSummaryHtml: string;
  updatedTableOrSectionHtml: string;
  faqBlockHtml: string;
  internalLinksBlockHtml: string;
  patchNotes: string;
}

export interface RankRefreshFullRewriteOutput {
  title: string;
  seoTitle: string;
  metaDesc: string;
  contentHtml: string;
  faqs: FaqItem[];
  changesSummary: string;
}

export interface RankRefreshLinkWarning {
  href: string;
  statusCode?: number;
  detail: string;
}

export type RankRefreshQueueStatus =
  | "QUEUED"
  | "AUDITED"
  | "APPROVED"
  | "SKIPPED"
  | "GENERATED"
  | "APPLIED"
  | "ROLLED_BACK"
  | "ERROR";

export interface RankRefreshQueueItem {
  id: string;
  batchId: string;
  opportunity: RankRefreshOpportunity;
  factSheet: string;
  editModeOverride?: RefreshEditMode;
  status: RankRefreshQueueStatus;
  audit?: RankRefreshStageAAudit;
  generated?: {
    editMode: RefreshEditMode;
    modelUsed: string;
    promptTokens: number;
    candidatesTokens: number;
    estimatedCostUsd: number;
    seoTitle: string;
    metaDesc: string;
    finalTitle: string;
    finalHtml: string;
    sectionPatch?: RankRefreshSectionPatchOutput;
    fullRewrite?: RankRefreshFullRewriteOutput;
  };
  wpUpdateResult?: {
    ok: boolean;
    statusCode: number;
    updatedUrl: string;
    modifiedGmt?: string;
    appliedAt: number;
  };
  linkWarnings?: RankRefreshLinkWarning[];
  snapshotId?: string;
  error?: string;
}

export interface RefreshSnapshot {
  id: string;
  batchId: string;
  userId: string;
  siteId: string;
  wpPostId: string;
  endpointBase: WpEndpointBase;
  slug: string;
  url: string;
  title: string;
  excerpt: string;
  content: string;
  status: string;
  capturedAt: number;
  rolledBackAt?: number | null;
}



