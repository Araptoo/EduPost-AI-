import { useState, useMemo, ChangeEvent, useRef, useEffect } from "react";
import {
  ArrowLeft,
  Send,
  Save,
  ExternalLink,
  Loader2,
  Tag,
  Folder,
  Image as ImageIcon,
  BarChart3,
  Globe,
  RefreshCw,
  Sparkles,
  Eye,
  Edit3,
  History,
  Check,
  Upload,
  X,
  Plus,
  Layout,
  Copy,
  Search,
  AlertTriangle,
  ShieldCheck,
  Zap,
  ArrowUpRight,
  CheckCircle2
} from "lucide-react";
import { ArticleDraft, WPSettings, ArticleVersion, UploadedImageMetadata, PublisherProfile, PublishedCatalogEntry, Persona, SchemaMarkupType, ReverseInterlinkCandidate } from "../types";
import { auth, storage } from "../lib/firebase";
import { ref, uploadBytes, uploadString, getDownloadURL, deleteObject } from "firebase/storage";
import { generateArticleVariation, generateImage, generateContentRepurposing, generateSEOAnalysis, generateInternalLinkSuggestions, tweakSEOTitle, generateAutoImageMetadata, expandAndOptimizeArticle } from "../lib/gemini";
import { analyzeSEO, findCannibalizationMatches, generateFaqSchemaMarkup, resolveEffectiveSchemaType, runQualityGateCheck } from "../lib/seoUtils";
import { countWordsFromHtml, estimateReadingMinutes, getPurposeLabel } from "../lib/articlePresets";
import { mapPurposeToEditorialPostType, markdownToWpHtml, normalizeContentScores } from "../lib/editorialConfig";
import { runLiveContentAudit } from "../lib/plagiarism";
import { DEFAULT_PUBLISHER_ID, loadPublishers, resolvePublisherById, resolvePublisherFooter, resolveWpAuthorId, saveSelectedPublisherId } from "../lib/publishers";
import PublisherManagerModal from "./PublisherManagerModal";
import SEOSuite from "./SEOSuite";
import InternalLinker from "./InternalLinker";
import ImageBranding from "./ImageBranding";
import { optimizeImage, optimizeBase64Image, readFileAsDataURL, slugifySeoFileName } from "../lib/imageUtils";
import { isLivePublishedPermalink, loadPublishedCatalog, mergeCatalogEntryLists, recordPublishedUrlInCatalog, syncWordPressCatalog } from "../lib/publishedCatalog";

export default function ArticleEditor({
  draft,
  allDrafts,
  settings,
  onSaveSettings,
  onSave,
  onClose,
  isSuperAdmin = false,
  allowedSiteIds = [],
  personas = [],
  backLabel,
}: {
  draft: ArticleDraft;
  allDrafts: ArticleDraft[];
  settings: WPSettings;
  onSaveSettings?: (s: WPSettings) => void;
  onSave: (d: ArticleDraft) => void;
  onClose: () => void;
  isSuperAdmin?: boolean;
  allowedSiteIds?: string[];
  personas?: Persona[];
  backLabel?: string;
}) {
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const [localDraft, setLocalDraft] = useState(draft);
  const [activeVersionId, setActiveVersionId] = useState(draft.activeVersionId);

  useEffect(() => {
    setLocalDraft(draft);
    setActiveVersionId(draft.activeVersionId);
  }, [draft]);

  const activeVersion = useMemo(() => {
    if (!localDraft.versions || localDraft.versions.length === 0) {
      return {
        id: activeVersionId,
        draftId: localDraft.id,
        userId: localDraft.userId,
        versionNumber: 1,
        title: "Loading...",
        content: "",
        excerpt: "",
        seoKeywords: [],
        tags: [],
        categories: [],
        scores: { seo: 0, plagiarism: 0, aiSearch: 0 },
        createdAt: Date.now()
      } as ArticleVersion;
    }
    return localDraft.versions.find((v) => v.id === activeVersionId) || localDraft.versions[0];
  }, [localDraft.versions, activeVersionId, localDraft.id, localDraft.userId]);

  const [viewMode, setViewMode] = useState<"edit" | "preview">("edit");
  const [isPublishing, setIsPublishing] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isGeneratingVariation, setIsGeneratingVariation] = useState(false);
  const [isGeneratingSnippets, setIsGeneratingSnippets] = useState(false);
  const [isTweakingTitle, setIsTweakingTitle] = useState(false);
  const [suggestedTitles, setSuggestedTitles] = useState<string[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [generatingImageIndex, setGeneratingImageIndex] = useState<number | null>(
    null,
  );
  const [imageConfig, setImageConfig] = useState<{ width: number; height: number; caption: string; align: "left" | "center" | "right" }>({ width: 600, height: 400, caption: "", align: "center" });
  const [copiedContentType, setCopiedContentType] = useState<"html" | "md" | null>(null);
  const [copiedPromptIndex, setCopiedPromptIndex] = useState<number | null>(null);
  const [copiedSchema, setCopiedSchema] = useState(false);

  const formatDatetimeLocal = (ts?: number | null) => {
    if (!ts) return "";
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const [publishStatus, setPublishStatus] = useState<"publish" | "draft" | "scheduled">(
    activeVersion?.status === "published" ? "publish" : (activeVersion?.status === "scheduled" ? "scheduled" : "draft"),
  );
  const [scheduledAt, setScheduledAt] = useState<string>(
    formatDatetimeLocal(activeVersion?.scheduledAt)
  );
  const [personaId, setPersonaId] = useState<string>(activeVersion?.personaId || "");
  const [publishers, setPublishers] = useState<PublisherProfile[]>(() => loadPublishers(settings.publishers));
  const [publisherId, setPublisherId] = useState<string>(
    activeVersion?.publisherId || settings.defaultPublisherId || DEFAULT_PUBLISHER_ID
  );
  const [isPublisherModalOpen, setIsPublisherModalOpen] = useState(false);
  const [targetSiteId, setTargetSiteId] = useState<string>(activeVersion?.targetSiteId || "");
  const [isExpanding, setIsExpanding] = useState(false);
  const [isApplyingAuditFixes, setIsApplyingAuditFixes] = useState(false);
  const [expandTargetWords, setExpandTargetWords] = useState<number>(1800);
  const [isCheckingAnalysis, setIsCheckingAnalysis] = useState(false);
  const [analysisReport, setAnalysisReport] = useState<string>("");
  const [publishedCatalog, setPublishedCatalog] = useState<PublishedCatalogEntry[]>([]);
  const [isSyncingCatalog, setIsSyncingCatalog] = useState(false);

  const displayScores = useMemo(
    () => normalizeContentScores(activeVersion.scores),
    [activeVersion.scores]
  );
  const [editingImageMetadata, setEditingImageMetadata] = useState<{
    id: string;
    url: string;
    alt: string;
    caption: string;
    description: string;
    tagsText: string;
    seoFileName?: string;
    originalSizeKB?: number;
    optimizedSizeKB?: number;
  } | null>(null);

  useEffect(() => {
    setPublishers(loadPublishers(settings.publishers));
  }, [settings.publishers]);

  useEffect(() => {
    setPublishStatus(activeVersion?.status === "published" ? "publish" : (activeVersion?.status === "scheduled" ? "scheduled" : "draft"));
    setScheduledAt(formatDatetimeLocal(activeVersion?.scheduledAt));
    setPersonaId(activeVersion?.personaId || "");
    setPublisherId(activeVersion?.publisherId || settings.defaultPublisherId || DEFAULT_PUBLISHER_ID);
    setTargetSiteId(activeVersion?.targetSiteId || "");
    setAnalysisReport(activeVersion?.liveAudit?.report || "");
  }, [activeVersion]);

  const [brandingImageIndex, setBrandingImageIndex] = useState<number | null>(null);
  const [brandingCustomImage, setBrandingCustomImage] = useState<any | null>(null);
  const [isMediaGalleryOpen, setIsMediaGalleryOpen] = useState(false);
  const [mediaItems, setMediaItems] = useState<any[]>([]);
  const [isFetchingMedia, setIsFetchingMedia] = useState(false);
  const [isGeneratingImageMetadata, setIsGeneratingImageMetadata] = useState(false);

  const filteredSites = useMemo(() => {
    const allSites = settings.sites || [];
    if (isSuperAdmin) return allSites;
    return allSites.filter(site => allowedSiteIds.includes(site.id));
  }, [settings.sites, isSuperAdmin, allowedSiteIds]);

  const getWpHostname = (raw?: string | null): string => {
    if (!raw) return "";
    try {
      const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      return new URL(normalized).hostname.replace(/^www\./i, "").toLowerCase();
    } catch {
      return "";
    }
  };

  const effectiveTargetSiteId = targetSiteId || activeVersion.targetSiteId || filteredSites[0]?.id || "";
  const effectiveTargetSite = useMemo(
    () => (settings.sites || []).find((s) => s.id === effectiveTargetSiteId),
    [settings.sites, effectiveTargetSiteId]
  );
  const publishedHost = getWpHostname(activeVersion.publishedUrl);
  const targetSiteHost = getWpHostname(effectiveTargetSite?.wpUrl);
  const isCrossSiteTarget = Boolean(
    activeVersion.wpPostId &&
      publishedHost &&
      targetSiteHost &&
      publishedHost !== targetSiteHost
  );

  const [publishError, setPublishError] = useState("");
  const [publishNotice, setPublishNotice] = useState("");
  const [seoAnalysis, setSeoAnalysis] = useState<any>(null);
  const [enforceQualityGate, setEnforceQualityGate] = useState<boolean>(false);
  const [qualityBlockedPendingOverride, setQualityBlockedPendingOverride] = useState(false);
  const [isRewritingCrossSite, setIsRewritingCrossSite] = useState(false);
  const [reverseCandidates, setReverseCandidates] = useState<ReverseInterlinkCandidate[]>([]);
  const [selectedReverseIds, setSelectedReverseIds] = useState<Record<string, boolean>>({});
  const [isScanningReverse, setIsScanningReverse] = useState(false);
  const [isApplyingReverse, setIsApplyingReverse] = useState(false);
  const [reverseStatusMsg, setReverseStatusMsg] = useState("");

  useEffect(() => {
    setEnforceQualityGate(Boolean(effectiveTargetSite?.defaultQualityGate));
    setQualityBlockedPendingOverride(false);
  }, [effectiveTargetSite?.id, effectiveTargetSite?.defaultQualityGate]);

  const customGeminiApiKey = useMemo(
    () =>
      settings.apiOptimizationSettings?.aiProviders?.find(
        (p) => p.isEnabled && p.type === "gemini" && p.apiKey?.trim()
      )?.apiKey?.trim() || undefined,
    [settings.apiOptimizationSettings]
  );

  useEffect(() => {
    const uid = localDraft.userId || auth.currentUser?.uid;
    if (!uid) return;
    let cancelled = false;
    loadPublishedCatalog({
      userId: uid,
      isSuperAdmin,
      drafts: allDrafts,
      sites: settings.sites,
    })
      .then((entries) => {
        if (!cancelled) setPublishedCatalog(entries);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [localDraft.userId, isSuperAdmin, allDrafts, settings.sites]);

  const handleSyncCatalog = async () => {
    const uid = localDraft.userId || auth.currentUser?.uid;
    if (!uid || !effectiveTargetSite) return;
    setIsSyncingCatalog(true);
    try {
      const { entries } = await syncWordPressCatalog({
        userId: uid,
        wpSite: effectiveTargetSite,
        existingCatalog: publishedCatalog,
      });
      setPublishedCatalog((prev) => mergeCatalogEntryLists(entries, prev));
    } catch (err: any) {
      setPublishError(err?.message || "Failed to sync WordPress links into catalog.");
    } finally {
      setIsSyncingCatalog(false);
    }
  };

  const liveWordCount = useMemo(() => countWordsFromHtml(activeVersion.content), [activeVersion.content]);
  const liveReadingMinutes = useMemo(() => estimateReadingMinutes(liveWordCount), [liveWordCount]);

  const cannibalizationMatches = useMemo(
    () =>
      findCannibalizationMatches({
        title: activeVersion.title,
        slug: activeVersion.urlSlug,
        focusKeyword: activeVersion.focusKeyword || activeVersion.seoKeywords?.[0],
        targetSiteId: effectiveTargetSiteId,
        targetSiteUrl: effectiveTargetSite?.wpUrl,
        excludeDraftId: localDraft.id,
        catalog: publishedCatalog,
        drafts: allDrafts,
      }),
    [
      activeVersion.title,
      activeVersion.urlSlug,
      activeVersion.focusKeyword,
      activeVersion.seoKeywords,
      effectiveTargetSiteId,
      effectiveTargetSite?.wpUrl,
      localDraft.id,
      publishedCatalog,
      allDrafts,
    ]
  );

  const onSaveRef = useRef(onSave);
  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  useEffect(() => {
    const analysis = analyzeSEO(activeVersion.title, activeVersion.content, activeVersion.seoKeywords || [], activeVersion.targetWordCount);
    setSeoAnalysis(analysis);
  }, [activeVersion.title, activeVersion.content, activeVersion.seoKeywords, activeVersion.targetWordCount]);

  const handleSave = () => {
    const finalStatus = (publishStatus === "publish" ? "published" : (publishStatus === "scheduled" ? "scheduled" : "draft")) as "draft" | "published" | "scheduled";
    const resolvedPub = resolvePublisherById(publisherId, publishers);
    const updatedVersions = localDraft.versions.map((v) => {
      if (v.id === activeVersionId) {
        return {
          ...v,
          status: finalStatus,
          scheduledAt: scheduledAt ? new Date(scheduledAt).getTime() : null,
          personaId: personaId || null,
          publisherId: resolvedPub.id,
          publisherName: resolvedPub.display_name,
          targetSiteId: effectiveTargetSiteId || null,
          wordCount: countWordsFromHtml(v.content),
        };
      }
      return v;
    });
    onSaveRef.current({ 
      ...localDraft, 
      status: finalStatus,
      targetSiteId: effectiveTargetSiteId || null,
      versions: updatedVersions 
    });
  };

  // Aggressive Auto-Save Debouncing (30 seconds)
  const lastSavedSignatureRef = useRef<string>("");
  useEffect(() => {
    lastSavedSignatureRef.current = JSON.stringify({
      versions: draft.versions,
      uploadedImages: draft.uploadedImages,
      imageSuggestions: draft.imageSuggestions,
      activeVersionId: draft.activeVersionId,
      targetSiteId: draft.targetSiteId,
    });
  }, [draft]);

  useEffect(() => {
    const currentSignature = JSON.stringify({
      versions: localDraft.versions,
      uploadedImages: localDraft.uploadedImages,
      imageSuggestions: localDraft.imageSuggestions,
      activeVersionId,
      targetSiteId: effectiveTargetSiteId,
    });
    if (currentSignature === lastSavedSignatureRef.current) return;

    const timeoutId = setTimeout(() => {
      lastSavedSignatureRef.current = currentSignature;
      handleSave();
    }, 30000); // 30 seconds

    return () => clearTimeout(timeoutId);
  }, [localDraft, activeVersionId, publishStatus, scheduledAt, personaId, publisherId, effectiveTargetSiteId]);

  const updateActiveVersion = (updates: Partial<ArticleVersion>) => {
    setLocalDraft((prev) => {
      const newVersions = (prev.versions || []).map((v) => {
        if (v.id !== activeVersionId) return v;
        const merged = { ...v, ...updates };
        if (typeof updates.content === "string") {
          merged.wordCount = countWordsFromHtml(updates.content);
        }
        return merged;
      });
      return { ...prev, versions: newVersions };
    });
  };

  const handleImageUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length === 0) return;

    const siteIdToUse = effectiveTargetSiteId || settings.sites?.[0]?.id;
    const targetSite = settings.sites?.find(s => s.id === siteIdToUse);
    if (!targetSite) {
      setPublishError("Please add and select a WordPress site in Settings to upload images directly to it.");
      e.target.value = "";
      return;
    }

    // Immediately read all selected files into memory before any async gaps or input reset,
    // preventing Android Chrome content:// URI permission expiration (NotReadableError).
    const preloadedFiles = await Promise.all(
      files.map(async (file) => {
        if (file.size > 10 * 1024 * 1024) {
          return { file, error: `File "${file.name}" exceeds the 10MB limit and was skipped.` };
        }
        try {
          const dataUrl = await readFileAsDataURL(file);
          return { file, dataUrl };
        } catch (err: any) {
          return {
            file,
            error: err?.message || `Could not read "${file.name}". Please re-select the image.`
          };
        }
      })
    );

    e.target.value = "";
    setIsUploading(true);
    setPublishError(""); // Clear previous errors
    const existingUploads = localDraft.uploadedImages || [];
    const newUploadedImages: UploadedImageMetadata[] = [...existingUploads];
    const newlyUploaded: UploadedImageMetadata[] = [];
    const uploadErrors: string[] = [];

    for (let i = 0; i < preloadedFiles.length; i++) {
      setUploadProgress(Math.round(((i + 1) / preloadedFiles.length) * 100));
      const item = preloadedFiles[i];
      const file = item.file;

      if (item.error || !item.dataUrl) {
        uploadErrors.push(item.error || `Failed to read "${file.name}".`);
        continue;
      }

      try {
        const imageId = typeof crypto.randomUUID === 'function' 
          ? crypto.randomUUID() 
          : Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
          
        // Always auto-optimize every uploaded image
        const opt = await optimizeImage(file, settings.imageOptimization, item.dataUrl);

        // Auto-generate SEO alt text, caption, description, tags, and filename
        const imgMeta = await generateAutoImageMetadata(
          {
            base64: opt.base64,
            mimeType: opt.mimeType,
            fileName: file.name,
            articleTitle: activeVersion.title,
            seoKeywords: activeVersion.seoKeywords,
          },
          settings.apiOptimizationSettings
        );

        const ext = opt.mimeType.split("/")[1]?.replace("jpeg", "jpg") || "webp";
        const seoFileName = slugifySeoFileName(imgMeta.seoFileName || activeVersion.title || file.name, ext);

        let res;
        try {
          res = await fetch("/api/wp-upload", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              wpUrl: targetSite.wpUrl,
              username: targetSite.username,
              password: targetSite.appPassword,
              fileData: opt.base64,
              fileName: seoFileName,
              mimeType: opt.mimeType,
              title: imgMeta.caption || imgMeta.alt,
              alt_text: imgMeta.alt,
              caption: imgMeta.caption,
              description: imgMeta.description,
              tags: imgMeta.tags,
            })
          });
        } catch (fetchErr: any) {
          console.warn("WP upload fetch error:", fetchErr);
          throw new Error("Network error while uploading. The image might be too large.");
        }
        
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to upload to WordPress");
        
        const uploadedEntry: UploadedImageMetadata = {
          id: imageId,
          url: data.url,
          name: seoFileName,
          alt: imgMeta.alt,
          caption: imgMeta.caption,
          description: imgMeta.description,
          tags: imgMeta.tags,
          seoFileName,
          optimized: opt.wasOptimized,
          originalSizeKB: opt.originalSizeKB,
          optimizedSizeKB: opt.optimizedSizeKB,
          mimeType: opt.mimeType,
        };
        newUploadedImages.push(uploadedEntry);
        newlyUploaded.push(uploadedEntry);
      } catch (error: any) {
        console.warn("Image upload failed:", error);
        const errorMessage = error instanceof Error ? error.message : (typeof error === 'string' ? error : "Unknown error");
        uploadErrors.push(`Failed to upload "${file.name}": ${errorMessage}`);
      }
    }

    if (uploadErrors.length > 0) {
      setPublishError(uploadErrors.join(" | "));
    }

    const firstNewUrl = newlyUploaded[0]?.url;
    const updatedVersions = (localDraft.versions || []).map((v) => {
      if (v.id === activeVersionId && firstNewUrl && !v.featuredImageUrl) {
        return { ...v, featuredImageUrl: firstNewUrl };
      }
      return v;
    });

    const updatedDraft = {
      ...localDraft,
      versions: updatedVersions,
      uploadedImages: newUploadedImages,
    };
    setLocalDraft(updatedDraft);
    setIsUploading(false);
    
    // Auto-save the draft with the new images (and auto-selected featured image)
    if (newlyUploaded.length > 0) {
      onSave(updatedDraft);
    }
  };

  const removeUploadedImage = async (id: string) => {
    const imageToRemove = localDraft.uploadedImages?.find(img => img.id === id);
    if (imageToRemove && imageToRemove.url.includes('firebasestorage.googleapis.com')) {
      try {
        const storageRef = ref(storage, imageToRemove.url);
        await deleteObject(storageRef);
      } catch (error) {
        console.error("Error deleting image from storage:", error);
      }
    }
    // Note: We don't delete from WP Media Library automatically to avoid accidental deletions of shared media

    const remainingImages = (localDraft.uploadedImages || []).filter(img => img.id !== id);
    const updatedVersions = (localDraft.versions || []).map((v) => {
      if (v.id === activeVersionId && imageToRemove && v.featuredImageUrl === imageToRemove.url) {
        return { ...v, featuredImageUrl: remainingImages[0]?.url || null };
      }
      return v;
    });
    const updatedDraft = {
      ...localDraft,
      versions: updatedVersions,
      uploadedImages: remainingImages,
    };
    setLocalDraft(updatedDraft);
    onSave(updatedDraft);
  };

  const handleGenerateVariation = async () => {
    setIsGeneratingVariation(true);
    try {
      const persona = personas.find(p => p.id === activeVersion.personaId);
      const personaInstructions = persona?.instructions;

      const variation = await generateArticleVariation({
        title: activeVersion.title,
        content: activeVersion.content,
      }, personaInstructions || settings.brandVoice, settings.apiOptimizationSettings);
      
      const resolvedPub = resolvePublisherById(publisherId || activeVersion.publisherId, publishers);
      const newVersion: ArticleVersion = {
        id: crypto.randomUUID(),
        draftId: localDraft.id,
        userId: auth.currentUser?.uid || "",
        versionNumber: (localDraft.versions || []).length + 1,
        ...variation,
        createdAt: Date.now(),
        status: "draft",
        personaId: activeVersion.personaId,
        publisherId: resolvedPub.id,
        publisherName: resolvedPub.display_name,
        siteName: activeVersion.siteName,
        targetSiteId: activeVersion.targetSiteId,
      };

      const updatedVersions = [...(localDraft.versions || []), newVersion];
      // Cap version history to last 5 versions
      if (updatedVersions.length > 5) {
        updatedVersions.splice(0, updatedVersions.length - 5);
      }

      const updatedDraft = {
        ...localDraft,
        versions: updatedVersions,
        activeVersionId: newVersion.id,
      };
      
      setLocalDraft(updatedDraft);
      setActiveVersionId(newVersion.id);
    } catch (err: any) {
      setPublishError("Failed to generate variation: " + err.message);
    } finally {
      setIsGeneratingVariation(false);
    }
  };

  const handleCrossSiteRewrite = async () => {
    setIsRewritingCrossSite(true);
    setPublishError("");
    setPublishNotice("");
    try {
      const targetName = effectiveTargetSite?.name || targetSiteHost || "Secondary Site";
      const res = await fetch("/api/seo/cross-site-rewrite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: activeVersion.title,
          content: activeVersion.content,
          excerpt: activeVersion.excerpt,
          seoKeywords: activeVersion.seoKeywords || [],
          targetSiteName: targetName,
          customGeminiApiKey,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Rewrite failed (HTTP ${res.status})`);
      }

      const resolvedPub = resolvePublisherById(publisherId || activeVersion.publisherId, publishers);
      const newVersion: ArticleVersion = {
        id: crypto.randomUUID(),
        draftId: localDraft.id,
        userId: auth.currentUser?.uid || "",
        versionNumber: (localDraft.versions || []).length + 1,
        title: data.title || activeVersion.title,
        seoTitle: data.seoTitle || activeVersion.seoTitle || null,
        urlSlug: data.urlSlug || activeVersion.urlSlug || null,
        content: data.content || activeVersion.content,
        excerpt: data.excerpt || activeVersion.excerpt,
        focusKeyword: activeVersion.focusKeyword || activeVersion.seoKeywords?.[0] || null,
        schemaType: activeVersion.schemaType || resolveEffectiveSchemaType(activeVersion),
        seoKeywords: activeVersion.seoKeywords || [],
        tags: activeVersion.tags || [],
        categories: activeVersion.categories || [],
        faqs: Array.isArray(data.faqs) && data.faqs.length > 0 ? data.faqs : activeVersion.faqs,
        scores: activeVersion.scores || { seo: 90, plagiarism: 98, aiSearch: 92 },
        createdAt: Date.now(),
        status: "draft",
        wpPostId: null,
        publishedUrl: null,
        personaId: activeVersion.personaId,
        publisherId: resolvedPub.id,
        publisherName: resolvedPub.display_name,
        siteName: effectiveTargetSite?.name || activeVersion.siteName,
        targetSiteId: effectiveTargetSiteId || activeVersion.targetSiteId,
        wordCount: countWordsFromHtml(data.content || activeVersion.content),
      };

      const updatedVersions = [...(localDraft.versions || []), newVersion];
      if (updatedVersions.length > 5) {
        updatedVersions.splice(0, updatedVersions.length - 5);
      }

      const updatedDraft = {
        ...localDraft,
        versions: updatedVersions,
        activeVersionId: newVersion.id,
      };
      setLocalDraft(updatedDraft);
      setActiveVersionId(newVersion.id);
      onSave(updatedDraft);
      setPublishNotice(`Created a fresh cross-site angle draft (v${newVersion.versionNumber}) for ${targetName}.`);
    } catch (err: any) {
      setPublishError("Cross-site rewrite failed: " + (err?.message || "Unknown error"));
    } finally {
      setIsRewritingCrossSite(false);
    }
  };

  const handleScanReverseLinks = async () => {
    if (!effectiveTargetSite || !activeVersion.publishedUrl || !isLivePublishedPermalink(activeVersion.publishedUrl)) {
      setReverseStatusMsg("Publish this post live first so older posts have a live permalink to link to.");
      return;
    }
    setIsScanningReverse(true);
    setReverseStatusMsg("");
    try {
      const res = await fetch("/api/seo/reverse-interlink-scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          wpSite: effectiveTargetSite,
          targetUrl: activeVersion.publishedUrl,
          targetTitle: activeVersion.title,
          keywords: [
            activeVersion.focusKeyword,
            ...(activeVersion.seoKeywords || []),
            ...(activeVersion.tags || []),
          ].filter(Boolean),
          maxResults: 15,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `Scan failed (HTTP ${res.status})`);
      const cands: ReverseInterlinkCandidate[] = Array.isArray(data.candidates) ? data.candidates : [];
      setReverseCandidates(cands);
      const initialSel: Record<string, boolean> = {};
      cands.slice(0, 5).forEach((c) => {
        initialSel[`${c.restBase}:${c.wpPostId}`] = true;
      });
      setSelectedReverseIds(initialSel);
      setReverseStatusMsg(
        cands.length > 0
          ? `Found ${cands.length} live posts on ${effectiveTargetSite.name} that don't yet link here.`
          : "No matching unlinked live posts found on this site."
      );
    } catch (err: any) {
      setReverseStatusMsg(err?.message || "Failed to scan WordPress for reverse link candidates.");
    } finally {
      setIsScanningReverse(false);
    }
  };

  const handleApplyReverseLinks = async () => {
    if (!effectiveTargetSite || !activeVersion.publishedUrl) return;
    const chosen = reverseCandidates.filter((c) => selectedReverseIds[`${c.restBase}:${c.wpPostId}`]);
    if (chosen.length === 0) return;

    setIsApplyingReverse(true);
    setReverseStatusMsg("");
    try {
      const res = await fetch("/api/seo/reverse-interlink-apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          wpSite: effectiveTargetSite,
          targetUrl: activeVersion.publishedUrl,
          targetTitle: activeVersion.title,
          items: chosen.map((c) => ({ wpPostId: c.wpPostId, restBase: c.restBase })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `Apply failed (HTTP ${res.status})`);
      const updatedCount = Number(data.updated || 0);
      setReverseCandidates((prev) =>
        prev.filter((c) => !selectedReverseIds[`${c.restBase}:${c.wpPostId}`])
      );
      setSelectedReverseIds({});
      setReverseStatusMsg(
        `Injected reverse backlink into ${updatedCount} live WordPress post${updatedCount === 1 ? "" : "s"}.`
      );
    } catch (err: any) {
      setReverseStatusMsg(err?.message || "Failed to push reverse links.");
    } finally {
      setIsApplyingReverse(false);
    }
  };

  const handleRepurpose = async (platform: string) => {
    setIsGeneratingSnippets(true);
    try {
      const repurposed = await generateContentRepurposing({
        title: activeVersion.title,
        content: activeVersion.content,
      }, platform, settings.apiOptimizationSettings);
      setLocalDraft({ ...localDraft, versions: localDraft.versions.map(v => v.id === activeVersionId ? { ...v, repurposedContent: { ...(v.repurposedContent || {}), [platform]: repurposed } } : v) });
    } catch (err: any) {
      console.error("Repurpose error:", err);
      const errorMessage = err instanceof Error ? err.message : (typeof err === 'string' ? err : JSON.stringify(err));
      setPublishError("Failed to repurpose content: " + errorMessage);
    } finally {
      setIsGeneratingSnippets(false);
    }
  };

  const handleExpandAndOptimize = async (opts?: { reAuditAfter?: boolean }) => {
    const isAuditFixFlow = Boolean(opts?.reAuditAfter);
    if (isAuditFixFlow) {
      setIsApplyingAuditFixes(true);
    } else {
      setIsExpanding(true);
    }
    setPublishError("");
    try {
      const persona = personas.find((p) => p.id === activeVersion.personaId);
      const resolvedPub = resolvePublisherById(publisherId || activeVersion.publisherId, publishers);
      const expanded = await expandAndOptimizeArticle(
        {
          title: activeVersion.title,
          content: activeVersion.content,
          seoKeywords: activeVersion.seoKeywords,
          siteName: activeVersion.siteName,
          liveAudit: activeVersion.liveAudit,
        },
        {
          purpose: "evergreen_pillar",
          lengthPreset: expandTargetWords >= 2200 ? "pillar" : "detailed",
          targetWordCount: expandTargetWords,
          evergreenResearch: true,
          siteName: activeVersion.siteName || "Teacher.co.ke",
          publisherId: resolvedPub.id,
          liveAudit: activeVersion.liveAudit,
        },
        persona?.instructions || settings.brandVoice,
        settings.apiOptimizationSettings
      );

      let finalScores = expanded.scores;
      let nextLiveAudit = undefined;
      let nextReport = "";

      if (isAuditFixFlow) {
        try {
          const auditRes = await runLiveContentAudit({
            title: expanded.title,
            content: expanded.content,
            seoKeywords: expanded.seoKeywords || [],
            targetWordCount: expandTargetWords,
            currentDraftId: localDraft.id,
            allDrafts,
            optimization: settings.apiOptimizationSettings,
          });
          finalScores = {
            seo: auditRes.seoScore || expanded.scores?.seo || 92,
            plagiarism: auditRes.uniquenessScore,
            aiSearch: auditRes.aiSearchScore || expanded.scores?.aiSearch || 94,
          };
          nextLiveAudit = auditRes.liveAudit;
          nextReport = auditRes.report || "";
        } catch (auditErr) {
          console.warn("Post-fix re-audit skipped:", auditErr);
        }
      }

      const newVersion: ArticleVersion = {
        id: crypto.randomUUID(),
        draftId: localDraft.id,
        userId: auth.currentUser?.uid || "",
        versionNumber: (localDraft.versions || []).length + 1,
        ...expanded,
        scores: finalScores,
        ...(nextLiveAudit ? { liveAudit: nextLiveAudit } : {}),
        createdAt: Date.now(),
        status: "draft",
        personaId: activeVersion.personaId,
        publisherId: expanded.publisherId || resolvedPub.id,
        publisherName: expanded.publisherName || resolvedPub.display_name,
        targetSiteId: activeVersion.targetSiteId,
        postPurpose: "evergreen_pillar",
        lengthPreset: expandTargetWords >= 2200 ? "pillar" : "detailed",
        targetWordCount: expandTargetWords,
        wordCount: countWordsFromHtml(expanded.content),
        isEvergreen: true,
      };

      const updatedVersions = [...(localDraft.versions || []), newVersion];
      if (updatedVersions.length > 5) {
        updatedVersions.splice(0, updatedVersions.length - 5);
      }

      const updatedDraft = {
        ...localDraft,
        versions: updatedVersions,
        activeVersionId: newVersion.id,
      };
      setLocalDraft(updatedDraft);
      setActiveVersionId(newVersion.id);
      if (nextReport) setAnalysisReport(nextReport);
      onSave(updatedDraft);
    } catch (err: any) {
      setPublishError("Failed to expand & optimize article: " + (err?.message || "Unknown error"));
    } finally {
      setIsExpanding(false);
      setIsApplyingAuditFixes(false);
    }
  };

  const handleGenerateImage = async (index: number) => {
    const suggestion = (localDraft.imageSuggestions || [])[index];
    if (!suggestion || !suggestion.prompt) return;

    const siteIdToUse = effectiveTargetSiteId || settings.sites?.[0]?.id;
    const targetSite = settings.sites?.find(s => s.id === siteIdToUse);

    setGeneratingImageIndex(index);
    try {
      const base64Url = await generateImage(suggestion.prompt, settings.apiOptimizationSettings);
      const imageId = crypto.randomUUID();
      const opt = await optimizeBase64Image(base64Url, settings.imageOptimization, true);
      const imgMeta = await generateAutoImageMetadata(
        {
          mimeType: opt.mimeType,
          fileName: suggestion.description || `ai_${imageId}`,
          articleTitle: activeVersion.title,
          articleTopic: suggestion.description,
          seoKeywords: activeVersion.seoKeywords,
        },
        settings.apiOptimizationSettings
      );
      const ext = opt.mimeType.split("/")[1]?.replace("jpeg", "jpg") || "webp";
      const seoFileName = slugifySeoFileName(imgMeta.seoFileName || suggestion.description || activeVersion.title, ext);
      
      let finalUrl = "";

      if (targetSite) {
        let res;
        try {
          res = await fetch("/api/wp-upload", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              wpUrl: targetSite.wpUrl,
              username: targetSite.username,
              password: targetSite.appPassword,
              fileData: opt.base64,
              fileName: seoFileName,
              mimeType: opt.mimeType,
              title: imgMeta.caption || imgMeta.alt,
              alt_text: imgMeta.alt,
              caption: imgMeta.caption,
              description: imgMeta.description,
              tags: imgMeta.tags,
            })
          });
        } catch (fetchErr: any) {
          console.error("Fetch error:", fetchErr);
          throw new Error("Network error while uploading. The image might be too large.");
        }
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to upload to WordPress");
        finalUrl = data.url;
      } else {
        // Fallback to Firebase Storage
        const storageRef = ref(storage, `images/${auth.currentUser?.uid || 'anonymous'}/${localDraft.id}/${seoFileName}`);
        const uploadPromise = uploadString(storageRef, opt.base64, 'data_url');
        let timeoutId: NodeJS.Timeout;
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error("Upload timed out. Please check your connection or Firebase Storage quota.")), 120000);
        });
        await Promise.race([uploadPromise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
        finalUrl = await getDownloadURL(storageRef);
      }

      setLocalDraft((prev) => {
        const newSuggestions = [...(prev.imageSuggestions || [])];
        newSuggestions[index] = { ...suggestion, url: finalUrl };
        const updatedVersions = (prev.versions || []).map((v) =>
          v.id === activeVersionId && !v.featuredImageUrl && v.featuredImageUrl !== ""
            ? { ...v, featuredImageUrl: finalUrl }
            : v
        );
        return { ...prev, imageSuggestions: newSuggestions, versions: updatedVersions };
      });
    } catch (err: any) {
      setPublishError("Failed to generate image: " + err.message);
    } finally {
      setGeneratingImageIndex(null);
    }
  };

  const getFirstImageUrl = (content: string) => {
    // Look for src in img tags, handle both single and double quotes
    const imgMatch = content.match(/<img[^>]+src=["']([^"']+)["']/i);
    return imgMatch ? imgMatch[1] : null;
  };

  const getDefaultUploadedImageUrl = (
    uploads: UploadedImageMetadata[] = localDraft.uploadedImages || []
  ): string | null => {
    if (!uploads || uploads.length === 0) return null;
    return uploads[uploads.length - 1]?.url || uploads[0]?.url || null;
  };

  const getSuggestedImageUrl = (
    suggestions = localDraft.imageSuggestions || []
  ): string | null => {
    const withUrl = suggestions.find((s) => Boolean(s?.url));
    return withUrl?.url || null;
  };

  const effectiveFeaturedImage = useMemo(() => {
    if (activeVersion.featuredImageUrl === "") {
      return { url: null as string | null, source: "cleared" as const };
    }
    if (activeVersion.featuredImageUrl) {
      return { url: activeVersion.featuredImageUrl, source: "selected" as const };
    }
    const contentImg = getFirstImageUrl(activeVersion.content || "");
    if (contentImg) {
      return { url: contentImg, source: "content" as const };
    }
    const uploadedImg = getDefaultUploadedImageUrl(localDraft.uploadedImages);
    if (uploadedImg) {
      return { url: uploadedImg, source: "upload" as const };
    }
    const suggestionImg = getSuggestedImageUrl(localDraft.imageSuggestions);
    if (suggestionImg) {
      return { url: suggestionImg, source: "suggestion" as const };
    }
    return { url: null as string | null, source: "none" as const };
  }, [activeVersion.featuredImageUrl, activeVersion.content, localDraft.uploadedImages, localDraft.imageSuggestions]);

  const qualityGate = useMemo(
    () =>
      runQualityGateCheck({
        title: activeVersion.title,
        content: activeVersion.content,
        slug: activeVersion.urlSlug,
        excerpt: activeVersion.excerpt,
        featuredImageUrl: effectiveFeaturedImage.url,
        focusKeyword: activeVersion.focusKeyword,
        seoKeywords: activeVersion.seoKeywords,
      }),
    [
      activeVersion.title,
      activeVersion.content,
      activeVersion.urlSlug,
      activeVersion.excerpt,
      effectiveFeaturedImage.url,
      activeVersion.focusKeyword,
      activeVersion.seoKeywords,
    ]
  );

  const handleTweakTitle = async () => {
    setIsTweakingTitle(true);
    setSuggestedTitles([]);
    try {
      const titles = await tweakSEOTitle(activeVersion.title, activeVersion.content, settings.apiOptimizationSettings);
      setSuggestedTitles(titles);
    } catch (err: any) {
      setPublishError("Failed to tweak title: " + err.message);
    } finally {
      setIsTweakingTitle(false);
    }
  };

  const [shareToSocial, setShareToSocial] = useState(true);

  const handlePublish = async (eOrForce?: any) => {
    const forceOverride = eOrForce === true;
    const siteIdToUse = effectiveTargetSiteId;
    const targetSite = (settings.sites || []).find((s) => s.id === siteIdToUse);
    if (!targetSite) {
      setPublishError("Please select a target WordPress site.");
      return;
    }

    if (publishStatus !== "draft" && enforceQualityGate && !forceOverride && !qualityGate.passed) {
      setQualityBlockedPendingOverride(true);
      setPublishError(
        `Pre-Publish Quality Gate blocked live publish (Score ${qualityGate.score}/100): ${qualityGate.issues
          .filter((i) => i.severity === "blocker")
          .map((i) => i.label)
          .join(" ")}`
      );
      return;
    }

    setQualityBlockedPendingOverride(false);
    setIsPublishing(true);
    setPublishError("");
    setPublishNotice("");

    const featuredImageUrl = effectiveFeaturedImage.url;
    const selectedPublisher = resolvePublisherById(
      publisherId || activeVersion.publisherId || settings.defaultPublisherId,
      publishers
    );
    const wpAuthorId = resolveWpAuthorId(selectedPublisher, targetSite, activeVersion.siteName);
    const effectiveSchemaType = resolveEffectiveSchemaType(activeVersion);
    const effectiveFocusKeyword = (activeVersion.focusKeyword || activeVersion.seoKeywords?.[0] || "").trim();
    console.log("Publishing with Featured Image URL:", featuredImageUrl ? featuredImageUrl.substring(0, 50) + "..." : "None", "| Author ID:", wpAuthorId ?? "default");

    try {
      let res;
      try {
        res = await fetch("/api/publish", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            wpUrl: targetSite.wpUrl,
            username: targetSite.username,
            password: targetSite.appPassword,
            title: activeVersion.title,
            seoTitle: activeVersion.seoTitle || undefined,
            slug: activeVersion.urlSlug || undefined,
            content: activeVersion.content,
            excerpt: activeVersion.excerpt,
            faqs: activeVersion.faqs || undefined,
            focusKeyword: effectiveFocusKeyword || undefined,
            seoKeywords: activeVersion.seoKeywords || undefined,
            schemaType: effectiveSchemaType,
            indexNowKey: targetSite.indexNowKey || undefined,
            autoIndexNow: targetSite.autoIndexNow ?? Boolean(targetSite.indexNowKey),
            sitemapUrl: targetSite.sitemapUrl || undefined,
            status: publishStatus === "draft" ? "draft" : "publish",
            tags: activeVersion.tags,
            categories: activeVersion.categories,
            wpPostId: isCrossSiteTarget ? undefined : activeVersion.wpPostId,
            featuredImageUrl,
            authorId: wpAuthorId,
            scheduledAt: publishStatus === "scheduled" ? (scheduledAt ? new Date(scheduledAt).getTime() : null) : null,
            socialMedia: shareToSocial ? settings.socialMedia : undefined,
            socialMediaSnippets: activeVersion.socialMediaSnippets,
            destination: localDraft.notesDestination || undefined,
            hierarchy: localDraft.notesHierarchy || undefined,
            menuOrder: typeof localDraft.notesMenuOrder === "number" ? localDraft.notesMenuOrder : undefined,
            userId: localDraft.userId || auth.currentUser?.uid || undefined,
            siteId: siteIdToUse,
            siteName: targetSite.name,
            catalogSource:
              localDraft.type === "resource"
                ? "resource_hub"
                : localDraft.generationSource === "notes_pipeline"
                ? "notes_pipeline"
                : "eduauto_publish",
          }),
        });
      } catch (fetchErr: any) {
        console.error("Fetch error:", fetchErr);
        throw new Error("Network error while publishing. The content or image might be too large.");
      }

      let data: any = null;
      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        data = await res.json().catch(() => ({}));
      } else {
        const text = await res.text().catch(() => "");
        if (!res.ok) {
          throw new Error(text ? `Server error (${res.status}): ${text.slice(0, 160)}` : `Failed to publish (HTTP ${res.status})`);
        }
        try {
          data = JSON.parse(text);
        } catch {
          data = {};
        }
      }

      if (!res.ok) {
        throw new Error(data?.error || `Failed to publish (HTTP ${res.status})`);
      }

      const parsedScheduleTs = scheduledAt ? new Date(scheduledAt).getTime() : NaN;
      const isScheduled = Boolean(publishStatus === "scheduled" && scheduledAt && !Number.isNaN(parsedScheduleTs));
      const finalStatus = isScheduled ? "scheduled" : (publishStatus === "draft" ? "draft" : "published");
      const normalizedWpPostId = data?.wpPostId != null ? String(data.wpPostId) : (activeVersion.wpPostId ?? null);
      const normalizedPostUrl = typeof data?.postUrl === "string" ? data.postUrl : (activeVersion.publishedUrl ?? null);

      const updatedVersion: ArticleVersion = {
        ...activeVersion,
        status: finalStatus as ArticleVersion["status"],
        publishedUrl: normalizedPostUrl,
        wpPostId: normalizedWpPostId,
        targetSiteId: siteIdToUse,
        siteName: targetSite.name,
        personaId: personaId || null,
        publisherId: selectedPublisher.id,
        publisherName: selectedPublisher.display_name,
        focusKeyword: activeVersion.focusKeyword ?? (effectiveFocusKeyword || null),
        schemaType: effectiveSchemaType,
        scheduledAt: isScheduled ? parsedScheduleTs : null,
        featuredImageUrl: activeVersion.featuredImageUrl === "" ? "" : (featuredImageUrl || activeVersion.featuredImageUrl || null),
      };

      const updatedVersions = (localDraft.versions || []).map((v) =>
        v.id === activeVersionId ? updatedVersion : v
      );

      const updatedDraft: ArticleDraft = {
        ...localDraft,
        status: finalStatus as ArticleDraft["status"],
        publishedUrl: normalizedPostUrl,
        wpPostId: normalizedWpPostId,
        targetSiteId: siteIdToUse,
        versions: updatedVersions,
      };
      
      setLocalDraft(updatedDraft);
      onSave(updatedDraft);

      if (finalStatus === "published") {
        const indexStatus = data?.indexNow?.indexNowSubmitted
          ? " · IndexNow instant ping submitted"
          : "";
        setPublishNotice(
          `Published live to ${targetSite.name} with ${effectiveSchemaType} schema${effectiveFocusKeyword ? ` & focus keyword "${effectiveFocusKeyword}"` : ""}${indexStatus}.`
        );
      } else if (finalStatus === "draft") {
        setPublishNotice(`Saved as draft on ${targetSite.name}.`);
      }

      const uid = localDraft.userId || auth.currentUser?.uid;
      if (finalStatus === "published" && uid && isLivePublishedPermalink(normalizedPostUrl)) {
        const destType = localDraft.notesDestination?.type;
        const catalogPostType = destType === "docs" ? "doc" : destType === "pages" ? "page" : "post";
        const catalogSource =
          localDraft.type === "resource"
            ? "resource_hub"
            : localDraft.generationSource === "notes_pipeline"
            ? "notes_pipeline"
            : "eduauto_publish";

        recordPublishedUrlInCatalog({
          userId: uid,
          siteId: siteIdToUse,
          siteName: targetSite.name,
          siteUrl: targetSite.wpUrl,
          wpPostId: normalizedWpPostId,
          postType: catalogPostType,
          title: activeVersion.title,
          url: normalizedPostUrl!,
          excerpt: activeVersion.excerpt,
          categories: activeVersion.categories,
          tags: activeVersion.tags,
          grade: localDraft.notesHierarchy?.grade || activeVersion.resourceData?.grade || null,
          term: activeVersion.resourceData?.term || null,
          year: activeVersion.resourceData?.year || null,
          source: catalogSource,
        })
          .then((entry) => {
            if (entry) {
              setPublishedCatalog((prev) => mergeCatalogEntryLists([entry], prev));
            }
          })
          .catch(() => {});
      }
    } catch (err: any) {
      setPublishError(err.message || "An error occurred while publishing.");
    } finally {
      setIsPublishing(false);
    }
  };
  
  const handleSync = async () => {
    const siteIdToUse = effectiveTargetSiteId;
    const targetSite = (settings.sites || []).find((s) => s.id === siteIdToUse);
    if (!targetSite || !activeVersion.wpPostId) {
      setPublishError("Please select a target WordPress site and ensure the post is published.");
      return;
    }

    setIsSyncing(true);
    setPublishError("");

    try {
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          wpUrl: targetSite.wpUrl,
          username: targetSite.username,
          password: targetSite.appPassword,
          wpPostId: activeVersion.wpPostId,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to sync from WordPress");
      }

      const newVersion: ArticleVersion = {
        ...activeVersion,
        title: data.title,
        content: data.content,
        excerpt: data.excerpt,
        tags: data.tags,
        categories: data.categories,
        featuredImageUrl: data.featuredImageUrl,
        status: (data.status === "publish" ? "published" : "draft") as ArticleVersion["status"],
        publishedUrl: data.publishedUrl,
      };

      const updatedVersions = (localDraft.versions || []).map((v) =>
        v.id === activeVersionId ? newVersion : v
      );

      const updatedDraft = {
        ...localDraft,
        status: newVersion.status as ArticleDraft["status"],
        publishedUrl: newVersion.publishedUrl,
        versions: updatedVersions,
      };
      
      setLocalDraft(updatedDraft);
      onSave(updatedDraft);
    } catch (err: any) {
      setPublishError(err.message || "An error occurred while syncing.");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleCheckContentAnalysis = async () => {
    if (!activeVersion.content?.trim()) return;
    setIsCheckingAnalysis(true);
    setPublishError("");
    try {
      const res = await runLiveContentAudit({
        title: activeVersion.title,
        content: activeVersion.content,
        seoKeywords: activeVersion.seoKeywords || [],
        targetWordCount: activeVersion.targetWordCount,
        currentDraftId: localDraft.id,
        allDrafts,
        optimization: settings.apiOptimizationSettings,
      });
      const nextScores = {
        seo: res.seoScore || displayScores.seo || 92,
        plagiarism: res.uniquenessScore,
        aiSearch: res.aiSearchScore || displayScores.aiSearch || 94,
      };
      setAnalysisReport(res.report || "");
      const updatedVersions = (localDraft.versions || []).map((v) =>
        v.id === activeVersionId
          ? { ...v, scores: nextScores, liveAudit: res.liveAudit }
          : v
      );
      const updatedDraft = { ...localDraft, versions: updatedVersions };
      setLocalDraft(updatedDraft);
      onSave(updatedDraft);
    } catch (err: any) {
      setPublishError("Content analysis failed: " + (err?.message || "Unknown error"));
    } finally {
      setIsCheckingAnalysis(false);
    }
  };

  const getScoreColor = (score: number) => {
    if (score >= 80) return "text-emerald-500";
    if (score >= 50) return "text-warning";
    return "text-destructive";
  };

  return (
    <div className="flex flex-col h-full bg-background">
      <header className="bg-card border-b border-border flex flex-col shrink-0 sticky top-0 z-10 shadow-sm">
        <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center justify-between sm:justify-start gap-4">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                title={backLabel ? `Back to ${backLabel}` : "Go back"}
                className="flex items-center gap-1.5 px-2.5 py-1.5 hover:bg-muted rounded-xl transition-colors text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="w-4 h-4 shrink-0" />
                {backLabel && (
                  <span className="text-xs font-bold truncate max-w-[120px]">
                    {backLabel}
                  </span>
                )}
              </button>
              <div className="hidden sm:block">
                <h2 className="font-black text-foreground text-sm uppercase tracking-widest">Review &amp; Optimize</h2>
                <p className="text-[11px] text-muted-foreground font-medium tabular-nums">
                  {activeVersion?.status === "published" ? "Published" : (activeVersion?.status === "scheduled" ? "Scheduled" : "Drafting")} · v{activeVersion.versionNumber} · {liveWordCount.toLocaleString()} words ({liveReadingMinutes} min read)
                  {activeVersion.targetWordCount ? ` · Target ${activeVersion.targetWordCount.toLocaleString()}w` : ""}
                  {activeVersion.postPurpose ? ` · ${getPurposeLabel(activeVersion.postPurpose)}` : ""}
                  {activeVersion.siteName ? ` · Voice: ${activeVersion.siteName}` : ""}
                  {activeVersion.targetSiteId && (
                    <> · {(settings.sites || []).find(s => s.id === activeVersion.targetSiteId)?.name || (settings.sites || []).find(s => s.id === activeVersion.targetSiteId)?.wpUrl?.replace(/^https?:\/\//, '').replace(/\/$/, '') || "Unknown Site"}</>
                  )}
                </p>
              </div>
            </div>
            
            <div className="flex items-center gap-1 bg-muted p-0.5 rounded-lg">
              <button
                onClick={() => setViewMode("edit")}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-[11px] font-bold transition-all ${viewMode === "edit" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-muted-foreground"}`}
              >
                <Edit3 className="w-3 h-3" /> Edit
              </button>
              <button
                onClick={() => setViewMode("preview")}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-[11px] font-bold transition-all ${viewMode === "preview" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-muted-foreground"}`}
              >
                <Eye className="w-3 h-3" /> Preview
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1 sm:pb-0 scrollbar-hide">
            {activeVersion?.status === "published" && activeVersion?.publishedUrl && (
              <a
                href={activeVersion.publishedUrl}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25 rounded-lg text-xs font-bold transition-all shrink-0"
              >
                <ExternalLink className="w-3.5 h-3.5" /> View
              </a>
            )}
            <button
              onClick={handleSave}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-card border border-border text-muted-foreground rounded-lg text-xs font-bold hover:bg-background transition-all shrink-0"
            >
              <Save className="w-3.5 h-3.5" /> Save (Local)
            </button>
            {activeVersion.wpPostId && !isCrossSiteTarget && (
              <button
                onClick={handlePublish}
                disabled={isPublishing || isSyncing}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-all disabled:opacity-50 shrink-0 shadow-sm shadow-emerald-500/10"
              >
                {isPublishing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Globe className="w-3.5 h-3.5" />
                )}
                Update WP
              </button>
            )}
            {activeVersion.wpPostId && !isCrossSiteTarget && (
              <button
                onClick={handleSync}
                disabled={isSyncing || isPublishing}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-card border border-border text-muted-foreground rounded-lg text-xs font-bold hover:bg-background transition-all disabled:opacity-50 shrink-0"
              >
                {isSyncing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                Sync
              </button>
            )}
            <div className="flex items-center gap-2 mr-2 shrink-0">
              <span className="text-[10px] text-muted-foreground font-bold uppercase whitespace-nowrap">Auto-Share</span>
              <button 
                onClick={() => setShareToSocial(!shareToSocial)}
                className={`w-8 h-4 rounded-full relative transition-all ${shareToSocial ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
              >
                <div className={`absolute top-0.5 w-3 h-3 bg-card rounded-full transition-all ${shareToSocial ? "right-0.5" : "left-0.5"}`} />
              </button>
            </div>
            <button
              onClick={handlePublish}
              disabled={isPublishing || !effectiveTargetSiteId}
              className="flex items-center gap-1.5 px-6 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-black uppercase tracking-widest transition-all disabled:opacity-50 shadow-lg shadow-primary/20 shrink-0"
            >
              {isPublishing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              {activeVersion.wpPostId && !isCrossSiteTarget
                ? localDraft.notesDestination?.type === "pages"
                  ? "Update WP Page"
                  : "Update WP Post"
                : isCrossSiteTarget
                ? `Publish to ${targetSiteHost}`
                : (publishStatus === "publish" ? (scheduledAt ? "Schedule" : "Publish") : "Save to WP")
              }
            </button>
          </div>
        </div>

        <div className="px-4 py-2 bg-background border-t border-border flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={effectiveTargetSiteId}
              onChange={(e) => {
                const val = e.target.value;
                setTargetSiteId(val);
                updateActiveVersion({ targetSiteId: val });
              }}
              className="bg-card text-muted-foreground text-[10px] font-bold px-2 py-1 rounded-md border border-border outline-none max-w-[150px]"
              disabled={isPublishing}
            >
              <option value="">Select Site</option>
              {filteredSites.map((site) => {
                const domain = site.wpUrl ? site.wpUrl.replace(/^https?:\/\//, '').replace(/\/$/, '') : site.name;
                return (
                  <option key={site.id} value={site.id}>
                    {site.username || "No User"} - {domain}
                  </option>
                );
              })}
            </select>
            <select
              value={activeVersion.personaId || personaId || settings.defaultPersonaId || ""}
              onChange={(e) => {
                const val = e.target.value;
                setPersonaId(val);
                updateActiveVersion({ personaId: val });
              }}
              className="bg-card text-muted-foreground text-[10px] font-bold px-2 py-1 rounded-md border border-border outline-none max-w-[150px]"
              disabled={isPublishing}
            >
              <option value="">Default Persona</option>
              {personas.map(p => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <div className="flex items-center gap-1">
              <select
                value={publisherId}
                onChange={(e) => {
                  const newPubId = e.target.value;
                  const oldPub = resolvePublisherById(publisherId, publishers);
                  const newPub = resolvePublisherById(newPubId, publishers);
                  const postType = mapPurposeToEditorialPostType(
                    activeVersion.postPurpose || "seo_article",
                    activeVersion.targetWordCount || undefined
                  );
                  const siteVoice = activeVersion.siteName || "Teacher.co.ke";
                  const oldFooterMd = resolvePublisherFooter(oldPub, postType, siteVoice);
                  const newFooterMd = resolvePublisherFooter(newPub, postType, siteVoice);
                  const oldFooterHtml = markdownToWpHtml(oldFooterMd);
                  const newFooterHtml = markdownToWpHtml(newFooterMd);

                  let nextContent = activeVersion.content || "";
                  if (oldFooterHtml && nextContent.includes(oldFooterHtml)) {
                    nextContent = nextContent.replace(oldFooterHtml, newFooterHtml);
                  }
                  let nextMarkdown = activeVersion.articleMarkdown || "";
                  if (oldFooterMd && nextMarkdown.includes(oldFooterMd)) {
                    nextMarkdown = nextMarkdown.replace(oldFooterMd, newFooterMd);
                  }

                  setPublisherId(newPub.id);
                  saveSelectedPublisherId(newPub.id);
                  updateActiveVersion({
                    publisherId: newPub.id,
                    publisherName: newPub.display_name,
                    ...(nextContent !== (activeVersion.content || "") ? { content: nextContent } : {}),
                    ...(nextMarkdown !== (activeVersion.articleMarkdown || "") ? { articleMarkdown: nextMarkdown } : {}),
                  });
                }}
                className="bg-card text-muted-foreground text-[10px] font-bold px-2 py-1 rounded-md border border-border outline-none max-w-[150px]"
                disabled={isPublishing}
                title="Select Publisher / Author (maps WordPress author & footer)"
              >
                {publishers.map((pub) => (
                  <option key={pub.id} value={pub.id}>
                    Author: {pub.display_name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setIsPublisherModalOpen(true)}
                className="px-2 py-1 bg-card border border-border text-[10px] font-bold text-primary hover:bg-muted rounded-md transition-colors"
                title="Manage Publishers & WP Author IDs"
              >
                Manage
              </button>
            </div>
            <select
              value={publishStatus}
              onChange={(e) =>
                setPublishStatus(e.target.value as "publish" | "draft" | "scheduled")
              }
              className="bg-card text-muted-foreground text-[10px] font-bold px-2 py-1 rounded-md border border-border outline-none"
              disabled={isPublishing}
            >
              <option value="publish">Live</option>
              <option value="draft">Draft</option>
              <option value="scheduled">Scheduled</option>
            </select>
            {(publishStatus === "publish" || publishStatus === "scheduled") && (
              <input 
                type="datetime-local" 
                value={scheduledAt}
                onChange={(e) => setScheduledAt(e.target.value)}
                className="bg-card text-muted-foreground text-[10px] font-bold px-2 py-1 rounded-md border border-border outline-none"
                disabled={isPublishing}
              />
            )}
            {localDraft.type === "resource" && (
              <select
                value={localDraft.notesDestination?.type === "pages" ? "pages" : "posts"}
                onChange={(e) => {
                  const destType = e.target.value === "pages" ? "pages" : "posts";
                  setLocalDraft((prev) => ({
                    ...prev,
                    notesDestination: {
                      type: destType,
                      createParentPagePerSeries: false,
                      sequentialMenuOrder: false,
                    },
                  }));
                }}
                disabled={isPublishing || Boolean(activeVersion.wpPostId && !isCrossSiteTarget)}
                title={
                  activeVersion.wpPostId && !isCrossSiteTarget
                    ? "Already published to WordPress; post type is locked to its existing WordPress ID"
                    : "Choose whether to publish this Resource Hub as a WordPress Page or Post"
                }
                className="bg-card text-indigo-700 dark:text-indigo-300 text-[10px] font-bold px-2 py-1 rounded-md border border-indigo-500/30 outline-none disabled:opacity-60"
              >
                <option value="posts">Publish as: WP Post</option>
                <option value="pages">Publish as: WP Page</option>
              </select>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={expandTargetWords}
              onChange={(e) => setExpandTargetWords(Number(e.target.value))}
              disabled={isExpanding || isPublishing}
              className="bg-card text-muted-foreground text-[10px] font-bold px-2 py-1 rounded-md border border-border outline-none"
              title="Target word count for evergreen expansion"
            >
              <option value={1500}>Target 1,500w</option>
              <option value={1800}>Target 1,800w</option>
              <option value={2400}>Target 2,400w</option>
            </select>
            <button
              onClick={() => handleExpandAndOptimize()}
              disabled={isExpanding || isApplyingAuditFixes || isGeneratingVariation || isPublishing}
              className="flex items-center gap-1.5 px-3 py-1 bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 rounded-md text-[10px] font-bold hover:bg-emerald-500/20 transition-all disabled:opacity-50 shrink-0 whitespace-nowrap"
              title={
                activeVersion.liveAudit
                  ? "Research facts, apply Audit Report recommendations & compile an SEO/AI-optimized version"
                  : "Research facts and compile a detailed evergreen SEO/AI-optimized version"
              }
            >
              {isExpanding ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
              {isExpanding ? "Researching & Expanding..." : "Expand & Optimize (SEO/AI)"}
            </button>
            <button
              onClick={handleGenerateVariation}
              disabled={isGeneratingVariation || isExpanding || isRewritingCrossSite || isPublishing}
              className="flex items-center gap-1.5 px-3 py-1 bg-card border border-border text-muted-foreground rounded-md text-[10px] font-bold hover:bg-background transition-all disabled:opacity-50 shrink-0 whitespace-nowrap"
            >
              {isGeneratingVariation ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <RefreshCw className="w-3 h-3" />
              )}
              Variation
            </button>
            <button
              type="button"
              onClick={handleCrossSiteRewrite}
              disabled={isRewritingCrossSite || isExpanding || isGeneratingVariation || isPublishing}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-[10px] font-bold transition-all disabled:opacity-50 shrink-0 whitespace-nowrap ${
                isCrossSiteTarget
                  ? "bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm"
                  : "bg-indigo-500/10 border border-indigo-500/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20"
              }`}
              title="Rewrite intro, H2/H3 structure, examples & FAQs with a unique angle before publishing to another domain"
            >
              {isRewritingCrossSite ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Sparkles className="w-3 h-3" />
              )}
              {isRewritingCrossSite ? "Rewriting Angle..." : "Rewrite Angle for Site"}
            </button>
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-auto">
        <div className="w-full h-full p-4 grid grid-cols-1 xl:grid-cols-4 gap-6">
          {/* Main Content Area */}
          <div className="xl:col-span-3 space-y-6">
            {publishError && (
              <div className={`p-4 rounded-xl border text-sm font-medium ${
                publishError.toLowerCase().includes("prepayment credits") || publishError.toLowerCase().includes("402")
                  ? "bg-amber-500/10 text-amber-900 dark:text-amber-200 border-amber-500/30"
                  : "bg-destructive/10 text-destructive border-destructive/20"
              }`}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold">{publishError}</p>
                    {qualityBlockedPendingOverride && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handlePublish(true)}
                          className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold transition-colors"
                        >
                          Publish Anyway (Override Gate)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setQualityBlockedPendingOverride(false);
                            setPublishError("");
                          }}
                          className="px-3 py-1.5 bg-card border border-border text-foreground rounded-lg text-xs font-semibold"
                        >
                          Fix Issues First
                        </button>
                      </div>
                    )}
                    {(publishError.toLowerCase().includes("prepayment credits") || publishError.toLowerCase().includes("402")) && (
                      <div className="mt-2 flex items-center gap-3">
                        <a
                          href="https://ai.studio/projects"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold transition-all shadow-sm"
                        >
                          Top up Credits in AI Studio
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <a
                          href="https://ai.google.dev/gemini-api/docs/billing#prepay"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-amber-700 dark:text-amber-300 underline font-semibold"
                        >
                          Billing Docs
                        </a>
                      </div>
                    )}
                  </div>
                  <button
                    onClick={() => {
                      setPublishError("");
                      setQualityBlockedPendingOverride(false);
                    }}
                    className="p-1 hover:opacity-70 transition-opacity"
                    title="Dismiss"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {publishNotice && (
              <div className="p-3.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 text-xs font-semibold flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{publishNotice}</span>
                </div>
                <button type="button" onClick={() => setPublishNotice("")} className="p-1 hover:opacity-70">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {cannibalizationMatches.length > 0 && (
              <div className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-amber-800 dark:text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    Same-Site Cannibalization Warning ({cannibalizationMatches.length} overlapping {cannibalizationMatches.length === 1 ? "post" : "posts"} on {effectiveTargetSite?.name || targetSiteHost || "this site"})
                  </div>
                  <span className="text-[10px] font-bold uppercase text-amber-700 dark:text-amber-300">
                    Avoid competing slugs/keywords
                  </span>
                </div>
                <div className="space-y-1.5">
                  {cannibalizationMatches.slice(0, 3).map((m, idx) => (
                    <div key={idx} className="flex flex-wrap items-center justify-between gap-2 text-xs bg-card/85 px-3 py-1.5 rounded-lg border border-amber-500/20">
                      <div className="min-w-0 flex-1">
                        <span className="font-semibold text-foreground">{m.title}</span>
                        <span className="text-[10px] text-muted-foreground ml-2">
                          ({m.source === "catalog" ? "Live WP" : "Draft"} · {m.overlapScore}% match · {m.reason})
                        </span>
                      </div>
                      {m.url && (
                        <a
                          href={m.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] font-bold text-info hover:underline inline-flex items-center gap-1 shrink-0"
                        >
                          Open Live <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {viewMode === "edit" ? (
              <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-6 h-full">
                {activeVersion.resourceData && (
                  <div className="p-4 bg-info/10 rounded-xl border border-info/20 flex flex-wrap gap-4 items-center">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-bold text-info uppercase tracking-widest">Grade</span>
                      <span className="text-xs font-bold text-info">{activeVersion.resourceData.grade}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-bold text-info uppercase tracking-widest">Term</span>
                      <span className="text-xs font-bold text-info">{activeVersion.resourceData.term}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-bold text-info uppercase tracking-widest">Year</span>
                      <span className="text-xs font-bold text-info">{activeVersion.resourceData.year}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-bold text-info uppercase tracking-widest">Category</span>
                      <span className="text-xs font-bold text-info">{activeVersion.resourceData.category}</span>
                    </div>
                    <div className="ml-auto flex items-center gap-2">
                      <span className="text-[10px] font-bold text-info uppercase tracking-widest">Files</span>
                      <span className="text-xs font-bold text-info">{activeVersion.resourceData.files.length}</span>
                    </div>
                  </div>
                )}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-[10px] font-black text-foreground uppercase tracking-widest">
                      Article Title
                    </label>
                    <button
                      onClick={handleTweakTitle}
                      disabled={isTweakingTitle}
                      className="flex items-center gap-1.5 text-[10px] font-black text-primary hover:text-primary-hover transition-colors disabled:opacity-50 uppercase tracking-widest"
                    >
                      {isTweakingTitle ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Sparkles className="w-3 h-3" />
                      )}
                      Tweak SEO Title
                    </button>
                  </div>
                  <input
                    type="text"
                    className="w-full px-0 py-2 bg-transparent border-b-2 border-border focus:border-primary focus:outline-none font-black text-2xl text-foreground transition-all placeholder:text-muted-foreground/30"
                    value={activeVersion.title}
                    onChange={(e) => updateActiveVersion({ title: e.target.value })}
                  />
                  {suggestedTitles.length > 0 && (
                    <div className="mt-3 p-4 bg-emerald-500/10 rounded-xl border border-emerald-500/25 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 uppercase tracking-wider">Suggested SEO Titles</span>
                        <button onClick={() => setSuggestedTitles([])} className="text-emerald-500 hover:text-emerald-600 dark:hover:text-emerald-300">
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="space-y-1.5">
                        {suggestedTitles.map((title, i) => (
                          <button
                            key={i}
                            onClick={() => {
                              updateActiveVersion({ title });
                              setSuggestedTitles([]);
                            }}
                            className="w-full text-left p-2 bg-card border border-emerald-500/30 rounded-lg text-xs text-muted-foreground hover:text-foreground hover:border-emerald-400 hover:shadow-sm transition-all"
                          >
                            {title}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-[10px] font-black text-foreground uppercase tracking-widest">
                        SEO Title Tag
                      </label>
                      <span className={`text-[10px] font-mono tabular-nums ${(activeVersion.seoTitle || "").length > 60 ? "text-amber-600 font-bold" : "text-muted-foreground"}`}>
                        {(activeVersion.seoTitle || "").length}/60
                      </span>
                    </div>
                    <input
                      type="text"
                      placeholder="Concise SEO meta title (max 60 chars)"
                      className="w-full px-3.5 py-2.5 bg-muted/30 border border-border rounded-xl focus:bg-card focus:ring-2 focus:ring-primary/15 focus:border-primary outline-none transition-all text-xs font-semibold text-foreground"
                      value={activeVersion.seoTitle || ""}
                      onChange={(e) => updateActiveVersion({ seoTitle: e.target.value })}
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-[10px] font-black text-foreground uppercase tracking-widest">
                        WordPress Permalink Slug
                      </label>
                      <span className="text-[10px] text-muted-foreground font-mono">url_slug</span>
                    </div>
                    <input
                      type="text"
                      placeholder="e.g. tsc-intern-teacher-recruitment"
                      className="w-full px-3.5 py-2.5 bg-muted/30 border border-border rounded-xl focus:bg-card focus:ring-2 focus:ring-primary/15 focus:border-primary outline-none transition-all text-xs font-mono font-semibold text-foreground"
                      value={activeVersion.urlSlug || ""}
                      onChange={(e) =>
                        updateActiveVersion({
                          urlSlug: e.target.value
                            .toLowerCase()
                            .replace(/[^a-z0-9-]+/g, "-")
                            .replace(/^-+/, ""),
                        })
                      }
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-[10px] font-black text-foreground uppercase tracking-widest">
                        Focus Keyword (Rank Math / Yoast)
                      </label>
                      <span className="text-[10px] text-muted-foreground">Synced on WP publish</span>
                    </div>
                    <input
                      type="text"
                      placeholder={activeVersion.seoKeywords?.[0] || "Primary target search keyword"}
                      className="w-full px-3.5 py-2.5 bg-muted/30 border border-border rounded-xl focus:bg-card focus:ring-2 focus:ring-primary/15 focus:border-primary outline-none transition-all text-xs font-semibold text-foreground"
                      value={activeVersion.focusKeyword ?? activeVersion.seoKeywords?.[0] ?? ""}
                      onChange={(e) => updateActiveVersion({ focusKeyword: e.target.value })}
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-[10px] font-black text-foreground uppercase tracking-widest">
                        Structured Schema Type (JSON-LD)
                      </label>
                      <span className="text-[10px] text-muted-foreground">Rich Results</span>
                    </div>
                    <select
                      value={resolveEffectiveSchemaType(activeVersion)}
                      onChange={(e) => updateActiveVersion({ schemaType: e.target.value as SchemaMarkupType })}
                      className="w-full px-3.5 py-2.5 bg-muted/30 border border-border rounded-xl focus:bg-card focus:ring-2 focus:ring-primary/15 focus:border-primary outline-none transition-all text-xs font-semibold text-foreground cursor-pointer"
                    >
                      <option value="LearningResource">LearningResource (CBC Notes / Schemes / Assessments)</option>
                      <option value="Article">Article / NewsArticle (Updates &amp; Guides)</option>
                      <option value="Course">Course (Full Subject Hub / Series)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-[10px] font-black text-foreground uppercase tracking-widest">
                      SEO Excerpt / Meta Description
                    </label>
                    <span className={`text-[10px] font-mono tabular-nums ${(activeVersion.excerpt || "").length > 155 ? "text-amber-600 font-bold" : "text-muted-foreground"}`}>
                      {(activeVersion.excerpt || "").length}/155
                    </span>
                  </div>
                  <textarea
                    className="w-full px-4 py-3 bg-muted/30 border border-border rounded-xl focus:bg-card focus:ring-4 focus:ring-primary/10 focus:border-primary outline-none transition-all text-foreground font-semibold text-sm leading-relaxed h-24 resize-none hover:bg-muted/50"
                    value={activeVersion.excerpt}
                    onChange={(e) => updateActiveVersion({ excerpt: e.target.value })}
                  />
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <label className="text-[10px] font-black text-foreground uppercase tracking-widest">
                      Article Content (HTML)
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(activeVersion.content || "").catch(() => {});
                          setCopiedContentType("html");
                          setTimeout(() => setCopiedContentType(null), 2000);
                        }}
                        className="flex items-center gap-1 text-[10px] font-bold text-muted-foreground hover:text-foreground px-2 py-0.5 rounded bg-muted/60 hover:bg-muted transition-colors"
                      >
                        {copiedContentType === "html" ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                        {copiedContentType === "html" ? "Copied HTML" : "Copy HTML"}
                      </button>
                      {activeVersion.articleMarkdown && (
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(activeVersion.articleMarkdown || "").catch(() => {});
                            setCopiedContentType("md");
                            setTimeout(() => setCopiedContentType(null), 2000);
                          }}
                          className="flex items-center gap-1 text-[10px] font-bold text-muted-foreground hover:text-foreground px-2 py-0.5 rounded bg-muted/60 hover:bg-muted transition-colors"
                        >
                          {copiedContentType === "md" ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                          {copiedContentType === "md" ? "Copied MD" : "Copy MD"}
                        </button>
                      )}
                      <button 
                        type="button"
                        onClick={() => {
                          const title = activeVersion.title;
                          const content = activeVersion.content;
                          if (content.startsWith(title)) {
                            updateActiveVersion({ content: content.replace(title, "").trim() });
                          }
                        }}
                        className="text-[10px] text-primary hover:text-primary-hover font-black"
                      >
                        Clean Title
                      </button>
                    </div>
                  </div>
                  <textarea
                    ref={contentRef}
                    className="w-full px-4 py-4 bg-muted/30 border border-border rounded-xl focus:bg-card focus:ring-4 focus:ring-primary/10 focus:border-primary outline-none transition-all font-mono text-sm h-[calc(100vh-300px)] leading-relaxed hover:bg-muted/50"
                    value={activeVersion.content}
                    onChange={(e) => updateActiveVersion({ content: e.target.value })}
                    onPaste={async (e) => {
                      const items = e.clipboardData?.items;
                      if (!items) return;
                      
                      for (let i = 0; i < items.length; i++) {
                        if (items[i].type.indexOf('image') !== -1) {
                          e.preventDefault();
                          const file = items[i].getAsFile();
                          if (!file) continue;
                          
                          const siteIdToUse = effectiveTargetSiteId || settings.sites?.[0]?.id;
                          const targetSite = settings.sites?.find(s => s.id === siteIdToUse);
                          
                          if (!targetSite) {
                            setPublishError("Please select a WordPress site to paste images.");
                            return;
                          }
                          
                          setIsUploading(true);
                          try {
                            const opt = await optimizeImage(file, settings.imageOptimization);
                            const imgMeta = await generateAutoImageMetadata(
                              {
                                base64: opt.base64,
                                mimeType: opt.mimeType,
                                fileName: file.name,
                                articleTitle: activeVersion.title,
                                seoKeywords: activeVersion.seoKeywords,
                              },
                              settings.apiOptimizationSettings
                            );
                            const ext = opt.mimeType.split("/")[1]?.replace("jpeg", "jpg") || "webp";
                            const seoFileName = slugifySeoFileName(imgMeta.seoFileName || activeVersion.title || `pasted-${Date.now()}`, ext);

                            let res;
                            try {
                              res = await fetch("/api/wp-upload", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  wpUrl: targetSite.wpUrl,
                                  username: targetSite.username,
                                  password: targetSite.appPassword,
                                  fileData: opt.base64,
                                  fileName: seoFileName,
                                  mimeType: opt.mimeType,
                                  title: imgMeta.caption || imgMeta.alt,
                                  alt_text: imgMeta.alt,
                                  caption: imgMeta.caption,
                                  description: imgMeta.description,
                                  tags: imgMeta.tags,
                                })
                              });
                            } catch (fetchErr: any) {
                              console.error("Fetch error:", fetchErr);
                              throw new Error("Network error while uploading. The image might be too large.");
                            }
                            
                            const data = await res.json();
                            if (!res.ok) throw new Error(data.error || "Failed to upload pasted image");

                            const newImg: UploadedImageMetadata = {
                              id: crypto.randomUUID(),
                              url: data.url,
                              name: seoFileName,
                              alt: imgMeta.alt,
                              caption: imgMeta.caption,
                              description: imgMeta.description,
                              tags: imgMeta.tags,
                              seoFileName,
                              optimized: opt.wasOptimized,
                              originalSizeKB: opt.originalSizeKB,
                              optimizedSizeKB: opt.optimizedSizeKB,
                              mimeType: opt.mimeType,
                            };
                            const textarea = contentRef.current;
                            const text = activeVersion.content;
                            const safeAlt = imgMeta.alt.replace(/"/g, "&quot;");
                            const imgHtml = `<figure style="text-align: center;"><img src="${data.url}" alt="${safeAlt}" class="wp-image-pasted" referrerPolicy="no-referrer" /><figcaption>${imgMeta.caption}</figcaption></figure>`;
                            let newContent = text + "\n\n" + imgHtml;
                            if (textarea) {
                              const start = textarea.selectionStart;
                              const end = textarea.selectionEnd;
                              newContent = text.substring(0, start) + imgHtml + text.substring(end);
                              setTimeout(() => {
                                textarea.focus();
                                textarea.setSelectionRange(start + imgHtml.length, start + imgHtml.length);
                              }, 0);
                            }

                            setLocalDraft((prev) => ({
                              ...prev,
                              uploadedImages: [...(prev.uploadedImages || []), newImg],
                              versions: (prev.versions || []).map((v) =>
                                v.id === activeVersionId
                                  ? {
                                      ...v,
                                      content: newContent,
                                      wordCount: countWordsFromHtml(newContent),
                                      featuredImageUrl: v.featuredImageUrl || data.url,
                                    }
                                  : v
                              ),
                            }));
                          } catch (err: any) {
                            setPublishError("Failed to upload pasted image: " + err.message);
                          } finally {
                            setIsUploading(false);
                          }
                          break; // Only handle the first image
                        }
                      }
                    }}
                  />
                </div>
              </div>
            ) : (
              <div className="bg-card rounded-2xl shadow-sm border border-border overflow-hidden h-full">
                <div className="bg-background border-b border-border px-6 py-3 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="flex gap-1">
                      <div className="w-2.5 h-2.5 rounded-full bg-red-400" />
                      <div className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                      <div className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                    </div>
                    <span className="text-[10px] font-bold text-muted-foreground uppercase ml-2">
                      Live Preview (Editable)
                    </span>
                  </div>
                </div>
                <div className="p-12 max-w-4xl mx-auto journalist-content">
                  {effectiveFeaturedImage.url && (
                    <img 
                      src={effectiveFeaturedImage.url} 
                      alt="Featured" 
                      className="w-full aspect-video object-cover rounded-xl mb-8"
                      referrerPolicy="no-referrer"
                    />
                  )}
                  <h1 
                    className="text-4xl font-bold text-foreground mb-8 outline-none"
                    contentEditable
                    suppressContentEditableWarning={true}
                    onBlur={(e) => updateActiveVersion({ title: e.currentTarget.innerText })}
                    dangerouslySetInnerHTML={{ __html: activeVersion.title || "" }}
                  />
                  <div 
                    className="leading-relaxed space-y-6 outline-none"
                    contentEditable
                    suppressContentEditableWarning={true}
                    onBlur={(e) => updateActiveVersion({ content: e.currentTarget.innerHTML })}
                    dangerouslySetInnerHTML={{ __html: (activeVersion.content || "").replace(/<img(?![^>]*referrerPolicy)/g, '<img referrerPolicy="no-referrer"') }} 
                  />
                </div>
              </div>
            )}
          </div>

          {/* Sidebar - Metadata & Scores */}
          <div className="space-y-6 xl:col-span-1">
            {/* Version History */}
            <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
              <h3 className="text-sm font-bold text-foreground mb-4 flex items-center gap-2">
                <History className="w-4 h-4 text-info" /> Version History
              </h3>
              <div className="space-y-2">
                {(localDraft.versions || []).map((v) => (
                  <button
                    key={v.id}
                    onClick={() => setActiveVersionId(v.id)}
                    className={`w-full flex items-center justify-between p-3 rounded-xl border transition-all ${v.id === activeVersionId ? "bg-info/10 border-info/30 text-info" : "bg-card border-border text-muted-foreground hover:border-border"}`}
                  >
                    <div className="flex items-center gap-3">
                      <div className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold ${v.id === activeVersionId ? "bg-info text-white" : "bg-muted text-muted-foreground"}`}>
                        {v.versionNumber}
                      </div>
                      <div className="text-left">
                        <div className="text-xs font-bold flex items-center gap-2">
                          Version {v.versionNumber}
                          {v?.status === "published" && (
                            <span className="text-[8px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 px-1 rounded uppercase">Live</span>
                          )}
                          {v?.status === "scheduled" && (
                            <span className="text-[8px] font-bold text-info bg-info/10 px-1 rounded uppercase">Scheduled</span>
                          )}
                        </div>
                        <div className="text-[10px] opacity-60 flex flex-col">
                          <span>{new Date(v.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                          {v.targetSiteId && (
                            <span className="text-info font-medium truncate max-w-[120px]">
                              {(settings.sites || []).find(s => s.id === v.targetSiteId)?.name || (settings.sites || []).find(s => s.id === v.targetSiteId)?.wpUrl?.replace(/^https?:\/\//, '').replace(/\/$/, '') || "Unknown Site"}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    {v.id === activeVersionId && <Check className="w-4 h-4" />}
                  </button>
                ))}
              </div>
            </div>

            {/* Featured Image Section */}
            <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <ImageIcon className="w-4 h-4 text-info" /> Featured Image
                </h3>
                {effectiveFeaturedImage.url && effectiveFeaturedImage.source !== "selected" && (
                  <button
                    type="button"
                    onClick={() => updateActiveVersion({ featuredImageUrl: effectiveFeaturedImage.url })}
                    className="px-2.5 py-1 bg-info/10 hover:bg-info/20 text-info rounded-lg text-[10px] font-bold transition-colors"
                  >
                    Lock Selection
                  </button>
                )}
              </div>
              {effectiveFeaturedImage.url ? (
                <div className="relative group aspect-video">
                  <img 
                    src={effectiveFeaturedImage.url} 
                    alt="Featured" 
                    className="w-full h-full object-cover rounded-xl border border-border"
                    referrerPolicy="no-referrer"
                  />
                  <div className="absolute top-2 right-2">
                    <span className="px-2 py-1 bg-info text-white text-[10px] font-bold rounded shadow-lg">
                      {effectiveFeaturedImage.source === "selected"
                        ? "Selected"
                        : effectiveFeaturedImage.source === "upload"
                          ? "Auto-picked (Upload)"
                          : effectiveFeaturedImage.source === "suggestion"
                            ? "Auto-picked (AI)"
                            : "Auto-picked (Content)"}
                    </span>
                  </div>
                  <button 
                    type="button"
                    onClick={() => updateActiveVersion({ featuredImageUrl: "" })}
                    title="Clear featured image"
                    className="absolute bottom-2 right-2 p-1.5 bg-card/90 text-muted-foreground rounded-lg shadow-lg hover:text-destructive transition-all border border-border"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <div className="text-center py-8 px-4 border-2 border-dashed border-border rounded-2xl text-muted-foreground text-xs italic space-y-3">
                  <p>
                    {effectiveFeaturedImage.source === "cleared"
                      ? "Featured image cleared for this post."
                      : "No featured image set. Upload an image or insert one in content to auto-pick."}
                  </p>
                  {((localDraft.uploadedImages || []).length > 0 || getFirstImageUrl(activeVersion.content || "")) && (
                    <button
                      type="button"
                      onClick={() => updateActiveVersion({ featuredImageUrl: null })}
                      className="not-italic inline-flex items-center gap-1.5 px-3 py-1.5 bg-info/10 hover:bg-info/20 text-info rounded-lg text-[11px] font-bold transition-colors"
                    >
                      Auto-pick from Post Images
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Analysis Scores */}
            <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-emerald-500" /> Content Analysis
                  </h3>
                  <p className="mt-1 text-[11px] text-muted-foreground flex items-center gap-1.5">
                    {activeVersion.liveAudit ? (
                      <>
                        {activeVersion.liveAudit.mode === "live_web" ? (
                          <Globe className="w-3 h-3 text-emerald-500 shrink-0" />
                        ) : (
                          <Sparkles className="w-3 h-3 text-primary shrink-0" />
                        )}
                        <span>
                          {activeVersion.liveAudit.mode === "live_web" ? "Live Google Search" : "AI & Archive Audit"} ·{" "}
                          {new Date(activeVersion.liveAudit.auditedAt).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </>
                    ) : (
                      <span>Initial AI estimate · Tap Audit for live web check</span>
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleCheckContentAnalysis}
                  disabled={isCheckingAnalysis || !activeVersion.content?.trim()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-muted hover:bg-muted-hover text-foreground text-[11px] font-bold transition-colors disabled:opacity-50 shrink-0"
                  title="Run live Google Search originality, SERP gap & archive duplicate audit"
                >
                  {isCheckingAnalysis ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Search className="w-3 h-3" />
                  )}
                  {isCheckingAnalysis ? "Auditing..." : "Audit"}
                </button>
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div className="text-center">
                  <div className={`text-2xl font-bold tabular-nums ${getScoreColor(displayScores.seo)}`}>
                    {displayScores.seo}%
                  </div>
                  <div className="text-[10px] font-bold text-muted-foreground uppercase">SEO</div>
                </div>
                <div className="text-center">
                  <div className={`text-2xl font-bold tabular-nums ${getScoreColor(displayScores.plagiarism)}`}>
                    {displayScores.plagiarism}%
                  </div>
                  <div className="text-[10px] font-bold text-muted-foreground uppercase">Unique</div>
                </div>
                <div className="text-center">
                  <div className={`text-2xl font-bold tabular-nums ${getScoreColor(displayScores.aiSearch)}`}>
                    {displayScores.aiSearch}%
                  </div>
                  <div className="text-[10px] font-bold text-muted-foreground uppercase">AI Search</div>
                </div>
              </div>

              {activeVersion.liveAudit && (
                <div className="space-y-3 pt-3 border-t border-border">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-xl bg-muted/60 border border-border px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Web Overlap
                      </div>
                      <div
                        className={`text-sm font-bold tabular-nums mt-0.5 ${
                          activeVersion.liveAudit.webOverlapPct <= 10
                            ? "text-emerald-500"
                            : activeVersion.liveAudit.webOverlapPct <= 30
                              ? "text-warning"
                              : "text-destructive"
                        }`}
                      >
                        {activeVersion.liveAudit.webOverlapPct}%
                      </div>
                    </div>
                    <div className="rounded-xl bg-muted/60 border border-border px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Site Archive Overlap
                      </div>
                      <div
                        className={`text-sm font-bold tabular-nums mt-0.5 ${
                          activeVersion.liveAudit.internalOverlapPct < 15
                            ? "text-emerald-500"
                            : activeVersion.liveAudit.internalOverlapPct < 35
                              ? "text-warning"
                              : "text-destructive"
                        }`}
                      >
                        {activeVersion.liveAudit.internalOverlapPct}%
                      </div>
                    </div>
                  </div>

                  {(analysisReport || activeVersion.liveAudit.report) && (
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {analysisReport || activeVersion.liveAudit.report}
                    </p>
                  )}

                  {activeVersion.liveAudit.matchedPhrases.length > 0 && (
                    <div className="rounded-xl border border-warning/30 bg-warning/5 p-3 space-y-1.5">
                      <div className="text-[11px] font-bold text-warning flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> Close Web Matches
                      </div>
                      <ul className="space-y-1 text-[11px] text-muted-foreground">
                        {activeVersion.liveAudit.matchedPhrases.map((phrase, idx) => (
                          <li key={idx} className="leading-snug">
                            “{phrase}”
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {activeVersion.liveAudit.internalMatches.length > 0 && (
                    <div className="rounded-xl border border-border bg-muted/40 p-3 space-y-1.5">
                      <div className="text-[11px] font-bold text-foreground">
                        Similar Site Drafts / Posts
                      </div>
                      <ul className="space-y-1 text-[11px] text-muted-foreground">
                        {activeVersion.liveAudit.internalMatches.map((m) => (
                          <li key={m.draftId} className="flex items-center justify-between gap-2">
                            <span className="truncate text-foreground/90">{m.title}</span>
                            <span className="shrink-0 font-bold tabular-nums text-warning">
                              {m.similarityPct}%
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {activeVersion.liveAudit.competitorGaps.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                        SERP Gaps to Strengthen
                      </div>
                      <ul className="space-y-1 text-xs text-foreground/90 list-disc pl-4">
                        {activeVersion.liveAudit.competitorGaps.map((gap, idx) => (
                          <li key={idx} className="leading-snug">
                            {gap}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {(activeVersion.liveAudit.competitorGaps.length > 0 ||
                    activeVersion.liveAudit.matchedPhrases.length > 0 ||
                    activeVersion.liveAudit.webOverlapPct > 15 ||
                    activeVersion.liveAudit.seoScore < 85 ||
                    activeVersion.liveAudit.aiSearchScore < 85) && (
                    <button
                      type="button"
                      onClick={() => handleExpandAndOptimize({ reAuditAfter: true })}
                      disabled={isApplyingAuditFixes || isExpanding || isCheckingAnalysis || isPublishing}
                      className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors disabled:opacity-50 shadow-sm"
                    >
                      {isApplyingAuditFixes ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Applying Audit Fixes & Re-Auditing...
                        </>
                      ) : (
                        <>
                          <Zap className="w-3.5 h-3.5" />
                          Apply Audit Fixes & Re-Audit
                        </>
                      )}
                    </button>
                  )}

                  {activeVersion.liveAudit.webSources.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                        Live Web Sources Checked ({activeVersion.liveAudit.webSources.length})
                      </div>
                      <div className="space-y-1">
                        {activeVersion.liveAudit.webSources.map((src, idx) => (
                          <a
                            key={idx}
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-muted/50 hover:bg-muted text-xs text-foreground transition-colors group"
                          >
                            <span className="truncate">
                              <span className="font-medium group-hover:text-primary transition-colors">
                                {src.title}
                              </span>
                              <span className="text-[10px] text-muted-foreground ml-1.5">
                                ({src.domain})
                              </span>
                            </span>
                            <ExternalLink className="w-3 h-3 text-muted-foreground group-hover:text-primary shrink-0" />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {!activeVersion.liveAudit && analysisReport && (
                <p className="mt-2 pt-3 border-t border-border text-xs text-muted-foreground leading-relaxed">
                  {analysisReport}
                </p>
              )}
            </div>

            {/* Categories & Tags */}
            <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-6">
              <div>
                <h3 className="text-sm font-bold text-foreground mb-3 flex items-center gap-2">
                  <Folder className="w-4 h-4 text-info" /> Categories
                </h3>
                <div className="flex flex-wrap gap-2">
                  {(activeVersion.categories || []).map((cat, i) => (
                    <span key={i} className="px-2 py-1 bg-info/10 text-info rounded-md text-xs font-bold border border-info/20">
                      {cat}
                    </span>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="text-sm font-bold text-foreground mb-3 flex items-center gap-2">
                  <Tag className="w-4 h-4 text-warning" /> Tags
                </h3>
                <div className="flex flex-wrap gap-2">
                  {(activeVersion.tags || []).map((tag, i) => (
                    <span key={i} className="px-2 py-1 bg-warning/10 text-warning rounded-md text-xs font-bold border border-warning/20">
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {/* Image Suggestions */}
            <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
              <h3 className="text-sm font-bold text-foreground mb-4 flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-info" /> Visual
                Suggestions
              </h3>
              <div className="space-y-4">
                {(localDraft.imageSuggestions || []).length === 0 && (
                  <div className="text-center py-6 text-muted-foreground text-xs italic">
                    No suggestions available.
                  </div>
                )}
                {(localDraft.imageSuggestions || []).map((img, i) => (
                  <div key={i} className="p-3 bg-background rounded-xl border border-border space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 bg-muted-hover text-muted-foreground rounded">
                        {img.type}
                      </span>
                      {img.type === "ai" && !img.url && (
                        <button
                          onClick={() => handleGenerateImage(i)}
                          disabled={generatingImageIndex !== null}
                          className="flex items-center gap-1 text-[10px] font-bold text-info hover:text-info transition-colors"
                        >
                          {generatingImageIndex === i ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Sparkles className="w-3 h-3" />
                          )}
                          Generate
                        </button>
                      )}
                      {img.url && (
                        <button
                          onClick={() => setBrandingImageIndex(i)}
                          className="flex items-center gap-1 text-[10px] font-bold text-emerald-600 hover:text-emerald-700 transition-colors"
                        >
                          <Layout className="w-3 h-3" />
                          Brand
                        </button>
                      )}
                      {img.type === "search" && (
                        <a
                          href={`https://www.google.com/search?q=${encodeURIComponent(img.description)}&tbm=isch`}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1 text-[10px] font-bold text-info hover:text-info transition-colors"
                        >
                          <Globe className="w-3 h-3" />
                          Search Google
                        </a>
                      )}
                    </div>
                    
                    {img.url ? (
                      <div className="relative group">
                        <img
                          src={img.url}
                          alt={img.description}
                          className="w-full h-40 object-cover rounded-lg border border-border shadow-sm"
                          referrerPolicy="no-referrer"
                        />
                        <div className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-2 rounded-lg p-4">
                          <input type="number" placeholder="Width" value={imageConfig.width} onChange={(e) => setImageConfig({...imageConfig, width: parseInt(e.target.value) || 600})} className="w-full text-xs p-1.5 rounded bg-card text-foreground border border-border" />
                          <input type="number" placeholder="Height" value={imageConfig.height} onChange={(e) => setImageConfig({...imageConfig, height: parseInt(e.target.value) || 400})} className="w-full text-xs p-1.5 rounded bg-card text-foreground border border-border" />
                          <input type="text" placeholder="Caption" value={imageConfig.caption} onChange={(e) => setImageConfig({...imageConfig, caption: e.target.value})} className="w-full text-xs p-1.5 rounded bg-card text-foreground border border-border" />
                          <select value={imageConfig.align} onChange={(e) => setImageConfig({...imageConfig, align: e.target.value as any})} className="w-full text-xs p-1.5 rounded bg-card text-foreground border border-border">
                            <option value="left">Left</option>
                            <option value="center">Center</option>
                            <option value="right">Right</option>
                          </select>
                          <button 
                            onClick={() => {
                              const imgHtml = `<figure style="text-align: ${imageConfig.align};"><img src="${img.url}" alt="${img.description}" width="${imageConfig.width}" height="${imageConfig.height}" class="wp-image-ai" referrerPolicy="no-referrer" /><figcaption>${imageConfig.caption}</figcaption></figure>`;
                              updateActiveVersion({ content: activeVersion.content + "\n\n" + imgHtml });
                            }}
                            className="px-3 py-1.5 bg-card text-foreground text-[10px] font-bold rounded shadow-lg"
                          >
                            Insert into Content
                          </button>
                          <button 
                            onClick={() => updateActiveVersion({ featuredImageUrl: img.url })}
                            className="px-3 py-1.5 bg-info text-white text-[10px] font-bold rounded shadow-lg"
                          >
                            Set as Featured
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        {img.description}
                      </p>
                    )}

                    {img.prompt && !img.url && (
                      <div className="text-[10px] font-mono bg-card p-2 rounded border border-border text-muted-foreground break-words relative group">
                        <span className="block opacity-60">Prompt:</span>
                        {img.prompt}
                        <button 
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(img.prompt || "").catch(() => {});
                            setCopiedPromptIndex(i);
                            setTimeout(() => setCopiedPromptIndex(null), 2000);
                          }}
                          className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 p-1 hover:bg-muted rounded transition-all"
                          title="Copy Prompt"
                        >
                          {copiedPromptIndex === i ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Custom Uploaded Images */}
            <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <Upload className="w-4 h-4 text-emerald-500" /> Custom Uploads
                </h3>
                <label className="cursor-pointer bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 px-3 py-1.5 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1">
                  <Plus className="w-3 h-3" />
                  Upload
                  <input 
                    type="file" 
                    multiple 
                    accept="image/*" 
                    className="hidden" 
                    onChange={handleImageUpload}
                    disabled={isUploading}
                  />
                </label>
                <button
                  onClick={async () => {
                    setIsMediaGalleryOpen(true);
                    setIsFetchingMedia(true);
                    try {
                      const targetSite = (settings.sites || []).find((s) => s.id === effectiveTargetSiteId);
                      if (targetSite) {
                        const res = await fetch("/api/media", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            wpUrl: targetSite.wpUrl,
                            username: targetSite.username,
                            password: targetSite.appPassword,
                          }),
                        });
                        if (!res.ok) {
                          throw new Error(`Server returned ${res.status}`);
                        }
                        const data = await res.json();
                        setMediaItems(data);
                      } else {
                        throw new Error("No target site found.");
                      }
                    } catch (galleryErr: any) {
                      console.error("Gallery fetch error:", galleryErr);
                      setPublishError("Failed to fetch media gallery. Please make sure the WP site is reachable and your credentials are correct.");
                    } finally {
                      setIsFetchingMedia(false);
                    }
                  }}
                  className="bg-background hover:bg-muted text-muted-foreground px-3 py-1.5 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1"
                >
                  <Folder className="w-3 h-3" />
                  Gallery
                </button>
              </div>

              {isUploading && (
                <div className="flex items-center gap-2 text-[10px] text-muted-foreground mb-3 animate-pulse">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Uploading... {uploadProgress}%
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                {localDraft.uploadedImages?.length === 0 && !isUploading && (
                  <div className="col-span-2 text-center py-6 text-muted-foreground text-xs italic border border-dashed border-border rounded-xl">
                    No custom images uploaded. Uploads are auto-optimized &amp; auto-tagged.
                  </div>
                )}
                {localDraft.uploadedImages?.map((img) => {
                  const isFeatured = effectiveFeaturedImage.url === img.url;
                  return (
                  <div key={img.id} className="space-y-2">
                    <div className="relative group aspect-square">
                      <img 
                        src={img.url} 
                        alt={img.alt || img.name} 
                        referrerPolicy="no-referrer"
                        className={`w-full h-full object-cover rounded-xl border shadow-sm ${isFeatured ? "border-info ring-2 ring-info/30" : "border-border"}`}
                      />
                      {isFeatured && (
                        <span className="absolute top-2 left-2 px-2 py-0.5 bg-info text-white text-[9px] font-bold rounded shadow">
                          Featured
                        </span>
                      )}
                      <div className="absolute inset-0 bg-black/80 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-2 rounded-xl p-3">
                        <button 
                          type="button"
                          onClick={() => setBrandingCustomImage(img)}
                          className="px-3 py-1.5 bg-emerald-600 text-white text-[10px] font-bold rounded-lg shadow-lg w-full flex items-center justify-center gap-1.5"
                        >
                          <Layout className="w-3 h-3" />
                          Brand
                        </button>
                        <button 
                          type="button"
                          onClick={() => setEditingImageMetadata({
                            id: img.id,
                            url: img.url,
                            alt: img.alt || "",
                            caption: img.caption || "",
                            description: img.description || "",
                            tagsText: Array.isArray(img.tags) ? img.tags.join(", ") : "",
                            seoFileName: img.seoFileName || img.name,
                            originalSizeKB: img.originalSizeKB,
                            optimizedSizeKB: img.optimizedSizeKB,
                          })}
                          className="px-3 py-1.5 bg-primary text-white text-[10px] font-bold rounded-lg shadow-lg w-full flex items-center justify-center gap-1.5"
                        >
                          <Edit3 className="w-3 h-3" />
                          Edit Details
                        </button>
                        <button 
                          type="button"
                          onClick={() => {
                            const textarea = contentRef.current;
                            const text = activeVersion.content;
                            const safeAlt = (img.alt || img.name || "").replace(/"/g, "&quot;");
                            const captionTag = img.caption ? `<figcaption>${img.caption}</figcaption>` : "";
                            const imgHtml = `<figure style="text-align: center;"><img src="${img.url}" alt="${safeAlt}" width="600" height="400" class="wp-image-custom" referrerPolicy="no-referrer" />${captionTag}</figure>`;
                            if (textarea) {
                              const start = textarea.selectionStart;
                              const end = textarea.selectionEnd;
                              const newContent = text.substring(0, start) + imgHtml + text.substring(end);
                              updateActiveVersion({ content: newContent });
                              textarea.focus();
                            } else {
                              updateActiveVersion({ content: text + "\n\n" + imgHtml });
                            }
                          }}
                          className="px-3 py-1.5 bg-card text-foreground text-[10px] font-bold rounded-lg shadow-lg w-full flex items-center justify-center gap-1.5"
                        >
                          <Plus className="w-3 h-3" />
                          Insert
                        </button>
                        <div className="flex gap-2 w-full">
                          <button 
                            type="button"
                            onClick={() => updateActiveVersion({ featuredImageUrl: img.url })}
                            className="flex-1 px-3 py-1.5 bg-info text-white text-[10px] font-bold rounded-lg shadow-lg flex items-center justify-center gap-1.5"
                          >
                            <Layout className="w-3 h-3" />
                            Featured
                          </button>
                          <button 
                            type="button"
                            onClick={() => removeUploadedImage(img.id)}
                            className="p-1.5 bg-destructive text-white rounded-lg shadow-lg hover:bg-destructive/90 transition-colors"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                    <div className="text-[10px] text-muted-foreground leading-tight px-0.5 truncate tabular-nums">
                      {img.optimizedSizeKB ? `${img.optimizedSizeKB} KB` : "Optimized"}
                      {Array.isArray(img.tags) && img.tags.length > 0 ? ` · ${img.tags.length} tags` : ""}
                      {img.alt ? ` · Alt set` : ""}
                    </div>
                    <div className="flex items-center gap-1 flex-wrap">
                      <button
                        type="button"
                        onClick={() => updateActiveVersion({ featuredImageUrl: img.url })}
                        className={`px-2 py-1 rounded text-[10px] font-bold transition-colors ${
                          isFeatured
                            ? "bg-info text-white"
                            : "bg-info/10 text-info hover:bg-info/20"
                        }`}
                      >
                        {isFeatured ? "Featured" : "Set Featured"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setBrandingCustomImage(img)}
                        className="px-2 py-1 rounded text-[10px] font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 transition-colors"
                      >
                        Brand
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const textarea = contentRef.current;
                          const text = activeVersion.content;
                          const safeAlt = (img.alt || img.name || "").replace(/"/g, "&quot;");
                          const captionTag = img.caption ? `<figcaption>${img.caption}</figcaption>` : "";
                          const imgHtml = `<figure style="text-align: center;"><img src="${img.url}" alt="${safeAlt}" width="600" height="400" class="wp-image-custom" referrerPolicy="no-referrer" />${captionTag}</figure>`;
                          if (textarea) {
                            const start = textarea.selectionStart;
                            const end = textarea.selectionEnd;
                            updateActiveVersion({ content: text.substring(0, start) + imgHtml + text.substring(end) });
                          } else {
                            updateActiveVersion({ content: text + "\n\n" + imgHtml });
                          }
                        }}
                        className="px-2 py-1 rounded text-[10px] font-bold bg-muted text-foreground hover:bg-muted-hover transition-colors"
                      >
                        Insert
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingImageMetadata({
                          id: img.id,
                          url: img.url,
                          alt: img.alt || "",
                          caption: img.caption || "",
                          description: img.description || "",
                          tagsText: Array.isArray(img.tags) ? img.tags.join(", ") : "",
                          seoFileName: img.seoFileName || img.name,
                          originalSizeKB: img.originalSizeKB,
                          optimizedSizeKB: img.optimizedSizeKB,
                        })}
                        className="px-2 py-1 rounded text-[10px] font-bold bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => removeUploadedImage(img.id)}
                        className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors ml-auto"
                        title="Remove image"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  );
                })}
              </div>
            </div>

            {/* Synchronized FAQPage Schema */}
            {Array.isArray(activeVersion.faqs) && activeVersion.faqs.length > 0 && (
              <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-foreground">
                    FAQPage JSON-LD ({activeVersion.faqs.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      const schemaObj = generateFaqSchemaMarkup(activeVersion.faqs || []);
                      if (schemaObj) {
                        navigator.clipboard.writeText(
                          `<script type="application/ld+json">\n${JSON.stringify(schemaObj, null, 2)}\n</script>`
                        ).catch(() => {});
                        setCopiedSchema(true);
                        setTimeout(() => setCopiedSchema(false), 2000);
                      }
                    }}
                    className="px-2.5 py-1 bg-muted hover:bg-muted-hover text-foreground rounded-lg text-[10px] font-bold transition-colors"
                  >
                    {copiedSchema ? "Copied!" : "Copy Schema"}
                  </button>
                </div>
                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {activeVersion.faqs.map((faq, idx) => (
                    <div key={idx} className="p-2.5 bg-background rounded-xl border border-border">
                      <p className="text-[11px] font-bold text-foreground leading-snug">{faq.question}</p>
                      <p className="text-[10px] text-muted-foreground mt-1 line-clamp-2">{faq.answer}</p>
                    </div>
                  ))}
                </div>
                <p className="text-[10px] text-muted-foreground">
                  Synced with article content and appended automatically on WordPress publish.
                </p>
              </div>
            )}

            {/* Pre-Publish Quality Gate */}
            <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <ShieldCheck className={`w-4 h-4 ${qualityGate.passed ? "text-emerald-500" : "text-amber-500"}`} />
                  Pre-Publish Quality Gate
                </h3>
                <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums ${
                  qualityGate.passed
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                    : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                }`}>
                  {qualityGate.score}/100 · {qualityGate.passed ? "Ready" : "Needs Fix"}
                </span>
              </div>

              <label className="flex items-center justify-between gap-2 text-[11px] font-semibold text-muted-foreground cursor-pointer">
                <span>Block live publish on blockers</span>
                <input
                  type="checkbox"
                  checked={enforceQualityGate}
                  onChange={(e) => setEnforceQualityGate(e.target.checked)}
                  className="rounded border-border text-primary focus:ring-primary"
                />
              </label>

              <div className="grid grid-cols-2 gap-1.5 text-[10px] text-muted-foreground tabular-nums">
                <div className="px-2 py-1 rounded bg-background border border-border">Words: <strong className="text-foreground">{qualityGate.stats.wordCount}</strong></div>
                <div className="px-2 py-1 rounded bg-background border border-border">H2/H3: <strong className="text-foreground">{qualityGate.stats.headingCount}</strong></div>
                <div className="px-2 py-1 rounded bg-background border border-border">Unverified Links: <strong className="text-foreground">{qualityGate.stats.unverifiedLinkCount}</strong> ({qualityGate.stats.missingAltCount} no alt)</div>
                <div className="px-2 py-1 rounded bg-background border border-border">Slug: <strong className="text-foreground">{qualityGate.stats.slugLength}ch</strong></div>
              </div>

              {qualityGate.issues.length === 0 ? (
                <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                  All SEO, structure, slug, and media checks passed.
                </p>
              ) : (
                <ul className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {qualityGate.issues.map((issue) => (
                    <li
                      key={issue.id}
                      className={`text-[11px] px-2.5 py-1.5 rounded-lg border ${
                        issue.severity === "blocker"
                          ? "bg-destructive/10 border-destructive/20 text-destructive"
                          : "bg-amber-500/10 border-amber-500/20 text-amber-800 dark:text-amber-200"
                      }`}
                    >
                      <span className="font-bold uppercase text-[9px] mr-1.5">[{issue.severity}]</span>
                      <span className="font-semibold">{issue.label}:</span> {issue.detail}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* SEO Suite */}
            <SEOSuite 
              title={activeVersion.title} 
              content={activeVersion.content} 
              createdAt={activeVersion.createdAt}
              optimization={settings.apiOptimizationSettings}
              activeVersion={activeVersion}
              onSchemaTypeChange={(schemaType) => updateActiveVersion({ schemaType })}
            />

            {/* SEO Analysis Display */}
            {seoAnalysis && (
              <div className="p-4 bg-card border border-border rounded-xl">
                <h3 className="font-semibold mb-2">SEO Analysis</h3>
                <p>Score: {seoAnalysis.score}/100</p>
                <ul className="list-disc pl-4">
                  {(seoAnalysis.suggestions || []).map((s: string, i: number) => <li key={i}>{s}</li>)}
                </ul>
              </div>
            )}

            {/* Reverse Internal Linker ("Push Links from Older Posts") */}
            {effectiveTargetSite && (
              <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                      <ArrowUpRight className="w-4 h-4 text-emerald-500" />
                      Reverse Internal Linker
                    </h3>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      Push backlinks from existing posts on {effectiveTargetSite.name} to this article.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleScanReverseLinks}
                  disabled={isScanningReverse || !activeVersion.publishedUrl || !isLivePublishedPermalink(activeVersion.publishedUrl)}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 rounded-xl text-xs font-bold transition-colors disabled:opacity-50"
                >
                  {isScanningReverse ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                  {isScanningReverse ? "Scanning Live WP Posts..." : "Scan Older WP Posts to Link Here"}
                </button>

                {!isLivePublishedPermalink(activeVersion.publishedUrl) && (
                  <p className="text-[10px] text-muted-foreground italic">
                    Publish live first so this post has a permanent URL for older posts to reference.
                  </p>
                )}

                {reverseStatusMsg && (
                  <p className="text-[11px] text-muted-foreground font-medium bg-background border border-border rounded-lg px-2.5 py-2">
                    {reverseStatusMsg}
                  </p>
                )}

                {reverseCandidates.length > 0 && (
                  <div className="space-y-2">
                    <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
                      {reverseCandidates.map((cand) => {
                        const key = `${cand.restBase}:${cand.wpPostId}`;
                        return (
                          <label
                            key={key}
                            className="flex items-start gap-2 p-2 rounded-lg bg-background border border-border text-[11px] cursor-pointer hover:border-emerald-500/40"
                          >
                            <input
                              type="checkbox"
                              checked={Boolean(selectedReverseIds[key])}
                              onChange={(e) =>
                                setSelectedReverseIds((prev) => ({ ...prev, [key]: e.target.checked }))
                              }
                              className="mt-0.5 rounded border-border text-emerald-600 focus:ring-emerald-500"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold text-foreground truncate">{cand.title}</div>
                              <div className="text-[10px] text-muted-foreground">
                                {cand.restBase} · {cand.matchedKeywords.slice(0, 3).join(", ")}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      onClick={handleApplyReverseLinks}
                      disabled={isApplyingReverse || Object.values(selectedReverseIds).filter(Boolean).length === 0}
                      className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-bold transition-colors disabled:opacity-50"
                    >
                      {isApplyingReverse ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                      {isApplyingReverse
                        ? "Updating Live Posts..."
                        : `Inject Link into ${Object.values(selectedReverseIds).filter(Boolean).length} Selected`}
                    </button>
                  </div>
                )}
              </div>
            )}
            
            {/* Internal Linker */}
            <InternalLinker 
              article={{ title: activeVersion.title, content: activeVersion.content }} 
              allDrafts={allDrafts}
              publishedCatalog={publishedCatalog}
              targetSite={effectiveTargetSite}
              onSyncCatalog={handleSyncCatalog}
              isSyncingCatalog={isSyncingCatalog}
              downloadUrls={(activeVersion.resourceData?.files || []).map((f) => f.url).filter(Boolean)}
              onUpdateContent={(newContent) => {
                updateActiveVersion({ content: newContent });
              }}
              onInsertLink={(text, url) => {
                const textarea = contentRef.current;
                if (textarea) {
                  const start = textarea.selectionStart;
                  const end = textarea.selectionEnd;
                  const content = activeVersion.content;
                  const linkHtml = `<a href="${url}">${text}</a>`;
                  const newContent = content.substring(0, start) + linkHtml + content.substring(end);
                  updateActiveVersion({ content: newContent });
                  
                  // Reset cursor position after state update
                  setTimeout(() => {
                    textarea.focus();
                    textarea.setSelectionRange(start + linkHtml.length, start + linkHtml.length);
                  }, 0);
                } else {
                  // Fallback if textarea is not available (e.g. in preview mode)
                  const linkHtml = `<a href="${url}">${text}</a>`;
                  updateActiveVersion({ content: activeVersion.content + "\n\n" + linkHtml });
                }
              }}
              optimization={settings.apiOptimizationSettings}
            />

            {/* Social Media Snippets */}
            <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
              <h3 className="text-sm font-bold text-foreground mb-4 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-pink-500" /> Social Media
              </h3>
              <div className="grid grid-cols-3 gap-2 mb-4">
                {["twitter", "whatsapp", "facebook"].map(platform => (
                  <button
                    key={platform}
                    onClick={() => handleRepurpose(platform)}
                    disabled={isGeneratingSnippets}
                    className="flex items-center justify-center gap-2 px-2 py-2 bg-pink-500/15 text-pink-700 dark:text-pink-300 rounded-lg text-xs font-bold hover:bg-pink-500/25 transition-all disabled:opacity-50"
                  >
                    {isGeneratingSnippets ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                    {platform.charAt(0).toUpperCase() + platform.slice(1)}
                  </button>
                ))}
              </div>
              <div className="space-y-3">
                {["twitter", "whatsapp", "facebook"].map(platform => (
                  <div key={platform} className="space-y-2">
                    <h4 className="text-xs font-bold text-foreground capitalize">{platform}</h4>
                    {(Array.isArray(activeVersion.repurposedContent?.[platform]) ? activeVersion.repurposedContent[platform] : []).map((snippet: any, i: number) => (
                      <div key={i} className="p-3 bg-background rounded-xl border border-border text-xs">
                        <p className="text-muted-foreground">{typeof snippet === "string" ? snippet : snippet?.content || ""}</p>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {isMediaGalleryOpen && (
        <div className="fixed inset-0 bg-primary/80 backdrop-blur-sm z-[100] flex items-center justify-center p-6">
          <div className="bg-card rounded-3xl shadow-2xl w-full max-w-4xl max-h-[80vh] overflow-hidden flex flex-col">
            <div className="p-6 border-b border-border flex items-center justify-between">
              <h3 className="font-bold text-foreground">WordPress Media Gallery</h3>
              <button onClick={() => setIsMediaGalleryOpen(false)} className="text-muted-foreground hover:text-muted-foreground">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 overflow-y-auto grid grid-cols-4 gap-4">
              {isFetchingMedia ? (
                <div className="col-span-4 text-center py-10 text-muted-foreground">Loading...</div>
              ) : (
                mediaItems.map((item: any) => {
                  const mediaTitle = item.title?.rendered || (typeof item.title === "string" ? item.title : "Media");
                  return (
                  <div key={item.id} className="relative group aspect-square">
                    <img
                      src={item.source_url}
                      alt={mediaTitle}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover rounded-xl border border-border"
                    />
                    <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-2 rounded-xl p-2">
                      <button
                        type="button"
                        onClick={() => {
                          const textarea = contentRef.current;
                          const text = activeVersion.content;
                          const safeAlt = String(mediaTitle).replace(/"/g, "&quot;");
                          const imgHtml = `<figure style="text-align: center;"><img src="${item.source_url}" alt="${safeAlt}" width="600" class="wp-image-gallery" referrerPolicy="no-referrer" /></figure>`;
                          if (textarea) {
                            const start = textarea.selectionStart;
                            const end = textarea.selectionEnd;
                            const newContent = text.substring(0, start) + imgHtml + text.substring(end);
                            updateActiveVersion({ content: newContent });
                            textarea.focus();
                          } else {
                            updateActiveVersion({ content: text + "\n\n" + imgHtml });
                          }
                          setIsMediaGalleryOpen(false);
                        }}
                        className="px-3 py-1.5 bg-card text-foreground text-[10px] font-bold rounded shadow-lg w-full"
                      >
                        Insert
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          updateActiveVersion({ featuredImageUrl: item.source_url });
                          setIsMediaGalleryOpen(false);
                        }}
                        className="px-3 py-1.5 bg-info text-white text-[10px] font-bold rounded shadow-lg w-full"
                      >
                        Set Featured
                      </button>
                    </div>
                  </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {(brandingImageIndex !== null || brandingCustomImage) && (
        <div className="fixed inset-0 bg-primary/80 backdrop-blur-sm z-[100] flex items-center justify-center p-6 overflow-y-auto">
          <div className="bg-card rounded-3xl shadow-2xl w-full max-w-2xl overflow-hidden animate-in zoom-in-95 duration-200 flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-border flex items-center justify-between shrink-0">
              <h3 className="font-bold text-foreground">Apply Brand Consistency</h3>
              <button onClick={() => { setBrandingImageIndex(null); setBrandingCustomImage(null); }} className="text-muted-foreground hover:text-muted-foreground">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 overflow-y-auto">
              <ImageBranding 
                imageUrl={brandingImageIndex !== null ? localDraft.imageSuggestions[brandingImageIndex].url! : brandingCustomImage.url} 
                brandAssets={settings.sites.find(s => s.id === activeVersion.targetSiteId)?.brandAssets || settings.brandAssets}
                allSites={settings.sites}
                globalBrandAssets={settings.brandAssets}
                onBranded={async (brandedUrl, asNew) => {
                  try {
                    const imageId = crypto.randomUUID();
                    const siteIdToUse = effectiveTargetSiteId || settings.sites?.[0]?.id;
                    const targetSite = settings.sites?.find(s => s.id === siteIdToUse);
                    let finalUrl = "";

                    const opt = await optimizeBase64Image(brandedUrl, settings.imageOptimization, true);
                    const imgMeta = await generateAutoImageMetadata(
                      {
                        base64: opt.base64,
                        mimeType: opt.mimeType,
                        fileName: brandingCustomImage?.name || activeVersion.title,
                        articleTitle: activeVersion.title,
                        seoKeywords: activeVersion.seoKeywords,
                      },
                      settings.apiOptimizationSettings
                    );
                    const ext = opt.mimeType.split("/")[1]?.replace("jpeg", "jpg") || "webp";
                    const seoFileName = slugifySeoFileName(`branded-${imgMeta.seoFileName || activeVersion.title}`, ext);

                    if (targetSite) {
                      let res;
                      try {
                        res = await fetch("/api/wp-upload", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            wpUrl: targetSite.wpUrl,
                            username: targetSite.username,
                            password: targetSite.appPassword,
                            fileData: opt.base64,
                            fileName: seoFileName,
                            mimeType: opt.mimeType,
                            title: imgMeta.caption || imgMeta.alt,
                            alt_text: imgMeta.alt,
                            caption: imgMeta.caption,
                            description: imgMeta.description,
                            tags: imgMeta.tags,
                          })
                        });
                      } catch (fetchErr: any) {
                        console.error("Fetch error:", fetchErr);
                        throw new Error("Network error while uploading. The image might be too large.");
                      }
                      const data = await res.json();
                      if (!res.ok) throw new Error(data.error || "Failed to upload to WordPress");
                      finalUrl = data.url;
                    } else {
                      const storageRef = ref(storage, `images/${auth.currentUser?.uid || 'anonymous'}/${localDraft.id}/${seoFileName}`);
                      await uploadString(storageRef, opt.base64, 'data_url');
                      finalUrl = await getDownloadURL(storageRef);
                    }

                    let nextDraft: ArticleDraft | null = null;
                    if (brandingImageIndex !== null) {
                      const prevSuggestionUrl = localDraft.imageSuggestions?.[brandingImageIndex]?.url;
                      const updatedVersions = (localDraft.versions || []).map((v) =>
                        v.id === activeVersionId && (!v.featuredImageUrl || v.featuredImageUrl === prevSuggestionUrl)
                          ? { ...v, featuredImageUrl: finalUrl }
                          : v
                      );
                      if (asNew) {
                        const newUploads = [...(localDraft.uploadedImages || [])];
                        newUploads.push({
                          id: imageId,
                          url: finalUrl,
                          name: seoFileName,
                          alt: imgMeta.alt,
                          caption: imgMeta.caption,
                          description: imgMeta.description,
                          tags: imgMeta.tags,
                          seoFileName,
                          optimized: opt.wasOptimized,
                          originalSizeKB: opt.originalSizeKB,
                          optimizedSizeKB: opt.optimizedSizeKB,
                          mimeType: opt.mimeType,
                        });
                        nextDraft = { ...localDraft, versions: updatedVersions, uploadedImages: newUploads };
                      } else {
                        const newSuggestions = [...(localDraft.imageSuggestions || [])];
                        newSuggestions[brandingImageIndex] = { ...newSuggestions[brandingImageIndex], url: finalUrl };
                        nextDraft = { ...localDraft, versions: updatedVersions, imageSuggestions: newSuggestions };
                      }
                    } else if (brandingCustomImage) {
                      const prevCustomUrl = brandingCustomImage.url;
                      const updatedVersions = (localDraft.versions || []).map((v) =>
                        v.id === activeVersionId && (!v.featuredImageUrl || v.featuredImageUrl === prevCustomUrl)
                          ? { ...v, featuredImageUrl: finalUrl }
                          : v
                      );
                      if (asNew) {
                        const newUploads = [...(localDraft.uploadedImages || [])];
                        newUploads.push({
                          ...brandingCustomImage,
                          id: imageId,
                          url: finalUrl,
                          name: seoFileName,
                          alt: imgMeta.alt,
                          caption: imgMeta.caption,
                          description: imgMeta.description,
                          tags: imgMeta.tags,
                          seoFileName,
                          optimized: opt.wasOptimized,
                          originalSizeKB: opt.originalSizeKB,
                          optimizedSizeKB: opt.optimizedSizeKB,
                          mimeType: opt.mimeType,
                        });
                        nextDraft = { ...localDraft, versions: updatedVersions, uploadedImages: newUploads };
                      } else {
                        const newUploads = [...(localDraft.uploadedImages || [])];
                        const index = newUploads.findIndex(img => img.id === brandingCustomImage.id);
                        if (index !== -1) {
                          newUploads[index] = {
                            ...newUploads[index],
                            url: finalUrl,
                            alt: newUploads[index].alt || imgMeta.alt,
                            caption: newUploads[index].caption || imgMeta.caption,
                            description: newUploads[index].description || imgMeta.description,
                            tags: newUploads[index].tags?.length ? newUploads[index].tags : imgMeta.tags,
                            optimized: opt.wasOptimized,
                            optimizedSizeKB: opt.optimizedSizeKB,
                          };
                          nextDraft = { ...localDraft, versions: updatedVersions, uploadedImages: newUploads };
                        }
                      }
                    }
                    if (nextDraft) {
                      setLocalDraft(nextDraft);
                      onSave(nextDraft);
                    }
                  } catch (err) {
                    console.error("Failed to upload branded image:", err);
                  } finally {
                    setBrandingImageIndex(null);
                    setBrandingCustomImage(null);
                  }
                }}
              />
            </div>
            <div className="p-6 bg-background border-t border-border flex justify-end shrink-0">
              <button 
                onClick={() => { setBrandingImageIndex(null); setBrandingCustomImage(null); }}
                className="bg-primary text-white px-8 py-2 rounded-xl font-bold hover:bg-primary-hover transition-all"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Image Metadata Modal */}
      {editingImageMetadata && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-primary/60 backdrop-blur-sm">
          <div className="bg-card rounded-3xl shadow-2xl border border-border p-8 max-w-md w-full animate-in fade-in zoom-in duration-200 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-xl font-bold text-foreground">Image SEO &amp; Tag Details</h2>
                {(editingImageMetadata.optimizedSizeKB || editingImageMetadata.seoFileName) && (
                  <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                    {editingImageMetadata.seoFileName ? `${editingImageMetadata.seoFileName}` : ""}
                    {editingImageMetadata.originalSizeKB && editingImageMetadata.optimizedSizeKB
                      ? ` · ${editingImageMetadata.originalSizeKB} KB → ${editingImageMetadata.optimizedSizeKB} KB`
                      : ""}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={async () => {
                    setIsGeneratingImageMetadata(true);
                    try {
                      const metadata = await generateAutoImageMetadata(
                        {
                          fileName: editingImageMetadata.seoFileName,
                          articleTitle: activeVersion.title,
                          seoKeywords: activeVersion.seoKeywords,
                        },
                        settings.apiOptimizationSettings
                      );
                      setEditingImageMetadata({
                        ...editingImageMetadata,
                        alt: metadata.alt,
                        caption: metadata.caption,
                        description: metadata.description,
                        tagsText: (metadata.tags || []).join(", "),
                      });
                    } catch (err) {
                      console.error("Failed to generate AI metadata", err);
                    } finally {
                      setIsGeneratingImageMetadata(false);
                    }
                  }}
                  disabled={isGeneratingImageMetadata}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 rounded-lg text-[10px] font-bold hover:bg-emerald-500/25 transition-all disabled:opacity-50 whitespace-nowrap"
                >
                  {isGeneratingImageMetadata ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                  AI Refresh
                </button>
                <button onClick={() => setEditingImageMetadata(null)} className="p-2 hover:bg-muted rounded-full transition-colors">
                  <X className="w-5 h-5 text-muted-foreground" />
                </button>
              </div>
            </div>
            
            <div className="aspect-video w-full mb-5 rounded-2xl overflow-hidden border border-border">
              <img src={editingImageMetadata.url} alt={editingImageMetadata.alt || "Preview"} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
            </div>

            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Alt Text</label>
                <input 
                  type="text" 
                  value={editingImageMetadata.alt} 
                  onChange={(e) => setEditingImageMetadata({...editingImageMetadata, alt: e.target.value})}
                  placeholder="Describe the image for SEO and accessibility"
                  className="w-full px-4 py-2.5 bg-muted border border-border rounded-xl text-sm focus:ring-2 focus:ring-primary/20 outline-none transition-all"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Caption</label>
                <input 
                  type="text" 
                  value={editingImageMetadata.caption} 
                  onChange={(e) => setEditingImageMetadata({...editingImageMetadata, caption: e.target.value})}
                  placeholder="Visible text below the image"
                  className="w-full px-4 py-2.5 bg-muted border border-border rounded-xl text-sm focus:ring-2 focus:ring-primary/20 outline-none transition-all"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Image Tags (Comma-Separated)</label>
                <input 
                  type="text" 
                  value={editingImageMetadata.tagsText} 
                  onChange={(e) => setEditingImageMetadata({...editingImageMetadata, tagsText: e.target.value})}
                  placeholder="e.g. kenya cbc, tsc updates, classroom guide"
                  className="w-full px-4 py-2.5 bg-muted border border-border rounded-xl text-sm focus:ring-2 focus:ring-primary/20 outline-none transition-all"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Description</label>
                <textarea 
                  value={editingImageMetadata.description} 
                  onChange={(e) => setEditingImageMetadata({...editingImageMetadata, description: e.target.value})}
                  placeholder="SEO media description"
                  rows={3}
                  className="w-full px-4 py-2.5 bg-muted border border-border rounded-xl text-sm focus:ring-2 focus:ring-primary/20 outline-none transition-all resize-none"
                />
              </div>
            </div>

            <div className="flex gap-3 mt-6">
              <button
                onClick={() => setEditingImageMetadata(null)}
                className="flex-1 px-6 py-3 bg-muted hover:bg-muted-hover text-muted-foreground rounded-xl font-bold transition-all"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  const parsedTags = editingImageMetadata.tagsText
                    .split(",")
                    .map((t) => t.trim())
                    .filter(Boolean);
                  const newImages = localDraft.uploadedImages.map(img => 
                    img.id === editingImageMetadata.id 
                      ? {
                          ...img,
                          alt: editingImageMetadata.alt,
                          caption: editingImageMetadata.caption,
                          description: editingImageMetadata.description,
                          tags: parsedTags,
                        } 
                      : img
                  );
                  const updatedDraft = { ...localDraft, uploadedImages: newImages };
                  setLocalDraft(updatedDraft);
                  onSave(updatedDraft);
                  setEditingImageMetadata(null);
                }}
                className="flex-1 px-6 py-3 bg-primary hover:bg-primary-hover text-white rounded-xl font-bold transition-all shadow-lg shadow-primary/20"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
      <PublisherManagerModal
        isOpen={isPublisherModalOpen}
        onClose={() => setIsPublisherModalOpen(false)}
        publishers={publishers}
        selectedPublisherId={publisherId}
        onSelectPublisher={(id) => {
          const pub = resolvePublisherById(id, publishers);
          setPublisherId(pub.id);
          saveSelectedPublisherId(pub.id);
          updateActiveVersion({
            publisherId: pub.id,
            publisherName: pub.display_name,
          });
        }}
        onSavePublishers={(updated) => {
          setPublishers(updated);
          if (onSaveSettings) {
            onSaveSettings({ ...settings, publishers: updated });
          }
        }}
        sites={settings.sites}
      />
    </div>
  );
}
