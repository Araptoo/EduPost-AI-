import { useState, useEffect, useMemo } from "react";
import { 
  Plus, 
  RefreshCw, 
  FileText, 
  CheckCircle, 
  Clock, 
  TrendingUp, 
  Globe, 
  ExternalLink,
  Search,
  Zap,
  ArrowRight,
  History,
  Filter,
  MapPin,
  Calendar,
  Bell,
  Image as ImageIcon,
  Upload,
  Download,
  Target,
  Trash2,
  AlertCircle,
  AlertTriangle,
  X,
  BookOpen,
  SlidersHorizontal,
  UserCheck
} from "lucide-react";
import { ArticleDraft, TrendingTopic, Competitor, ApiOptimizationSettings, Persona, WPSite, ArticleGenerationOptions, UploadedImageMetadata, PublisherProfile, WPSettings, PublishedCatalogEntry } from "../types";
import { generateEducationArticle, getTrendingTopics, generateArticleFromUrl, getCompetitorAlerts, generateArticleFromImage, generateArticleFromText, generateArticleFromDocument, generateAutoImageMetadata } from "../lib/gemini";
import { estimateGenerationUsage } from "../lib/aiOptimization";
import { getCachedQuotaSnapshot, refreshQuotaSnapshot } from "../lib/ai";
import { DEFAULT_GENERATION_OPTIONS, POST_PURPOSE_PRESETS, WORD_LENGTH_PRESETS, countWordsFromHtml, estimateReadingMinutes, getPurposeLabel } from "../lib/articlePresets";
import {
  buildUnifiedSiteOptions,
  resolveSiteVoiceAudience,
  resolveUnifiedSiteSelection,
} from "../lib/editorialConfig";
import { DEFAULT_PUBLISHER_ID, getSelectedPublisherId, loadPublishers, resolvePublisherById, saveSelectedPublisherId } from "../lib/publishers";
import PublisherManagerModal from "./PublisherManagerModal";
import { doc, setDoc, getDoc, deleteDoc } from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { auth, db, storage, handleFirestoreError, OperationType, sanitizeForFirestore } from "../lib/firebase";
import localforage from "localforage";
import { optimizeImage, readFileAsDataURL, slugifySeoFileName } from "../lib/imageUtils";
import { saveDraftsLocally } from "../lib/storage";
import { useSecurityPin } from "../context/SecurityPinContext";
import { findCannibalizationMatches } from "../lib/seoUtils";
import { loadPublishedCatalog } from "../lib/publishedCatalog";

export default function Dashboard({
  drafts,
  setDrafts,
  onEdit,
  competitors = [],
  isSuperAdmin = false,
  optimization,
  personas = [],
  sites = [],
  settings,
  onSaveSettings,
  lastEditedDraftId,
}: {
  drafts: ArticleDraft[];
  setDrafts: (d: ArticleDraft[]) => void;
  onEdit: (d: ArticleDraft) => void;
  competitors?: Competitor[];
  isSuperAdmin?: boolean;
  optimization?: ApiOptimizationSettings;
  personas?: Persona[];
  sites?: WPSite[];
  settings?: WPSettings;
  onSaveSettings?: (s: WPSettings) => void;
  lastEditedDraftId?: string | null;
}) {
  const { requirePinConfirmation } = useSecurityPin();
  const [topic, setTopic] = useState("");
  const [urls, setUrls] = useState<string[]>([""]);
  const [textSnippet, setTextSnippet] = useState("");
  const [imageFiles, setImageFiles] = useState<File[]>([]);
  const [imagePreviews, setImagePreviews] = useState<string[]>([]);
  const [documentFiles, setDocumentFiles] = useState<File[]>([]);

  const [generationOptions, setGenerationOptions] = useState<ArticleGenerationOptions>({
    ...DEFAULT_GENERATION_OPTIONS,
    siteName: "Teacher.co.ke",
    targetKeyword: "",
    rawFacts: "",
    strictRawFacts: false,
  });

  const getEstimatedCost = () => {
    const estimate = estimateGenerationUsage({
      optimization,
      targetWordCount: generationOptions.targetWordCount,
      evergreenResearch: generationOptions.evergreenResearch,
      extraInputChars: (generationOptions.rawFacts?.length || 0) + (textSnippet?.length || 0),
      hasUrl: genMode === "url",
      imageCount: genMode === "image" ? imageFiles.length : 0,
      documentCount: genMode === "document" ? documentFiles.length : 0,
      quota: getCachedQuotaSnapshot() || undefined,
    });
    return estimate.expectedPaidCostUsd;
  };
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>("");
  const [publishers, setPublishers] = useState<PublisherProfile[]>(() => loadPublishers(settings?.publishers));
  const [selectedPublisherId, setSelectedPublisherId] = useState<string>(() =>
    getSelectedPublisherId(settings?.defaultPublisherId || DEFAULT_PUBLISHER_ID)
  );
  const [isPublisherModalOpen, setIsPublisherModalOpen] = useState(false);

  useEffect(() => {
    const synced = loadPublishers(settings?.publishers);
    setPublishers(synced);
    if (!synced.some((p) => p.id === selectedPublisherId)) {
      const nextId = synced[0]?.id || DEFAULT_PUBLISHER_ID;
      setSelectedPublisherId(nextId);
      saveSelectedPublisherId(nextId);
    }
  }, [settings?.publishers]);

  const [genMode, setGenMode] = useState<"topic" | "url" | "text" | "image" | "document">("topic");
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationStatus, setGenerationStatus] = useState("");
  const [error, setError] = useState("");
  const [syncNotice, setSyncNotice] = useState("");
  const [draftSearch, setDraftSearch] = useState("");
  const [draftStatusFilter, setDraftStatusFilter] = useState<"all" | "published" | "draft" | "scheduled">("all");
  const [trending, setTrending] = useState<TrendingTopic[]>([]);
  const [isLoadingTrending, setIsLoadingTrending] = useState(false);
  const [trendingFilters, setTrendingFilters] = useState({
    period: "24h",
    location: "Kenya",
    keywords: "",
    sortBy: "recent" as "recent" | "hits" | "traffic"
  });
  const [showFilters, setShowFilters] = useState(false);
  const [competitorAlerts, setCompetitorAlerts] = useState<any[]>([]);
  const [isLoadingAlerts, setIsLoadingAlerts] = useState(false);
  const [alertsError, setAlertsError] = useState("");
  const [isSyncing, setIsSyncing] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [publishedCatalog, setPublishedCatalog] = useState<PublishedCatalogEntry[]>([]);

  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    let cancelled = false;
    loadPublishedCatalog({ userId: uid, isSuperAdmin, drafts, sites })
      .then((entries) => {
        if (!cancelled) setPublishedCatalog(entries);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [drafts, sites, isSuperAdmin]);

  const siteVoiceOptions = useMemo(() => buildUnifiedSiteOptions(sites), [sites]);

  const selectedSiteOption = useMemo(
    () =>
      resolveUnifiedSiteSelection(
        siteVoiceOptions,
        generationOptions.targetSiteId,
        generationOptions.siteName
      ),
    [siteVoiceOptions, generationOptions.targetSiteId, generationOptions.siteName]
  );

  const matchedSiteForVoice = useMemo(() => {
    if (selectedSiteOption?.siteId) {
      const exact = sites.find((s) => s.id === selectedSiteOption.siteId);
      if (exact) return exact;
    }
    const voice = (selectedSiteOption?.siteName || generationOptions.siteName || "").toLowerCase();
    return (
      sites.find(
        (s) =>
          s.name.toLowerCase().includes(voice) ||
          s.wpUrl.toLowerCase().includes(voice)
      ) || sites[0]
    );
  }, [sites, selectedSiteOption, generationOptions.siteName]);

  const topicCannibalizationMatches = useMemo(() => {
    const probeTitle = topic.trim() || (generationOptions.targetKeyword || "").trim();
    if (!probeTitle || probeTitle.length < 4) return [];
    return findCannibalizationMatches({
      title: probeTitle,
      focusKeyword: generationOptions.targetKeyword || "",
      targetSiteId: matchedSiteForVoice?.id,
      targetSiteUrl: matchedSiteForVoice?.wpUrl,
      catalog: publishedCatalog,
      drafts,
    });
  }, [topic, generationOptions.targetKeyword, matchedSiteForVoice, publishedCatalog, drafts]);

  useEffect(() => {
    loadCachedData();
  }, [JSON.stringify(competitors)]);

  const handleSyncFromWordPress = async () => {
    if (!auth.currentUser || sites.length === 0) return;
    
    setIsSyncing(true);
    setError("");
    
    try {
      let allNewDrafts: ArticleDraft[] = [];
      
      for (const site of sites) {
        const res = await fetch("/api/wp-posts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            wpUrl: site.wpUrl,
            username: site.username,
            password: site.appPassword,
            perPage: 10
          })
        });
        
        if (!res.ok) {
          console.error(`Failed to fetch posts from ${site.name}`);
          continue;
        }
        
        const posts = await res.json();
        
        for (const post of posts) {
          // Check if draft already exists (by wpPostId and siteId)
          const exists = drafts.find(d => d.wpPostId === String(post.id) && d.targetSiteId === site.id);
          if (exists) continue;
          
          const draftId = crypto.randomUUID();
          const versionId = crypto.randomUUID();
          
          const newDraft: ArticleDraft = {
            id: draftId,
            userId: auth.currentUser.uid,
            activeVersionId: versionId,
            type: "article",
            status: "published",
            targetSiteId: site.id,
            wpPostId: String(post.id),
            publishedUrl: post.publishedUrl,
            createdAt: new Date(post.date).getTime(),
            imageSuggestions: [],
            uploadedImages: [],
            versions: [
              {
                id: versionId,
                draftId: draftId,
                userId: auth.currentUser.uid,
                versionNumber: 1,
                title: post.title,
                content: post.content,
                excerpt: post.excerpt,
                seoKeywords: [],
                categories: post.categories,
                tags: post.tags,
                scores: { seo: 0, plagiarism: 0, aiSearch: 0 },
                featuredImageUrl: post.featuredImageUrl,
                createdAt: new Date(post.date).getTime(),
                status: "published"
              }
            ]
          };
          allNewDrafts.push(newDraft);
        }
      }
      
      if (allNewDrafts.length > 0) {
        const updatedDrafts = [...drafts, ...allNewDrafts];
        setDrafts(updatedDrafts);
        
        // Sync to Firestore
        for (const draft of allNewDrafts) {
          const draftRef = doc(db, "drafts", draft.id);
          await setDoc(draftRef, sanitizeForFirestore(draft));
        }
        
        // Update local storage
        saveDraftsLocally(auth.currentUser.uid, updatedDrafts);
      }
      
      setSyncNotice(`Synced ${allNewDrafts.length} new post(s) from WordPress.`);
    } catch (err: any) {
      setError("Sync failed: " + err.message);
    } finally {
      setIsSyncing(false);
    }
  };

  const loadCachedData = async () => {
    if (!auth.currentUser) return;
    void refreshQuotaSnapshot(false);

    // Passive cache load ONLY — never silently burn AI tokens on Dashboard mount
    try {
      const trendingRef = doc(db, "cache", "trending");
      const trendingSnap = await getDoc(trendingRef);
      if (trendingSnap.exists() && Array.isArray(trendingSnap.data()?.topics) && trendingSnap.data().topics.length > 0) {
        setTrending(trendingSnap.data().topics);
      } else {
        setTrending([
          {
            title: "TSC Teacher Recruitment & JSS Deployment",
            platform: "News",
            relevance: "High",
            description: "Latest updates on Teachers Service Commission recruitment and Junior School staffing.",
          },
          {
            title: "CBC Grade 9 Assessment Guidelines",
            platform: "Google Trends",
            relevance: "High",
            description: "KNEC guidelines on Junior School projects and national assessments.",
          },
          {
            title: "HEF University & TVET Funding Model",
            platform: "Portal",
            relevance: "Medium",
            description: "Application windows, bands, and HELB upkeep disbursement timelines.",
          },
        ]);
      }
    } catch (err) {
      console.warn("Could not load trending cache from firestore:", err);
    }

    if (competitors && competitors.length > 0) {
      try {
        const alertsRef = doc(db, "cache", "alerts");
        const alertsSnap = await getDoc(alertsRef);
        if (alertsSnap.exists() && Array.isArray(alertsSnap.data()?.alerts)) {
          setCompetitorAlerts(alertsSnap.data().alerts);
        }
      } catch (err) {
        console.warn("Could not load alerts cache from firestore:", err);
      }
    }
  };

  const fetchCompetitorAlerts = async () => {
    if (!competitors || competitors.length === 0) return;
    setIsLoadingAlerts(true);
    setAlertsError("");
    try {
      const alerts = await getCompetitorAlerts(competitors, optimization);
      setCompetitorAlerts(alerts);
      
      // Save to cache
      await setDoc(doc(db, "cache", "alerts"), {
        alerts,
        timestamp: Date.now()
      });
    } catch (err) {
      console.error("Failed to fetch competitor alerts", err);
      setAlertsError("Failed to load competitor alerts. API quota might be exceeded.");
    } finally {
      setIsLoadingAlerts(false);
    }
  };

  const fetchTrending = async () => {
    setIsLoadingTrending(true);
    try {
      const data = await getTrendingTopics(trendingFilters, optimization);
      setTrending(data);

      // Save to cache
      await setDoc(doc(db, "cache", "trending"), {
        topics: data,
        timestamp: Date.now()
      });
    } catch (err) {
      console.error("Failed to fetch trending topics", err);
    } finally {
      setIsLoadingTrending(false);
    }
  };

  const handleGenerate = async () => {
    setIsGenerating(true);
    setError("");
    setGenerationStatus(
      generationOptions.evergreenResearch
        ? `Researching verified facts and compiling ${generationOptions.targetWordCount.toLocaleString()}-word ${getPurposeLabel(generationOptions.purpose)}...`
        : `Synthesizing ${generationOptions.targetWordCount.toLocaleString()}-word ${getPurposeLabel(generationOptions.purpose)}...`
    );
    try {
      const selectedPersona = personas.find(p => p.id === selectedPersonaId);
      const personaInstructions = selectedPersona ? selectedPersona.instructions : undefined;
      const resolvedPublisher = resolvePublisherById(selectedPublisherId, publishers);
      const effectiveGenOptions: ArticleGenerationOptions = {
        ...generationOptions,
        publisherId: resolvedPublisher.id,
      };

      let result;
      let uploadedImages: UploadedImageMetadata[] = [];

      if (genMode === "topic") {
        if (!topic) throw new Error("Please enter a topic");
        result = await generateEducationArticle(topic, personaInstructions, optimization, effectiveGenOptions);
      } else if (genMode === "url") {
        const validUrls = urls.filter(u => u.trim() !== "");
        if (validUrls.length === 0) throw new Error("Please enter at least one valid URL");
        result = await generateArticleFromUrl(validUrls, personaInstructions, optimization, effectiveGenOptions);
      } else if (genMode === "text") {
        if (!textSnippet) throw new Error("Please enter some text");
        result = await generateArticleFromText(textSnippet, personaInstructions, optimization, effectiveGenOptions);
      } else if (genMode === "image") {
        if (imageFiles.length === 0) throw new Error("Please select at least one image");
        
        const imagesData = await Promise.all(imageFiles.map(async (file, idx) => {
          const dataUrl = imagePreviews[idx] || await readFileAsDataURL(file);
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          return { base64, mimeType: file.type || "image/jpeg" };
        }));
        
        result = await generateArticleFromImage(imagesData, personaInstructions, optimization, effectiveGenOptions);

        // Auto-optimize and auto-tag uploaded images before uploading
        if (auth.currentUser) {
          setGenerationStatus("Auto-optimizing & tagging uploaded reference images...");
          for (let i = 0; i < imageFiles.length; i++) {
            const file = imageFiles[i];
            const imageId = crypto.randomUUID();
            const targetSite = matchedSiteForVoice || sites?.[0];
            const previewDataUrl = imagePreviews[i];

            const optimized = await optimizeImage(file, settings?.imageOptimization, previewDataUrl);
            const imgMeta = await generateAutoImageMetadata(
              {
                base64: optimized.base64,
                mimeType: optimized.mimeType,
                fileName: file.name,
                articleTitle: result.title,
                articleTopic: topic,
                seoKeywords: result.seoKeywords,
              },
              optimization
            );

            const ext = optimized.mimeType.split("/")[1]?.replace("jpeg", "jpg") || "webp";
            const seoFileName = slugifySeoFileName(imgMeta.seoFileName || result.title || file.name, ext);
            const finalOptimizedFile = new File([optimized.file], seoFileName, { type: optimized.mimeType });

            if (targetSite) {
              try {
                const res = await fetch("/api/wp-upload", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    wpUrl: targetSite.wpUrl,
                    username: targetSite.username,
                    password: targetSite.appPassword,
                    fileData: optimized.base64,
                    fileName: seoFileName,
                    mimeType: optimized.mimeType,
                    title: imgMeta.caption || imgMeta.alt,
                    alt_text: imgMeta.alt,
                    caption: imgMeta.caption,
                    description: imgMeta.description,
                    tags: imgMeta.tags,
                  })
                });
                const data = await res.json();
                if (res.ok) {
                  uploadedImages.push({
                    id: imageId,
                    url: data.url,
                    name: seoFileName,
                    alt: imgMeta.alt,
                    caption: imgMeta.caption,
                    description: imgMeta.description,
                    tags: imgMeta.tags,
                    seoFileName,
                    optimized: optimized.wasOptimized,
                    originalSizeKB: optimized.originalSizeKB,
                    optimizedSizeKB: optimized.optimizedSizeKB,
                    mimeType: optimized.mimeType,
                  });
                } else {
                  throw new Error(data.error);
                }
              } catch {
                const storageRef = ref(storage, `images/${auth.currentUser.uid}/temp/${imageId}_${seoFileName}`);
                await uploadBytes(storageRef, finalOptimizedFile);
                const downloadURL = await getDownloadURL(storageRef);
                uploadedImages.push({
                  id: imageId,
                  url: downloadURL,
                  name: seoFileName,
                  alt: imgMeta.alt,
                  caption: imgMeta.caption,
                  description: imgMeta.description,
                  tags: imgMeta.tags,
                  seoFileName,
                  optimized: optimized.wasOptimized,
                  originalSizeKB: optimized.originalSizeKB,
                  optimizedSizeKB: optimized.optimizedSizeKB,
                  mimeType: optimized.mimeType,
                });
              }
            } else {
              const storageRef = ref(storage, `images/${auth.currentUser.uid}/temp/${imageId}_${seoFileName}`);
              await uploadBytes(storageRef, finalOptimizedFile);
              const downloadURL = await getDownloadURL(storageRef);
              uploadedImages.push({
                id: imageId,
                url: downloadURL,
                name: seoFileName,
                alt: imgMeta.alt,
                caption: imgMeta.caption,
                description: imgMeta.description,
                tags: imgMeta.tags,
                seoFileName,
                optimized: optimized.wasOptimized,
                originalSizeKB: optimized.originalSizeKB,
                optimizedSizeKB: optimized.optimizedSizeKB,
                mimeType: optimized.mimeType,
              });
            }
          }
        }
      } else if (genMode === "document") {
        if (documentFiles.length === 0) throw new Error("Please select at least one document");
        
        const docsData = await Promise.all(documentFiles.map(async (file) => {
          const dataUrl = await readFileAsDataURL(file);
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          return { base64, mimeType: file.type };
        }));
        
        result = await generateArticleFromDocument(docsData, personaInstructions, optimization, effectiveGenOptions);
      }

      const versionId = crypto.randomUUID();
      const draftId = crypto.randomUUID();
      const generatedWordCount = countWordsFromHtml(result.content);
      
      const effectiveSiteName =
        result.siteName || selectedSiteOption?.siteName || generationOptions.siteName || "Teacher.co.ke";
      const resolvedTargetSiteId = matchedSiteForVoice?.id || generationOptions.targetSiteId || null;

      const newDraft: ArticleDraft = {
        id: draftId,
        userId: auth.currentUser?.uid || "",
        activeVersionId: versionId,
        type: "article",
        status: "draft",
        targetSiteId: resolvedTargetSiteId,
        versions: [
          {
            id: versionId,
            draftId: draftId,
            userId: auth.currentUser?.uid || "",
            versionNumber: 1,
            title: result.title,
            seoTitle: result.seoTitle || null,
            urlSlug: result.urlSlug || null,
            siteName: effectiveSiteName,
            targetSiteId: resolvedTargetSiteId,
            faqs: result.faqs || [],
            content: result.content,
            articleMarkdown: result.articleMarkdown || null,
            publisherId: result.publisherId || resolvedPublisher.id,
            publisherName: result.publisherName || resolvedPublisher.display_name,
            excerpt: result.excerpt,
            seoKeywords: result.seoKeywords,
            tags: result.tags || [],
            categories: result.categories || [],
            scores: result.scores || { seo: 0, plagiarism: 0, aiSearch: 0 },
            featuredImageUrl: uploadedImages[0]?.url || null,
            createdAt: Date.now(),
            status: "draft",
            personaId: selectedPersonaId || undefined,
            socialMediaSnippets: result.socialMediaSnippets || [],
            postPurpose: generationOptions.purpose,
            lengthPreset: generationOptions.lengthPreset,
            targetWordCount: generationOptions.targetWordCount,
            wordCount: generatedWordCount,
            isEvergreen: generationOptions.evergreenResearch,
          },
        ],
        imageSuggestions: result.imageSuggestions || [],
        uploadedImages: uploadedImages,
        createdAt: Date.now(),
      };

      if (auth.currentUser) {
        try {
          const newDrafts = [...drafts, newDraft];
          setDrafts(newDrafts);
          
          saveDraftsLocally(auth.currentUser.uid, newDrafts);

          // Sync to Firestore
          const draftRef = doc(db, "drafts", newDraft.id);
          await setDoc(draftRef, sanitizeForFirestore(newDraft));
        } catch (error) {
          console.error("Failed to save draft", error);
          handleFirestoreError(error, OperationType.WRITE, `drafts/${newDraft.id}`);
        }
      }

      onEdit(newDraft);
      setTopic("");
      setUrls([""]);
      setTextSnippet("");
      setImageFiles([]);
      setImagePreviews([]);
      setDocumentFiles([]);
    } catch (err: any) {
      setError(err.message || "Failed to generate article.");
    } finally {
      setIsGenerating(false);
      setGenerationStatus("");
    }
  };

  return (
    <div className="max-w-7xl mx-auto py-12 px-8">
      <div className="flex flex-col lg:flex-row gap-12">
        {/* Main Content */}
        <div className="flex-1 min-w-0">
          <header className="mb-12 flex flex-col md:flex-row md:items-end justify-between gap-6">
            <div className="space-y-2">
              <div className="flex items-center gap-3 mb-1">
                <div className="w-2 h-8 bg-primary rounded-full" />
                <h2 className="text-4xl font-black text-foreground tracking-tight leading-none">
                  {isSuperAdmin ? "Global Intelligence" : "Content Command"}
                </h2>
              </div>
              <p className="text-muted-foreground font-semibold text-lg max-w-xl leading-relaxed">
                {isSuperAdmin 
                  ? "Platform-wide orchestration and strategic intelligence." 
                  : "High-performance research and automated publishing for teacher.co.ke."}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button
                onClick={handleSyncFromWordPress}
                disabled={isSyncing || sites.length === 0}
                className="flex items-center gap-2 px-4 py-2 bg-muted hover:bg-muted-hover text-muted-foreground rounded-xl text-[10px] font-black uppercase tracking-widest transition-all disabled:opacity-50"
              >
                {isSyncing ? <RefreshCw className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                Sync from WordPress
              </button>
              {isSuperAdmin && (
                <div className="px-4 py-2 bg-primary text-white rounded-xl text-[10px] font-black uppercase tracking-[0.2em] shadow-lg shadow-primary/20 border border-white/10">
                  Admin Authority
                </div>
              )}
            </div>
          </header>

          {syncNotice && (
            <div className="mb-6 p-4 bg-emerald-500/10 border border-emerald-500/20 rounded-2xl flex items-center justify-between gap-3 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              <span>{syncNotice}</span>
              <button onClick={() => setSyncNotice("")} className="p-1 hover:opacity-70" title="Dismiss notice">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <div className="bg-card rounded-3xl shadow-xl shadow-black/5 border border-border overflow-hidden mb-12 group transition-all hover:shadow-2xl hover:shadow-black/10">
            <div className="flex bg-muted/30 p-2 gap-1 overflow-x-auto scrollbar-hide border-b border-border">
              {[
                { id: "topic", icon: Search, label: "Topic Research" },
                { id: "url", icon: Globe, label: "URL Intelligence" },
                { id: "text", icon: FileText, label: "Text Expansion" },
                { id: "image", icon: ImageIcon, label: "Visual Context" },
                { id: "document", icon: Upload, label: "Document Upload" },
              ].map((mode) => (
                <button
                  key={mode.id}
                  onClick={() => setGenMode(mode.id as any)}
                  className={`flex-1 min-w-[140px] flex items-center justify-center gap-2.5 py-3.5 px-6 rounded-2xl text-xs font-black uppercase tracking-widest transition-all ${
                    genMode === mode.id 
                      ? "bg-card text-primary shadow-sm border border-border" 
                      : "text-muted-foreground hover:bg-card/50 hover:text-foreground"
                  }`}
                >
                  <mode.icon className={`w-4 h-4 shrink-0 ${genMode === mode.id ? "text-primary" : "text-muted-foreground/50"}`} />
                  {mode.label}
                </button>
              ))}
            </div>

            <div className="p-8">
              <div className="flex flex-col gap-6">
                <div className="flex flex-col xl:flex-row gap-5">
                  <div className="w-full xl:w-56 shrink-0">
                    <label className="block text-[10px] font-black text-foreground uppercase tracking-widest mb-2 ml-1">Site Voice</label>
                    <div className="relative">
                      <select
                        value={selectedSiteOption?.value || ""}
                        onChange={(e) => {
                          const opt = siteVoiceOptions.find((o) => o.value === e.target.value);
                          if (!opt) return;
                          setGenerationOptions((prev) => ({
                            ...prev,
                            siteName: opt.siteName,
                            targetSiteId: opt.siteId || undefined,
                          }));
                        }}
                        disabled={isGenerating}
                        className="w-full px-4 py-4 bg-muted/50 border border-border rounded-2xl focus:ring-4 focus:ring-primary/10 focus:border-primary outline-none transition-all font-bold text-sm appearance-none cursor-pointer hover:bg-muted/70 text-foreground"
                      >
                        {siteVoiceOptions.map((s) => (
                          <option key={s.value} value={s.value}>{s.label}</option>
                        ))}
                      </select>
                      <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-primary">
                        <ArrowRight className="w-4 h-4 rotate-90" />
                      </div>
                    </div>
                  </div>

                  <div className="w-full xl:w-56 shrink-0">
                    <label className="block text-[10px] font-black text-foreground uppercase tracking-widest mb-2 ml-1">Writing Persona</label>
                    <div className="relative">
                      <select
                        value={selectedPersonaId}
                        onChange={(e) => setSelectedPersonaId(e.target.value)}
                        className="w-full px-4 py-4 bg-muted/50 border border-border rounded-2xl focus:ring-4 focus:ring-primary/10 focus:border-primary outline-none transition-all font-bold text-sm appearance-none cursor-pointer hover:bg-muted/70 text-foreground"
                      >
                        <option value="">Default Editorial Tone</option>
                        {personas.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                      <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-primary">
                        <ArrowRight className="w-4 h-4 rotate-90" />
                      </div>
                    </div>
                  </div>

                  <div className="w-full xl:w-64 shrink-0">
                    <div className="flex items-center justify-between gap-2 mb-2 ml-1">
                      <label className="block text-[10px] font-black text-foreground uppercase tracking-widest">
                        Select Publisher / Author
                      </label>
                      <button
                        type="button"
                        onClick={() => setIsPublisherModalOpen(true)}
                        className="text-[10px] font-black text-primary hover:underline uppercase tracking-wider flex items-center gap-1"
                      >
                        <UserCheck className="w-3 h-3" />
                        Manage Publishers
                      </button>
                    </div>
                    <div className="relative">
                      <select
                        value={selectedPublisherId}
                        onChange={(e) => {
                          setSelectedPublisherId(e.target.value);
                          saveSelectedPublisherId(e.target.value);
                        }}
                        disabled={isGenerating}
                        className="w-full px-4 py-4 bg-muted/50 border border-border rounded-2xl focus:ring-4 focus:ring-primary/10 focus:border-primary outline-none transition-all font-bold text-sm appearance-none cursor-pointer hover:bg-muted/70 text-foreground"
                      >
                        {publishers.map((pub) => (
                          <option key={pub.id} value={pub.id}>
                            {pub.display_name}
                          </option>
                        ))}
                      </select>
                      <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-primary">
                        <ArrowRight className="w-4 h-4 rotate-90" />
                      </div>
                    </div>
                  </div>
                  
                  <div className="flex-1 min-w-0">
                    <label className="block text-[10px] font-black text-foreground uppercase tracking-widest mb-2 ml-1">
                      {genMode === "topic" ? "Research Subject" : genMode === "url" ? "Source URLs" : genMode === "text" ? "Context Snippet" : genMode === "image" ? "Reference Images" : "Reference Documents"}
                    </label>
                    {genMode === "topic" ? (
                      <input
                        type="text"
                        placeholder="e.g. 'Impact of CBC on Secondary Schools 2026'"
                        value={topic}
                        onChange={(e) => setTopic(e.target.value)}
                        className="w-full px-6 py-4 bg-muted/50 border border-border rounded-2xl focus:ring-4 focus:ring-primary/10 focus:border-primary outline-none transition-all font-bold text-sm placeholder:text-muted-foreground/60 hover:bg-muted/70 text-foreground"
                        disabled={isGenerating}
                      />
                    ) : genMode === "url" ? (
                      <div className="space-y-3">
                        {urls.map((u, idx) => (
                          <div key={idx} className="flex gap-2">
                            <input
                              type="url"
                              placeholder="https://news.example.com/education-update"
                              value={u}
                              onChange={(e) => {
                                const newUrls = [...urls];
                                newUrls[idx] = e.target.value;
                                setUrls(newUrls);
                              }}
                              className="flex-1 px-6 py-4 bg-muted/50 border border-border rounded-2xl focus:ring-4 focus:ring-primary/10 focus:border-primary outline-none transition-all font-bold text-sm placeholder:text-muted-foreground/60 hover:bg-muted/70 text-foreground"
                              disabled={isGenerating}
                            />
                            {urls.length > 1 && (
                              <button
                                onClick={() => setUrls(urls.filter((_, i) => i !== idx))}
                                className="p-4 bg-muted hover:bg-destructive/10 text-muted-foreground hover:text-destructive rounded-2xl transition-all"
                              >
                                <Plus className="w-4 h-4 rotate-45" />
                              </button>
                            )}
                          </div>
                        ))}
                        <button
                          onClick={() => setUrls([...urls, ""])}
                          className="flex items-center gap-2 px-4 py-2 text-[10px] font-black uppercase tracking-widest text-primary hover:bg-primary/5 rounded-xl transition-all"
                        >
                          <Plus className="w-4 h-4" /> Add another URL
                        </button>
                      </div>
                    ) : genMode === "text" ? (
                      <textarea
                        placeholder="Paste press releases, notes, or social updates..."
                        value={textSnippet}
                        onChange={(e) => setTextSnippet(e.target.value)}
                        className="w-full px-6 py-4 bg-muted/50 border border-border rounded-2xl focus:ring-4 focus:ring-primary/10 focus:border-primary outline-none transition-all font-bold text-sm placeholder:text-muted-foreground/60 min-h-[120px] resize-none hover:bg-muted/70 text-foreground"
                        disabled={isGenerating}
                      />
                    ) : genMode === "image" ? (
                      <div className="space-y-4">
                        <div className="flex flex-wrap gap-4">
                          <label className="w-32 h-32 flex flex-col items-center justify-center border-2 border-dashed border-border rounded-2xl cursor-pointer hover:bg-muted/70 hover:border-primary/50 transition-all group/upload bg-muted/30 shrink-0">
                            <Upload className="w-6 h-6 text-primary mb-1" />
                            <p className="text-[8px] font-black text-foreground uppercase tracking-widest">Add Image</p>
                            <input 
                              type="file" 
                              className="hidden" 
                              accept="image/*"
                              multiple
                              onChange={async (e) => {
                                const files = Array.from(e.target.files || []);
                                if (files.length > 0) {
                                  const loaded = await Promise.all(
                                    files.map(async (file) => {
                                      try {
                                        const preview = await readFileAsDataURL(file);
                                        return { file, preview };
                                      } catch (err: any) {
                                        setError(err?.message || `Failed to read ${file.name}`);
                                        return null;
                                      }
                                    })
                                  );
                                  const valid = loaded.filter(Boolean) as { file: File; preview: string }[];
                                  if (valid.length > 0) {
                                    setImageFiles(prev => [...prev, ...valid.map(v => v.file)]);
                                    setImagePreviews(prev => [...prev, ...valid.map(v => v.preview)]);
                                  }
                                }
                                e.target.value = "";
                              }}
                              disabled={isGenerating}
                            />
                          </label>
                          {imagePreviews.map((preview, idx) => (
                            <div key={idx} className="relative w-32 h-32 rounded-2xl overflow-hidden border border-border shadow-md shrink-0 group/preview">
                              <img src={preview} alt="Preview" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                              <button
                                onClick={() => {
                                  setImageFiles(prev => prev.filter((_, i) => i !== idx));
                                  setImagePreviews(prev => prev.filter((_, i) => i !== idx));
                                }}
                                className="absolute top-2 right-2 bg-black/70 text-white rounded-full p-1.5 hover:bg-destructive transition-all opacity-100 sm:opacity-0 sm:group-hover/preview:opacity-100 sm:scale-75 sm:group-hover/preview:scale-100"
                              >
                                <Plus className="w-4 h-4 rotate-45" />
                              </button>
                            </div>
                          ))}
                        </div>
                        <p className="text-[10px] text-muted-foreground font-bold">Upload one or more reference images (PNG, JPG up to 10MB each)</p>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <div className="flex flex-wrap gap-4">
                          <label className="w-full flex flex-col items-center justify-center px-6 py-8 border-2 border-dashed border-border rounded-2xl cursor-pointer hover:bg-muted/70 hover:border-primary/50 transition-all group/upload bg-muted/30">
                            <div className="flex flex-col items-center justify-center">
                              <div className="w-12 h-12 rounded-xl bg-primary/10 flex items-center justify-center mb-3 group-hover/upload:scale-110 transition-transform shadow-lg shadow-primary/5">
                                <Upload className="w-6 h-6 text-primary" />
                              </div>
                              <p className="text-xs font-black text-foreground uppercase tracking-widest group-hover/upload:text-primary transition-colors">Upload Documents</p>
                              <p className="text-[10px] text-muted-foreground font-bold mt-1">PDF, DOCX, TXT up to 20MB</p>
                            </div>
                            <input 
                              type="file" 
                              className="hidden" 
                              accept=".pdf,.docx,.doc,.txt"
                              multiple
                              onChange={(e) => {
                                const files = Array.from(e.target.files || []);
                                if (files.length > 0) {
                                  setDocumentFiles(prev => [...prev, ...files]);
                                }
                              }}
                              disabled={isGenerating}
                            />
                          </label>
                        </div>
                        {documentFiles.length > 0 && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {documentFiles.map((file, idx) => (
                              <div key={idx} className="flex items-center justify-between p-3 bg-muted/50 border border-border rounded-xl">
                                <div className="flex items-center gap-3 overflow-hidden">
                                  <FileText className="w-4 h-4 text-primary shrink-0" />
                                  <span className="text-xs font-bold truncate">{file.name}</span>
                                </div>
                                <button
                                  onClick={() => setDocumentFiles(prev => prev.filter((_, i) => i !== idx))}
                                  className="p-1 hover:text-destructive transition-colors"
                                >
                                  <Plus className="w-4 h-4 rotate-45" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Target Keyword & Raw Facts Grounding */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-4 border-t border-border/70">
                  <div className="lg:col-span-5 space-y-2">
                    <label className="block text-[11px] font-bold text-foreground uppercase tracking-wider ml-1">
                      Target Keyword (SEO H1 &amp; Slug)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. TSC intern teacher recruitment 2026"
                      value={generationOptions.targetKeyword || ""}
                      onChange={(e) => setGenerationOptions((prev) => ({ ...prev, targetKeyword: e.target.value }))}
                      disabled={isGenerating}
                      className="w-full px-4 py-3 bg-muted/50 border border-border rounded-xl focus:ring-2 focus:ring-primary/15 focus:border-primary outline-none transition-all font-semibold text-sm placeholder:text-muted-foreground/60 text-foreground"
                    />
                    <p className="text-xs text-muted-foreground ml-1">
                      {selectedSiteOption?.audience || resolveSiteVoiceAudience(generationOptions.siteName, matchedSiteForVoice?.wpUrl)}
                    </p>
                  </div>

                  <div className="lg:col-span-7 space-y-2">
                    <div className="flex items-center justify-between gap-2 ml-1">
                      <label className="block text-[11px] font-bold text-foreground uppercase tracking-wider">
                        Verified Raw Facts / Circular Notes (Optional unless Strict)
                      </label>
                      <label className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={Boolean(generationOptions.strictRawFacts)}
                          onChange={(e) => setGenerationOptions((prev) => ({ ...prev, strictRawFacts: e.target.checked }))}
                          disabled={isGenerating}
                          className="rounded border-border text-primary focus:ring-primary"
                        />
                        Strict Raw Facts Only
                      </label>
                    </div>
                    <textarea
                      rows={2}
                      placeholder="Paste dates, deadlines, KES figures, T-Scale grades, USSD/Paybills, or official portal URLs. Leave blank to auto-research via Google Search."
                      value={generationOptions.rawFacts || ""}
                      onChange={(e) => setGenerationOptions((prev) => ({ ...prev, rawFacts: e.target.value }))}
                      disabled={isGenerating}
                      className="w-full px-4 py-2.5 bg-muted/50 border border-border rounded-xl focus:ring-2 focus:ring-primary/15 focus:border-primary outline-none transition-all font-medium text-xs placeholder:text-muted-foreground/60 text-foreground resize-y"
                    />
                  </div>
                </div>

                {/* Purpose, Word Length & Evergreen Research Controls */}
                <div className="pt-5 border-t border-border grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                  <div className="lg:col-span-4 space-y-2">
                    <label className="block text-[11px] font-bold text-foreground uppercase tracking-wider ml-1">
                      Post Purpose
                    </label>
                    <select
                      value={generationOptions.purpose}
                      onChange={(e) => {
                        const purpose = e.target.value as ArticleGenerationOptions["purpose"];
                        const preset = POST_PURPOSE_PRESETS.find((p) => p.id === purpose);
                        setGenerationOptions((prev) => ({
                          ...prev,
                          purpose,
                          lengthPreset: preset ? preset.defaultLengthPreset : prev.lengthPreset,
                          targetWordCount: preset ? preset.defaultWords : prev.targetWordCount,
                          evergreenResearch: preset ? preset.recommendEvergreen : prev.evergreenResearch,
                        }));
                      }}
                      disabled={isGenerating}
                      className="w-full px-4 py-3 bg-muted/50 border border-border rounded-xl focus:ring-2 focus:ring-primary/15 focus:border-primary outline-none transition-all font-semibold text-sm text-foreground cursor-pointer"
                    >
                      {POST_PURPOSE_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    <p className="text-xs text-muted-foreground ml-1">
                      {POST_PURPOSE_PRESETS.find((p) => p.id === generationOptions.purpose)?.shortDesc}
                    </p>
                  </div>

                  <div className="lg:col-span-5 space-y-2">
                    <div className="flex items-center justify-between ml-1">
                      <label className="block text-[11px] font-bold text-foreground uppercase tracking-wider">
                        Target Word Length
                      </label>
                      <span className="text-xs font-mono tabular-nums text-muted-foreground">
                        {generationOptions.targetWordCount.toLocaleString()} words · {estimateReadingMinutes(generationOptions.targetWordCount)} min read
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5 p-1 bg-muted/60 border border-border rounded-xl">
                      {WORD_LENGTH_PRESETS.map((len) => {
                        const active = generationOptions.lengthPreset === len.id;
                        return (
                          <button
                            key={len.id}
                            type="button"
                            disabled={isGenerating}
                            onClick={() =>
                              setGenerationOptions((prev) => ({
                                ...prev,
                                lengthPreset: len.id,
                                targetWordCount: len.id === "custom" ? prev.targetWordCount : len.words,
                                evergreenResearch: len.words >= 1500 ? true : prev.evergreenResearch,
                              }))
                            }
                            className={`flex-1 min-w-[78px] px-2.5 py-2 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                              active
                                ? "bg-card text-primary shadow-sm border border-border"
                                : "text-muted-foreground hover:text-foreground"
                            }`}
                            title={len.rangeLabel}
                          >
                            {len.label}
                          </button>
                        );
                      })}
                    </div>
                    {generationOptions.lengthPreset === "custom" ? (
                      <div className="flex items-center gap-3 pt-1">
                        <SlidersHorizontal className="w-4 h-4 text-muted-foreground shrink-0" />
                        <input
                          type="number"
                          min={400}
                          max={4000}
                          step={100}
                          value={generationOptions.targetWordCount}
                          onChange={(e) => {
                            const val = Math.max(400, Math.min(4000, Number(e.target.value) || 1500));
                            setGenerationOptions((prev) => ({ ...prev, targetWordCount: val }));
                          }}
                          disabled={isGenerating}
                          className="w-28 px-3 py-1.5 bg-muted/50 border border-border rounded-lg text-xs font-mono tabular-nums font-semibold text-foreground outline-none focus:border-primary"
                        />
                        <span className="text-xs text-muted-foreground">words (400–4,000 recommended; 1,500+ for pillar SEO)</span>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground ml-1">
                        {generationOptions.targetWordCount >= 1500
                          ? "Long-form depth (1,500+ words) with tables, Key Takeaways & FAQs for SEO/AI ranking."
                          : "Select SEO Deep-Dive or Evergreen Long for detailed 1,500–2,400+ word articles."}
                      </p>
                    )}
                  </div>

                  <div className="lg:col-span-3 space-y-2">
                    <label className="block text-[11px] font-bold text-foreground uppercase tracking-wider ml-1">
                      Evergreen Research Mode
                    </label>
                    <button
                      type="button"
                      disabled={isGenerating}
                      onClick={() =>
                        setGenerationOptions((prev) => ({
                          ...prev,
                          evergreenResearch: !prev.evergreenResearch,
                          ...( !prev.evergreenResearch && prev.targetWordCount < 1500
                            ? { lengthPreset: "detailed", targetWordCount: 1600 }
                            : {} ),
                        }))
                      }
                      className={`w-full flex items-center justify-between px-4 py-3 rounded-xl border text-left transition-all ${
                        generationOptions.evergreenResearch
                          ? "bg-emerald-500/10 border-emerald-500/40 text-foreground"
                          : "bg-muted/40 border-border text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <span className="flex items-center gap-2 text-xs font-bold whitespace-nowrap">
                        <BookOpen className={`w-4 h-4 shrink-0 ${generationOptions.evergreenResearch ? "text-emerald-600 dark:text-emerald-400" : ""}`} />
                        {generationOptions.evergreenResearch ? "Fact-Research On" : "Standard Draft"}
                      </span>
                      <span className={`text-[11px] font-semibold ${generationOptions.evergreenResearch ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}`}>
                        {generationOptions.evergreenResearch ? "Active" : "Off"}
                      </span>
                    </button>
                    <p className="text-xs text-muted-foreground ml-1">
                      Researches facts via web grounding and compiles timeless, citation-ready guides.
                    </p>
                  </div>
                </div>

                {topicCannibalizationMatches.length > 0 && (
                  <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-amber-800 dark:text-amber-200">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
                      Possible Cannibalization on {matchedSiteForVoice?.name || generationOptions.siteName || "Target Site"} ({topicCannibalizationMatches.length})
                    </div>
                    <div className="space-y-1.5">
                      {topicCannibalizationMatches.slice(0, 3).map((m, idx) => (
                        <div key={idx} className="flex flex-wrap items-center justify-between gap-2 text-xs bg-card/80 px-3 py-1.5 rounded-lg border border-amber-500/20">
                          <span className="font-semibold text-foreground truncate max-w-md">
                            {m.title} <span className="text-[10px] text-muted-foreground">({m.source === "catalog" ? "Live WP" : "Draft"} · {m.overlapScore}% overlap)</span>
                          </span>
                          <div className="flex items-center gap-2">
                            {m.url && (
                              <a href={m.url} target="_blank" rel="noreferrer" className="text-[11px] font-bold text-info hover:underline inline-flex items-center gap-1">
                                View Live <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                            {m.source === "draft" && m.id && (
                              <button
                                type="button"
                                onClick={() => {
                                  const found = drafts.find((d) => d.id === m.id);
                                  if (found) onEdit(found);
                                }}
                                className="text-[11px] font-bold text-primary hover:underline"
                              >
                                Open Draft
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row items-center justify-between gap-6 pt-6 border-t border-border">
                  <div className="flex items-center gap-4">
                    <div className="flex -space-x-3">
                      {[1, 2, 3].map(i => (
                        <div key={i} className="w-10 h-10 rounded-full border-2 border-card bg-muted flex items-center justify-center overflow-hidden shadow-md">
                          <img src={`https://picsum.photos/seed/user${i}/40/40`} alt="User" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                        </div>
                      ))}
                    </div>
                    <div>
                      <p className="text-[10px] font-black text-foreground uppercase tracking-widest leading-none mb-1">AI Engine Status</p>
                      {error && (error.toLowerCase().includes("prepayment credits") || error.toLowerCase().includes("402") || error.toLowerCase().includes("resource_exhausted")) ? (
                        <div className="flex items-center gap-1.5">
                          <div className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shadow-[0_0_8px_rgba(245,158,11,0.5)]" />
                          <p className="text-xs font-black text-amber-600 dark:text-amber-400">Credits Depleted (Action Required)</p>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shadow-[0_0_8px_rgba(16,185,129,0.5)]" />
                          <p className="text-xs font-black text-foreground">Operational & Ready</p>
                        </div>
                      )}
                    </div>
                  </div>

                  <button
                    onClick={handleGenerate}
                    disabled={isGenerating || (genMode === "image" && imageFiles.length === 0) || (genMode === "document" && documentFiles.length === 0)}
                    className="w-full sm:w-auto flex flex-col items-center justify-center bg-primary hover:bg-primary-hover text-white px-12 py-4 rounded-2xl font-black uppercase tracking-[0.15em] transition-all disabled:opacity-50 shadow-xl shadow-primary/30 hover:shadow-primary/40 hover:scale-[1.02] active:scale-[0.98] group/btn min-w-[240px]"
                  >
                    {isGenerating ? (
                      <div className="flex items-center gap-3">
                        <RefreshCw className="w-5 h-5 animate-spin" />
                        Synthesizing...
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-3 mb-1">
                          <Zap className="w-5 h-5 text-white/70 group-hover/btn:text-white transition-colors group-hover/btn:animate-pulse" />
                          Initiate Research
                        </div>
                        <span className="text-[10px] opacity-75 font-bold normal-case tracking-normal">
                          {getEstimatedCost() === 0
                            ? "Free Daily Limit ($0.0000)"
                            : `Est. Cost: $${getEstimatedCost().toFixed(4)}`}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </div>
              
              {error && (
                (error.toLowerCase().includes("prepayment credits") || error.toLowerCase().includes("402") || error.toLowerCase().includes("resource_exhausted")) ? (
                  <div className="mt-6 p-5 bg-amber-500/10 border-2 border-amber-500/30 rounded-2xl">
                    <div className="flex items-start gap-4">
                      <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                        <AlertCircle className="w-5 h-5" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <h4 className="text-sm font-black text-amber-900 dark:text-amber-200 uppercase tracking-wider">
                            AI Studio Prepayment Credits Depleted (Error 402)
                          </h4>
                          <button
                            onClick={() => setError("")}
                            className="p-1 text-muted-foreground hover:text-foreground transition-colors"
                            title="Dismiss notice"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                        <p className="text-xs text-muted-foreground font-medium leading-relaxed mb-4">
                          Your Google AI Studio project has depleted its prepaid API credits. Gemini API calls cannot complete until additional credits are added to your project or an active key with available quota is selected.
                        </p>
                        <div className="flex flex-wrap items-center gap-3">
                          <a
                            href="https://ai.studio/projects"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-2 px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold transition-all shadow-sm"
                          >
                            Manage Credits &amp; Billing
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                          <a
                            href="https://ai.google.dev/gemini-api/docs/billing#prepay"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-2 px-3 py-2 bg-card hover:bg-muted text-foreground border border-border rounded-xl text-xs font-bold transition-all"
                          >
                            Prepay Documentation
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>
                        <div className="mt-3 pt-3 border-t border-amber-500/20 text-[11px] text-muted-foreground leading-relaxed">
                          <strong>Quick options:</strong> Add funds to your project at <a href="https://ai.studio/projects" target="_blank" rel="noopener noreferrer" className="text-amber-700 dark:text-amber-300 underline font-semibold">ai.studio/projects</a>, switch to an active key in AI Studio <strong>Settings &gt; Secrets</strong>, or configure an alternate provider (OpenAI, Groq, Anthropic) in EduAuto <strong>Settings &gt; AI Engine</strong>.
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="mt-6 p-4 bg-destructive/10 border border-destructive/20 rounded-2xl flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-2.5 h-2.5 rounded-full bg-destructive animate-pulse shrink-0" />
                      <p className="text-xs text-destructive font-semibold">{error}</p>
                    </div>
                    <button
                      onClick={() => setError("")}
                      className="p-1 text-destructive hover:bg-destructive/10 rounded-lg transition-colors"
                      title="Dismiss error"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )
              )}
              
              {isGenerating && (
                <div className="mt-6 p-6 bg-primary/5 rounded-3xl border border-primary/10 relative overflow-hidden">
                  <div className="absolute top-0 left-0 h-1 bg-primary animate-[shimmer_2s_infinite]" style={{ width: '100%' }} />
                  <div className="flex items-start gap-4">
                    <div className="w-10 h-10 rounded-2xl bg-primary/10 flex items-center justify-center shrink-0">
                      <RefreshCw className="w-5 h-5 text-primary animate-spin" />
                    </div>
                    <div>
                      <p className="text-sm font-black text-primary uppercase tracking-widest mb-1">
                        {generationOptions.evergreenResearch ? "Evergreen Fact Research & Compilation" : "Editorial Synthesis in Progress"}
                      </p>
                      <p className="text-xs text-muted-foreground font-medium leading-relaxed">
                        {generationStatus || (genMode === "topic"
                          ? "Aggregating verified education sources, structuring H2/H3 depth, FAQs, and SEO metadata..."
                          : "Processing source intelligence and optimizing content for search engines and AI answers...")}
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="space-y-12">
            {/* Competitor Intelligence */}
            {competitors && competitors.length > 0 && (
              <section>
                <div className="flex items-center justify-between mb-8">
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 rounded-2xl bg-warning/10 flex items-center justify-center shadow-lg shadow-warning/5 border border-warning/10">
                      <Target className="w-6 h-6 text-warning" />
                    </div>
                    <div>
                      <h3 className="text-2xl font-black text-foreground tracking-tight">Counter-Intelligence</h3>
                      <p className="text-[10px] font-black text-primary uppercase tracking-widest">Competitor Gap Analysis</p>
                    </div>
                  </div>
                  <button 
                    onClick={fetchCompetitorAlerts}
                    disabled={isLoadingAlerts}
                    className="flex items-center gap-2 px-4 py-2 hover:bg-muted rounded-xl transition-all disabled:opacity-50 text-xs font-bold uppercase tracking-widest text-muted-foreground"
                  >
                    <RefreshCw className={`w-4 h-4 ${isLoadingAlerts ? "animate-spin" : ""}`} />
                    Sync
                  </button>
                </div>

                {alertsError && (
                  <div className="mb-6 p-4 bg-destructive/5 border border-destructive/10 rounded-2xl">
                    <p className="text-xs text-destructive font-bold tracking-tight">{alertsError}</p>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {isLoadingAlerts ? (
                    Array(2).fill(0).map((_, i) => (
                      <div key={i} className="bg-card border border-border rounded-3xl p-8 animate-pulse h-64" />
                    ))
                  ) : competitorAlerts.length > 0 ? (
                    competitorAlerts.map((alert, i) => (
                      <div key={i} className="bg-card border border-border rounded-3xl p-8 hover:shadow-2xl hover:shadow-black/5 transition-all group relative overflow-hidden">
                        <div className="absolute top-0 left-0 w-1.5 h-full bg-warning" />
                        <div className="flex items-start justify-between mb-6">
                          <div className="px-3 py-1 bg-warning/10 text-warning rounded-lg text-[10px] font-black uppercase tracking-widest border border-warning/20">
                            Impact {alert.impactScore}/10
                          </div>
                          <div className="text-[10px] font-black text-muted-foreground uppercase tracking-widest flex items-center gap-2 bg-muted/50 px-2 py-1 rounded-md">
                            <Globe className="w-3 h-3 text-primary/50" /> {alert.competitorName}
                          </div>
                        </div>
                        <h4 className="text-xl font-black text-foreground mb-3 group-hover:text-primary transition-colors leading-tight">
                          {alert.topic}
                        </h4>
                        <p className="text-sm text-muted-foreground mb-6 line-clamp-2 italic font-medium opacity-70">
                          "{alert.competitorArticleTitle}"
                        </p>
                        <div className="bg-muted/30 p-5 rounded-2xl mb-6 border border-border/50 group-hover:bg-muted/50 transition-colors">
                          <p className="text-[10px] font-black text-primary uppercase tracking-widest mb-2">Strategic Gap</p>
                          <p className="text-xs text-foreground font-bold leading-relaxed">{alert.gapAnalysis}</p>
                        </div>
                        <button 
                          onClick={() => {
                            setTopic(alert.suggestedTitle);
                            setGenMode("topic");
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                          className="w-full py-4 bg-primary/5 hover:bg-primary text-primary hover:text-white rounded-2xl text-xs font-black uppercase tracking-widest transition-all flex items-center justify-center gap-2 border border-primary/10 hover:border-primary shadow-sm hover:shadow-lg hover:shadow-primary/20"
                        >
                          Execute Counter-Content <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    ))
                  ) : (
                    <div className="col-span-full py-20 bg-muted/20 rounded-3xl border-2 border-dashed border-border flex flex-col items-center justify-center text-center">
                      <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
                        <CheckCircle className="w-8 h-8 text-muted-foreground/30" />
                      </div>
                      <p className="text-sm font-black text-muted-foreground uppercase tracking-widest">Market Dominance Maintained</p>
                      <p className="text-xs text-muted-foreground font-medium mt-2">No critical content gaps detected in competitor landscape.</p>
                    </div>
                  )}
                </div>
              </section>
            )}

            <section>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 rounded-2xl bg-primary/10 flex items-center justify-center shadow-inner">
                    <History className="w-6 h-6 text-primary" />
                  </div>
                  <div>
                    <h3 className="text-2xl font-black text-foreground tracking-tight">Recent Operations</h3>
                    <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest">Live Content Stream</p>
                  </div>
                </div>

                {drafts.filter(d => d.type !== "resource").length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={draftSearch}
                        onChange={(e) => setDraftSearch(e.target.value)}
                        placeholder="Search drafts..."
                        className="pl-8 pr-3 py-2 bg-card border border-border rounded-xl text-xs font-medium text-foreground outline-none focus:ring-2 focus:ring-primary/20 w-44 sm:w-52"
                      />
                    </div>
                    <div className="flex items-center gap-1 bg-muted p-1 rounded-xl border border-border">
                      {(["all", "published", "draft", "scheduled"] as const).map((statusKey) => (
                        <button
                          key={statusKey}
                          type="button"
                          onClick={() => setDraftStatusFilter(statusKey)}
                          className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all ${
                            draftStatusFilter === statusKey
                              ? "bg-card text-foreground shadow-sm"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {statusKey === "all" ? "All" : statusKey === "published" ? "Live" : statusKey === "scheduled" ? "Queued" : "Drafts"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-6">
                {(() => {
                  const articleDrafts = drafts.filter(d => d.type !== "resource");
                  if (articleDrafts.length === 0) {
                    return (
                      <div className="text-center py-24 bg-card rounded-3xl border-2 border-dashed border-border">
                        <div className="w-20 h-20 rounded-full bg-muted flex items-center justify-center mx-auto mb-6">
                          <FileText className="w-10 h-10 text-muted-foreground/30" />
                        </div>
                        <p className="text-lg font-black text-muted-foreground uppercase tracking-widest">Pipeline Empty</p>
                        <p className="text-sm text-muted-foreground font-medium mt-2">Initiate research above to start your content stream.</p>
                      </div>
                    );
                  }
                  const queryText = draftSearch.trim().toLowerCase();
                  const filteredDrafts = [...articleDrafts]
                    .sort((a, b) => b.createdAt - a.createdAt)
                    .filter((draft) => {
                      const activeVersion = (draft.versions || []).find(v => v.id === draft.activeVersionId) || (draft.versions || [])[0];
                      if (!activeVersion) return false;
                      const effStatus = (activeVersion as any)?.status || (draft as any)?.status || "draft";
                      if (draftStatusFilter !== "all" && effStatus !== draftStatusFilter) return false;
                      if (queryText) {
                        const haystack = `${activeVersion.title || ""} ${activeVersion.excerpt || ""} ${activeVersion.siteName || ""}`.toLowerCase();
                        if (!haystack.includes(queryText)) return false;
                      }
                      return true;
                    });
                  if (filteredDrafts.length === 0) {
                    return (
                      <div className="text-center py-16 bg-card rounded-3xl border border-border">
                        <p className="text-sm font-bold text-foreground">No matching articles</p>
                        <button
                          type="button"
                          onClick={() => { setDraftSearch(""); setDraftStatusFilter("all"); }}
                          className="mt-3 px-4 py-1.5 rounded-xl bg-primary/10 text-primary text-xs font-bold hover:bg-primary/20 transition-colors"
                        >
                          Clear Filters
                        </button>
                      </div>
                    );
                  }
                  return filteredDrafts.map((draft) => {
                    const activeVersion = (draft.versions || []).find(v => v.id === draft.activeVersionId) || (draft.versions || [])[0];
                    if (!activeVersion) return null;
                    
                    const publishedSites = (draft.versions || [])
                      .filter(v => v && v.status === "published" && (v.targetSiteId || v.publishedUrl))
                      .map(v => {
                        const site = sites.find(s => s.id === v.targetSiteId);
                        let liveHost = "";
                        let siteHost = "";
                        try {
                          if (v.publishedUrl) liveHost = new URL(v.publishedUrl).hostname.replace(/^www\./i, "");
                        } catch {}
                        try {
                          if (site?.wpUrl) {
                            const normalized = /^https?:\/\//i.test(site.wpUrl) ? site.wpUrl : `https://${site.wpUrl}`;
                            siteHost = new URL(normalized).hostname.replace(/^www\./i, "");
                          }
                        } catch {}
                        if (liveHost && siteHost && liveHost.toLowerCase() !== siteHost.toLowerCase()) {
                          return liveHost;
                        }
                        if (liveHost) {
                          return liveHost;
                        }
                        return site?.name || siteHost || "Unknown Site";
                      });
                    const uniquePublishedSites = Array.from(new Set(publishedSites));

                    return (
                      <div
                        key={draft.id}
                        data-draft-id={draft.id}
                        className={`bg-card rounded-3xl shadow-sm border p-6 sm:p-8 flex flex-col gap-5 hover:shadow-2xl hover:shadow-black/5 hover:border-primary/40 transition-all cursor-pointer group relative overflow-hidden ${
                          lastEditedDraftId === draft.id
                            ? "border-primary ring-2 ring-primary/30"
                            : "border-border"
                        }`}
                        onClick={() => onEdit(draft)}
                      >
                        <div className={`absolute top-0 left-0 w-1.5 h-full bg-primary transition-opacity ${
                          lastEditedDraftId === draft.id ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                        }`} />
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2.5 mb-3">
                            {lastEditedDraftId === draft.id && (
                              <div className="flex items-center gap-1 text-[10px] font-black text-primary bg-primary/10 px-2.5 py-1 rounded-lg uppercase tracking-widest border border-primary/25">
                                Last opened
                              </div>
                            )}
                            {((activeVersion as any)?.status || (draft as any)?.status || "draft") === "published" ? (
                              <div className="flex items-center gap-1.5 text-[10px] font-black text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 px-3 py-1 rounded-lg uppercase tracking-widest border border-emerald-500/30">
                                <CheckCircle className="w-3 h-3" /> Live
                              </div>
                            ) : ((activeVersion as any)?.status || (draft as any)?.status || "draft") === "scheduled" ? (
                              <div className="flex items-center gap-1.5 text-[10px] font-black text-info bg-info/10 px-3 py-1 rounded-lg uppercase tracking-widest border border-info/20">
                                <Clock className="w-3 h-3" /> Queued
                              </div>
                            ) : (
                              <div className="flex items-center gap-1.5 text-[10px] font-black text-warning bg-warning/10 px-3 py-1 rounded-lg uppercase tracking-widest border border-warning/20">
                                <Clock className="w-3 h-3" /> Draft
                              </div>
                            )}
                            
                            {uniquePublishedSites.length > 0 && uniquePublishedSites.map((siteName, idx) => (
                              <div key={idx} className="flex items-center gap-1.5 text-[10px] font-black text-foreground bg-muted px-3 py-1 rounded-lg uppercase tracking-widest border border-border">
                                <Globe className="w-3 h-3 text-primary shrink-0" />
                                <span className="truncate max-w-[160px]">{siteName}</span>
                              </div>
                            ))}

                            <div className="text-[10px] font-black text-muted-foreground uppercase tracking-widest ml-auto">
                              {new Date(activeVersion.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                            </div>
                          </div>
                          
                          <h4 className="text-lg sm:text-xl font-black text-foreground mb-2 group-hover:text-primary transition-colors leading-snug line-clamp-2 break-words">
                            {activeVersion.title}
                          </h4>
                          <p className="text-sm text-muted-foreground font-medium line-clamp-2 leading-relaxed">
                            {activeVersion.excerpt}
                          </p>
                        </div>

                        <div className="pt-4 border-t border-border/60 flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
                            <span>{(draft.versions || []).length} {(draft.versions || []).length === 1 ? "version" : "versions"}</span>
                            <span aria-hidden="true">·</span>
                            <span>{(activeVersion.wordCount || countWordsFromHtml(activeVersion.content)).toLocaleString()} words</span>
                            {activeVersion.postPurpose && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{getPurposeLabel(activeVersion.postPurpose)}</span>
                              </>
                            )}
                            {activeVersion.isEvergreen && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Evergreen</span>
                              </>
                            )}
                          </div>

                          <div className="flex items-center gap-2.5 ml-auto">
                            {((activeVersion as any)?.status || (draft as any)?.status) === "published" && activeVersion.publishedUrl && (
                              <a
                                href={activeVersion.publishedUrl}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="flex items-center gap-1.5 px-3 py-2 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25 rounded-xl text-xs font-bold transition-all border border-emerald-500/30"
                              >
                                <ExternalLink className="w-3.5 h-3.5" /> View
                              </a>
                            )}
                            <div className="h-10 px-3.5 rounded-xl bg-muted group-hover:bg-primary transition-all flex items-center justify-center gap-1.5 text-foreground group-hover:text-white text-xs font-bold shadow-sm border border-border group-hover:border-primary/20">
                              <span>Open</span>
                              <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                            </div>
                            {confirmDeleteId === draft.id ? (
                              <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    const confirmed = await requirePinConfirmation({
                                      actionLabel: `Delete article "${activeVersion.title}"`,
                                      category: "delete",
                                    });
                                    if (!confirmed) {
                                      setConfirmDeleteId(null);
                                      return;
                                    }
                                    try {
                                      const newDrafts = drafts.filter(d => d.id !== draft.id);
                                      setDrafts(newDrafts);
                                      if (auth.currentUser) {
                                        saveDraftsLocally(auth.currentUser.uid, newDrafts);
                                      }
                                      await deleteDoc(doc(db, "drafts", draft.id));
                                    } catch (err) {
                                      console.error("Failed to delete draft", err);
                                    } finally {
                                      setConfirmDeleteId(null);
                                    }
                                  }}
                                  className="px-3 h-10 rounded-xl bg-destructive text-white hover:bg-destructive/90 text-xs font-bold transition-all shadow-sm"
                                >
                                  Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmDeleteId(null);
                                  }}
                                  className="px-3 h-10 rounded-xl bg-muted text-muted-foreground hover:text-foreground text-xs font-bold transition-all border border-border"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteId(draft.id);
                                }}
                                className="w-10 h-10 rounded-xl bg-destructive/10 text-destructive hover:bg-destructive hover:text-white transition-all flex items-center justify-center border border-destructive/20"
                                title="Delete Draft"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            </section>
          </div>
        </div>

        {/* Sidebar - Trending Intelligence */}
        <aside className="w-full lg:w-80 xl:w-96 shrink-0">
          <div className="bg-card rounded-[2.5rem] shadow-2xl shadow-black/5 border border-border overflow-hidden sticky top-8">
            <header className="bg-primary p-8 relative overflow-hidden">
              <div className="absolute top-0 right-0 w-48 h-48 bg-white/10 rounded-full -mr-24 -mt-24 blur-3xl animate-pulse" />
              <div className="absolute bottom-0 left-0 w-32 h-32 bg-indigo-400/20 rounded-full -ml-16 -mb-16 blur-2xl" />
              <div className="flex items-center justify-between relative z-10">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-white/20 flex items-center justify-center backdrop-blur-md border border-white/20 shadow-xl">
                    <TrendingUp className="w-6 h-6 text-white" />
                  </div>
                  <div>
                    <h3 className="text-xl font-black text-white tracking-tight leading-none">Trending</h3>
                    <p className="text-[10px] font-bold text-white/60 uppercase tracking-[0.2em] mt-1.5">Market Intelligence</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button 
                    onClick={() => setShowFilters(!showFilters)}
                    className={`p-2.5 rounded-xl transition-all shadow-lg ${showFilters ? 'bg-white text-primary scale-110' : 'bg-white/10 text-white/70 hover:bg-white/20 hover:text-white'}`}
                  >
                    <Filter className="w-4 h-4" />
                  </button>
                  <button 
                    onClick={fetchTrending}
                    disabled={isLoadingTrending}
                    className="p-2.5 rounded-xl bg-white/10 text-white/70 hover:bg-white/20 hover:text-white transition-all shadow-lg disabled:opacity-50"
                  >
                    <RefreshCw className={`w-4 h-4 ${isLoadingTrending ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>
            </header>

            {showFilters && (
              <div className="p-8 bg-muted/30 border-b border-border space-y-6 animate-in slide-in-from-top duration-300">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-muted-foreground uppercase tracking-widest flex items-center gap-2">
                      <Calendar className="w-3 h-3" /> Window
                    </label>
                    <select 
                      value={trendingFilters.period}
                      onChange={(e) => setTrendingFilters({...trendingFilters, period: e.target.value})}
                      className="w-full bg-card text-foreground border border-border rounded-xl px-3 py-2.5 text-xs font-bold outline-none focus:ring-2 focus:ring-primary/10"
                    >
                      <option value="24h">24 Hours</option>
                      <option value="7d">7 Days</option>
                      <option value="30d">30 Days</option>
                    </select>
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-muted-foreground uppercase tracking-widest flex items-center gap-2">
                      <MapPin className="w-3 h-3" /> Region
                    </label>
                    <input 
                      type="text"
                      placeholder="Kenya"
                      value={trendingFilters.location}
                      onChange={(e) => setTrendingFilters({...trendingFilters, location: e.target.value})}
                      className="w-full bg-card text-foreground border border-border rounded-xl px-3 py-2.5 text-xs font-bold outline-none focus:ring-2 focus:ring-primary/10"
                    />
                  </div>
                </div>
                <button 
                  onClick={() => { fetchTrending(); setShowFilters(false); }}
                  className="w-full bg-primary text-white text-[10px] font-black uppercase tracking-widest py-4 rounded-2xl shadow-lg shadow-primary/20 hover:scale-[1.02] active:scale-[0.98] transition-all"
                >
                  Update Intelligence
                </button>
              </div>
            )}
            
            <div className="p-8 space-y-8 max-h-[600px] overflow-y-auto scrollbar-hide">
              {isLoadingTrending ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="animate-pulse space-y-4">
                    <div className="h-4 bg-muted rounded-full w-3/4" />
                    <div className="h-3 bg-muted/50 rounded-full w-full" />
                    <div className="h-3 bg-muted/50 rounded-full w-5/6" />
                  </div>
                ))
              ) : trending.length === 0 ? (
                <div className="text-center py-12">
                  <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest italic opacity-50">No signals detected</p>
                </div>
              ) : (
                trending.map((item, i) => (
                  <div 
                    key={i} 
                    className="group cursor-pointer relative p-4 -mx-4 rounded-2xl hover:bg-muted/50 transition-all border border-transparent hover:border-border"
                    onClick={() => { setGenMode("topic"); setTopic(item.title); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                  >
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-primary shadow-[0_0_8px_rgba(79,70,229,0.5)]" />
                        <span className="text-[10px] font-black text-primary uppercase tracking-widest">
                          {item.platform}
                        </span>
                      </div>
                      <span className="text-[10px] font-black text-muted-foreground/40 uppercase tracking-widest bg-muted px-2 py-0.5 rounded">
                        {item.relevance}
                      </span>
                    </div>
                    <h4 className="text-base font-black text-foreground group-hover:text-primary transition-colors mb-2 leading-tight">
                      {item.title}
                    </h4>
                    <p className="text-xs text-muted-foreground font-medium line-clamp-2 leading-relaxed opacity-70">
                      {item.description}
                    </p>
                    <div className="mt-4 flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                      <span className="text-[10px] font-black text-primary uppercase tracking-widest">Research Topic</span>
                      <ArrowRight className="w-3 h-3 text-primary" />
                    </div>
                  </div>
                ))
              )}
            </div>
            
            <footer className="p-8 bg-muted/20 border-t border-border">
              <div className="flex items-start gap-3">
                <Zap className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                <p className="text-[10px] font-bold text-muted-foreground leading-relaxed uppercase tracking-tight opacity-60">
                  Real-time signals aggregated from Google Trends, Social Graph, and Regional Education Portals.
                </p>
              </div>
            </footer>
          </div>
        </aside>
      </div>

      <PublisherManagerModal
        isOpen={isPublisherModalOpen}
        onClose={() => setIsPublisherModalOpen(false)}
        publishers={publishers}
        selectedPublisherId={selectedPublisherId}
        onSelectPublisher={(id) => {
          setSelectedPublisherId(id);
          saveSelectedPublisherId(id);
        }}
        onSavePublishers={(updated) => {
          setPublishers(updated);
          if (settings && onSaveSettings) {
            onSaveSettings({ ...settings, publishers: updated });
          }
        }}
        sites={sites}
      />
    </div>
  );
}
