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
  Layout
} from "lucide-react";
import { ArticleDraft, WPSettings, ArticleVersion } from "../types";
import { auth, storage } from "../lib/firebase";
import { ref, uploadBytes, uploadString, getDownloadURL, deleteObject } from "firebase/storage";
import { generateArticleVariation, generateImage, generateContentRepurposing, generateSEOAnalysis, generateInternalLinkSuggestions, tweakSEOTitle, generateImageMetadataAI } from "../lib/gemini";
import { analyzeSEO } from "../lib/seoUtils";
import SEOSuite from "./SEOSuite";
import InternalLinker from "./InternalLinker";
import ImageBranding from "./ImageBranding";
import { Persona } from "../types";
import { optimizeImage, optimizeBase64Image } from "../lib/imageUtils";

export default function ArticleEditor({
  draft,
  allDrafts,
  settings,
  onSave,
  onClose,
  isSuperAdmin = false,
  allowedSiteIds = [],
  personas = [],
}: {
  draft: ArticleDraft;
  allDrafts: ArticleDraft[];
  settings: WPSettings;
  onSave: (d: ArticleDraft) => void;
  onClose: () => void;
  isSuperAdmin?: boolean;
  allowedSiteIds?: string[];
  personas?: Persona[];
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
  const [publishStatus, setPublishStatus] = useState<"publish" | "draft" | "scheduled">(
    activeVersion?.status === "published" ? "publish" : (activeVersion?.status === "scheduled" ? "scheduled" : "draft"),
  );
  const [scheduledAt, setScheduledAt] = useState<string>(
    activeVersion?.scheduledAt ? new Date(activeVersion?.scheduledAt).toISOString().slice(0, 16) : ""
  );
  const [personaId, setPersonaId] = useState<string>(activeVersion?.personaId || "");
  const [targetSiteId, setTargetSiteId] = useState<string>(activeVersion?.targetSiteId || "");
  const [editingImageMetadata, setEditingImageMetadata] = useState<{ id: string; url: string; alt: string; caption: string; description: string } | null>(null);

  useEffect(() => {
    setPublishStatus(activeVersion?.status === "published" ? "publish" : (activeVersion?.status === "scheduled" ? "scheduled" : "draft"));
    setScheduledAt(activeVersion?.scheduledAt ? new Date(activeVersion?.scheduledAt).toISOString().slice(0, 16) : "");
    setPersonaId(activeVersion?.personaId || "");
    setTargetSiteId(activeVersion?.targetSiteId || "");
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

  const [publishError, setPublishError] = useState("");
  const [seoAnalysis, setSeoAnalysis] = useState<any>(null);

  const onSaveRef = useRef(onSave);
  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  useEffect(() => {
    const analysis = analyzeSEO(activeVersion.title, activeVersion.content, activeVersion.seoKeywords || []);
    setSeoAnalysis(analysis);
  }, [activeVersion.title, activeVersion.content, activeVersion.seoKeywords]);

  const handleSave = () => {
    const finalStatus = (publishStatus === "publish" ? "published" : (publishStatus === "scheduled" ? "scheduled" : "draft")) as "draft" | "published" | "scheduled";
    const updatedVersions = localDraft.versions.map((v) => {
      if (v.id === activeVersionId) {
        return {
          ...v,
          status: finalStatus,
          scheduledAt: scheduledAt ? new Date(scheduledAt).getTime() : null,
          personaId: personaId || null,
          targetSiteId: targetSiteId || null,
        };
      }
      return v;
    });
    onSaveRef.current({ 
      ...localDraft, 
      status: finalStatus,
      targetSiteId: targetSiteId || null,
      versions: updatedVersions 
    });
  };

  // Aggressive Auto-Save Debouncing (30 seconds)
  useEffect(() => {
    const timeoutId = setTimeout(() => {
      if (localDraft !== draft) {
        handleSave();
      }
    }, 30000); // 30 seconds

    return () => clearTimeout(timeoutId);
  }, [localDraft, draft, activeVersionId, publishStatus, scheduledAt, personaId, targetSiteId]);

  const updateActiveVersion = (updates: Partial<ArticleVersion>) => {
    const newVersions = (localDraft.versions || []).map((v) =>
      v.id === activeVersionId ? { ...v, ...updates } : v
    );
    setLocalDraft({ ...localDraft, versions: newVersions });
  };

  const handleImageUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const siteIdToUse = activeVersion.targetSiteId || settings.sites?.[0]?.id;
    const targetSite = settings.sites?.find(s => s.id === siteIdToUse);
    if (!targetSite) {
      setPublishError("Please add and select a WordPress site in Settings to upload images directly to it.");
      return;
    }

    setIsUploading(true);
    setPublishError(""); // Clear previous errors
    const newUploadedImages = [...(localDraft.uploadedImages || [])];

    for (let i = 0; i < files.length; i++) {
      setUploadProgress(Math.round(((i + 1) / files.length) * 100));
      const file = files[i];
      if (file.size > 5 * 1024 * 1024) {
        setPublishError(`File "${file.name}" exceeds the 5MB limit and was skipped.`);
        continue;
      }

      try {
        const imageId = typeof crypto.randomUUID === 'function' 
          ? crypto.randomUUID() 
          : Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
          
        let optimizedFile = file;
        let base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.readAsDataURL(file);
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = (error) => reject(error);
        });
        
        if (settings.imageOptimization?.enabled) {
            const result = await optimizeImage(file, settings.imageOptimization);
            optimizedFile = result.file;
            base64 = result.base64;
        }

        let res;
        try {
          res = await fetch("/api/wp-upload", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              wpUrl: targetSite.wpUrl,
              username: targetSite.username,
              password: targetSite.appPassword,
              fileData: base64,
              fileName: optimizedFile.name,
              mimeType: optimizedFile.type,
              alt_text: activeVersion.title || "Untitled Image",
              caption: activeVersion.title || "Untitled Image",
              description: activeVersion.title || "Untitled Image"
            })
          });
        } catch (fetchErr: any) {
          console.error("Fetch error:", fetchErr);
          throw new Error("Network error while uploading. The image might be too large.");
        }
        
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to upload to WordPress");
        
        newUploadedImages.push({
          id: imageId,
          url: data.url,
          name: optimizedFile.name
        });
      } catch (error: any) {
        console.error("Error uploading image:", error);
        const errorMessage = error instanceof Error ? error.message : (typeof error === 'string' ? error : JSON.stringify(error));
        setPublishError(`Failed to upload "${file.name}": ${errorMessage || "Unknown error"}.`);
      }
    }

    const updatedDraft = { ...localDraft, uploadedImages: newUploadedImages };
    setLocalDraft(updatedDraft);
    setIsUploading(false);
    
    // Auto-save the draft with the new images
    onSave(updatedDraft);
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

    setLocalDraft({
      ...localDraft,
      uploadedImages: (localDraft.uploadedImages || []).filter(img => img.id !== id)
    });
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
      
      const newVersion: ArticleVersion = {
        id: crypto.randomUUID(),
        draftId: localDraft.id,
        userId: auth.currentUser?.uid || "",
        versionNumber: (localDraft.versions || []).length + 1,
        ...variation,
        createdAt: Date.now(),
        status: "draft",
        personaId: activeVersion.personaId,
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

  const handleGenerateImage = async (index: number) => {
    const suggestion = (localDraft.imageSuggestions || [])[index];
    if (!suggestion || !suggestion.prompt) return;

    const siteIdToUse = activeVersion.targetSiteId || settings.sites?.[0]?.id;
    const targetSite = settings.sites?.find(s => s.id === siteIdToUse);

    setGeneratingImageIndex(index);
    try {
      const base64Url = await generateImage(suggestion.prompt);
      const imageId = crypto.randomUUID();
      
      let finalUrl = "";

      if (targetSite) {
        const { base64: optimizedBase64, mimeType } = await optimizeBase64Image(base64Url, settings.imageOptimization);
        
        let res;
        try {
          res = await fetch("/api/wp-upload", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              wpUrl: targetSite.wpUrl,
              username: targetSite.username,
              password: targetSite.appPassword,
              fileData: optimizedBase64,
              fileName: `ai_${imageId}.png`,
              mimeType: mimeType,
              alt_text: activeVersion.title || "Untitled Image",
              caption: activeVersion.title || "Untitled Image",
              description: activeVersion.title || "Untitled Image"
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
        const storageRef = ref(storage, `images/${auth.currentUser?.uid || 'anonymous'}/${localDraft.id}/ai_${imageId}.png`);
        const uploadPromise = uploadString(storageRef, base64Url, 'data_url');
        let timeoutId: NodeJS.Timeout;
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error("Upload timed out. Please check your connection or Firebase Storage quota.")), 120000);
        });
        await Promise.race([uploadPromise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
        finalUrl = await getDownloadURL(storageRef);
      }

      const newSuggestions = [...(localDraft.imageSuggestions || [])];
      newSuggestions[index] = { ...suggestion, url: finalUrl };
      setLocalDraft({ ...localDraft, imageSuggestions: newSuggestions });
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

  const handlePublish = async () => {
    const siteIdToUse = targetSiteId || activeVersion.targetSiteId;
    const targetSite = (settings.sites || []).find((s) => s.id === siteIdToUse);
    if (!targetSite) {
      setPublishError("Please select a target WordPress site.");
      return;
    }

    setIsPublishing(true);
    setPublishError("");

    const featuredImageUrl = activeVersion.featuredImageUrl || getFirstImageUrl(activeVersion.content);
    console.log("Publishing with Featured Image URL:", featuredImageUrl ? featuredImageUrl.substring(0, 50) + "..." : "None");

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
            content: activeVersion.content,
            excerpt: activeVersion.excerpt,
            status: publishStatus === "draft" ? "draft" : "publish",
            tags: activeVersion.tags,
            categories: activeVersion.categories,
            wpPostId: activeVersion.wpPostId,
            featuredImageUrl,
            scheduledAt: publishStatus === "scheduled" ? (scheduledAt ? new Date(scheduledAt).getTime() : null) : null,
            socialMedia: shareToSocial ? settings.socialMedia : undefined,
            socialMediaSnippets: activeVersion.socialMediaSnippets,
          }),
        });
      } catch (fetchErr: any) {
        console.error("Fetch error:", fetchErr);
        throw new Error("Network error while publishing. The content or image might be too large.");
      }

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to publish");
      }

      const isScheduled = Boolean(publishStatus === "scheduled" && scheduledAt);
      const finalStatus = isScheduled ? "scheduled" : (publishStatus === "draft" ? "draft" : "published");

      const updatedVersion: ArticleVersion = {
        ...activeVersion,
        status: finalStatus as ArticleVersion["status"],
        publishedUrl: data.postUrl,
        wpPostId: data.wpPostId,
        targetSiteId: siteIdToUse,
        personaId: personaId || null,
        scheduledAt: isScheduled ? new Date(scheduledAt).getTime() : null,
      };

      const updatedVersions = (localDraft.versions || []).map((v) =>
        v.id === activeVersionId ? updatedVersion : v
      );

      const updatedDraft = {
        ...localDraft,
        status: finalStatus as ArticleDraft["status"],
        publishedUrl: data.postUrl,
        wpPostId: data.wpPostId,
        targetSiteId: siteIdToUse,
        versions: updatedVersions,
      };
      
      setLocalDraft(updatedDraft);
      onSave(updatedDraft);
    } catch (err: any) {
      setPublishError(err.message || "An error occurred while publishing.");
    } finally {
      setIsPublishing(false);
    }
  };
  
  const handleSync = async () => {
    const siteIdToUse = activeVersion.targetSiteId;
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
                onClick={onClose}
                className="p-2 hover:bg-muted rounded-full transition-colors text-muted-foreground"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div className="hidden sm:block">
                <h2 className="font-black text-foreground text-sm uppercase tracking-widest">Review & Optimize</h2>
                <p className="text-[10px] text-muted-foreground font-bold uppercase tracking-tighter">
                  {activeVersion?.status === "published" ? "Published" : (activeVersion?.status === "scheduled" ? "Scheduled" : "Drafting")} •{" "}
                  Version {activeVersion.versionNumber}
                  {activeVersion.targetSiteId && (
                    <> • {(settings.sites || []).find(s => s.id === activeVersion.targetSiteId)?.name || (settings.sites || []).find(s => s.id === activeVersion.targetSiteId)?.wpUrl.replace(/^https?:\/\//, '').replace(/\/$/, '') || "Unknown Site"}</>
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
                className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg text-xs font-bold transition-all shrink-0"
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
            {activeVersion.wpPostId && (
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
            {activeVersion.wpPostId && (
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
              disabled={isPublishing || !activeVersion.targetSiteId}
              className="flex items-center gap-1.5 px-6 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-black uppercase tracking-widest transition-all disabled:opacity-50 shadow-lg shadow-primary/20 shrink-0"
            >
              {isPublishing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              {activeVersion.wpPostId 
                ? "Update WP Post" 
                : (publishStatus === "publish" ? (scheduledAt ? "Schedule" : "Publish") : "Save to WP")
              }
            </button>
          </div>
        </div>

        <div className="px-4 py-2 bg-background border-t border-border flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={activeVersion.targetSiteId || targetSiteId || filteredSites[0]?.id || ""}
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
          </div>
          <button
            onClick={handleGenerateVariation}
            disabled={isGeneratingVariation || isPublishing}
            className="flex items-center gap-1.5 px-3 py-1 bg-card border border-border text-muted-foreground rounded-md text-[10px] font-bold hover:bg-background transition-all disabled:opacity-50 shrink-0"
          >
            {isGeneratingVariation ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <RefreshCw className="w-3 h-3" />
            )}
            Variation
          </button>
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
                  <button onClick={() => setPublishError("")} className="p-1 hover:opacity-70 transition-opacity" title="Dismiss">
                    <X className="w-4 h-4" />
                  </button>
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
                    <div className="mt-3 p-4 bg-emerald-50 rounded-xl border border-emerald-100 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider">Suggested SEO Titles</span>
                        <button onClick={() => setSuggestedTitles([])} className="text-emerald-400 hover:text-emerald-600">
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
                            className="w-full text-left p-2 bg-card border border-emerald-200 rounded-lg text-xs text-muted-foreground hover:border-emerald-400 hover:shadow-sm transition-all"
                          >
                            {title}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-[10px] font-black text-foreground uppercase tracking-widest mb-2">
                    SEO Excerpt
                  </label>
                  <textarea
                    className="w-full px-4 py-3 bg-muted/30 border border-border rounded-xl focus:bg-card focus:ring-4 focus:ring-primary/10 focus:border-primary outline-none transition-all text-foreground font-semibold text-sm leading-relaxed h-24 resize-none hover:bg-muted/50"
                    value={activeVersion.excerpt}
                    onChange={(e) => updateActiveVersion({ excerpt: e.target.value })}
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-black text-foreground uppercase tracking-widest mb-2 flex justify-between">
                    Article Content (HTML)
                    <button 
                      onClick={() => {
                        const title = activeVersion.title;
                        const content = activeVersion.content;
                        if (content.startsWith(title)) {
                          updateActiveVersion({ content: content.replace(title, "").trim() });
                        }
                      }}
                      className="text-primary hover:text-primary-hover font-black"
                    >
                      Clean Title
                    </button>
                  </label>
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
                          
                          const siteIdToUse = activeVersion.targetSiteId || settings.sites?.[0]?.id;
                          const targetSite = settings.sites?.find(s => s.id === siteIdToUse);
                          
                          if (!targetSite) {
                            setPublishError("Please select a WordPress site to paste images.");
                            return;
                          }
                          
                          setIsUploading(true);
                          try {
                            const { file: optimizedFile, base64 } = await optimizeImage(file, settings.imageOptimization);

                            let res;
                            try {
                              res = await fetch("/api/wp-upload", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  wpUrl: targetSite.wpUrl,
                                  username: targetSite.username,
                                  password: targetSite.appPassword,
                                  fileData: base64,
                                  fileName: `pasted_${Date.now()}.${optimizedFile.name.split('.').pop()}`,
                                  mimeType: optimizedFile.type,
                                  alt_text: activeVersion.title || "Untitled Image",
                                  caption: activeVersion.title || "Untitled Image",
                                  description: activeVersion.title || "Untitled Image"
                                })
                              });
                            } catch (fetchErr: any) {
                              console.error("Fetch error:", fetchErr);
                              throw new Error("Network error while uploading. The image might be too large.");
                            }
                            
                            const data = await res.json();
                            if (!res.ok) throw new Error(data.error || "Failed to upload pasted image");
                            
                            const textarea = contentRef.current;
                            if (textarea) {
                              const start = textarea.selectionStart;
                              const end = textarea.selectionEnd;
                              const text = activeVersion.content;
                              const imgHtml = `<figure style="text-align: center;"><img src="${data.url}" alt="Pasted Image" class="wp-image-pasted" referrerPolicy="no-referrer" /></figure>`;
                              const newContent = text.substring(0, start) + imgHtml + text.substring(end);
                              updateActiveVersion({ content: newContent });
                              
                              setTimeout(() => {
                                textarea.focus();
                                textarea.setSelectionRange(start + imgHtml.length, start + imgHtml.length);
                              }, 0);
                            }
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
                    <span className="text-[10px] font-bold text-primary-foreground/70 uppercase ml-2">
                      Live Preview (Editable)
                    </span>
                  </div>
                </div>
                <div className="p-12 max-w-4xl mx-auto journalist-content">
                  {activeVersion.featuredImageUrl && (
                    <img 
                      src={activeVersion.featuredImageUrl} 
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
                    dangerouslySetInnerHTML={{ __html: activeVersion.title }}
                  />
                  <div 
                    className="leading-relaxed space-y-6 outline-none"
                    contentEditable
                    suppressContentEditableWarning={true}
                    onBlur={(e) => updateActiveVersion({ content: e.currentTarget.innerHTML })}
                    dangerouslySetInnerHTML={{ __html: activeVersion.content.replace(/<img(?![^>]*referrerPolicy)/g, '<img referrerPolicy="no-referrer"') }} 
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
                      <div className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold ${v.id === activeVersionId ? "bg-info text-white" : "bg-muted text-primary-foreground/70"}`}>
                        {v.versionNumber}
                      </div>
                      <div className="text-left">
                        <div className="text-xs font-bold flex items-center gap-2">
                          Version {v.versionNumber}
                          {v?.status === "published" && (
                            <span className="text-[8px] font-bold text-emerald-600 bg-emerald-50 px-1 rounded uppercase">Live</span>
                          )}
                          {v?.status === "scheduled" && (
                            <span className="text-[8px] font-bold text-info bg-info/10 px-1 rounded uppercase">Scheduled</span>
                          )}
                        </div>
                        <div className="text-[10px] opacity-60 flex flex-col">
                          <span>{new Date(v.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                          {v.targetSiteId && (
                            <span className="text-info font-medium truncate max-w-[120px]">
                              {(settings.sites || []).find(s => s.id === v.targetSiteId)?.name || (settings.sites || []).find(s => s.id === v.targetSiteId)?.wpUrl.replace(/^https?:\/\//, '').replace(/\/$/, '') || "Unknown Site"}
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
              <h3 className="text-sm font-bold text-foreground mb-4 flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-info" /> Featured Image
              </h3>
              {activeVersion.featuredImageUrl || getFirstImageUrl(activeVersion.content) ? (
                <div className="relative group aspect-video">
                  <img 
                    src={activeVersion.featuredImageUrl || getFirstImageUrl(activeVersion.content) || ""} 
                    alt="Featured" 
                    className="w-full h-full object-cover rounded-xl border border-border"
                    referrerPolicy="no-referrer"
                  />
                  <div className="absolute top-2 right-2">
                    <span className="px-2 py-1 bg-info text-white text-[10px] font-bold rounded shadow-lg">
                      {activeVersion.featuredImageUrl ? "Selected" : "Auto-picked"}
                    </span>
                  </div>
                  {activeVersion.featuredImageUrl && (
                    <button 
                      onClick={() => updateActiveVersion({ featuredImageUrl: null })}
                      className="absolute bottom-2 right-2 p-1.5 bg-card text-muted-foreground rounded-lg shadow-lg hover:text-destructive transition-all"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ) : (
                <div className="text-center py-8 border-2 border-dashed border-border rounded-2xl text-primary-foreground/70 text-xs italic">
                  No featured image set. Will pick first image from content.
                </div>
              )}
            </div>

            {/* Analysis Scores */}
            <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
              <h3 className="text-sm font-bold text-foreground mb-4 flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-emerald-500" /> Content
                Analysis
              </h3>
              <div className="grid grid-cols-3 gap-4">
                <div className="text-center">
                  <div className={`text-2xl font-bold ${getScoreColor(activeVersion.scores?.seo || 0)}`}>
                    {activeVersion.scores?.seo || 0}%
                  </div>
                  <div className="text-[10px] font-bold text-primary-foreground/70 uppercase">SEO</div>
                </div>
                <div className="text-center">
                  <div className={`text-2xl font-bold ${getScoreColor(activeVersion.scores?.plagiarism || 0)}`}>
                    {activeVersion.scores?.plagiarism || 0}%
                  </div>
                  <div className="text-[10px] font-bold text-primary-foreground/70 uppercase">Unique</div>
                </div>
                <div className="text-center">
                  <div className={`text-2xl font-bold ${getScoreColor(activeVersion.scores?.aiSearch || 0)}`}>
                    {activeVersion.scores?.aiSearch || 0}%
                  </div>
                  <div className="text-[10px] font-bold text-primary-foreground/70 uppercase">AI Search</div>
                </div>
              </div>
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
                  <div className="text-center py-6 text-primary-foreground/70 text-xs italic">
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
                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-2 rounded-lg p-4">
                          <input type="number" placeholder="Width" value={imageConfig.width} onChange={(e) => setImageConfig({...imageConfig, width: parseInt(e.target.value)})} className="w-full text-xs p-1 rounded" />
                          <input type="number" placeholder="Height" value={imageConfig.height} onChange={(e) => setImageConfig({...imageConfig, height: parseInt(e.target.value)})} className="w-full text-xs p-1 rounded" />
                          <input type="text" placeholder="Caption" value={imageConfig.caption} onChange={(e) => setImageConfig({...imageConfig, caption: e.target.value})} className="w-full text-xs p-1 rounded" />
                          <select value={imageConfig.align} onChange={(e) => setImageConfig({...imageConfig, align: e.target.value as any})} className="w-full text-xs p-1 rounded">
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
                      <div className="text-[10px] font-mono bg-card p-2 rounded border border-border text-primary-foreground/70 break-words relative group">
                        <span className="block opacity-60">Prompt:</span>
                        {img.prompt}
                        <button 
                          onClick={() => navigator.clipboard.writeText(img.prompt || "")}
                          className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 p-1 hover:bg-muted rounded transition-all"
                          title="Copy Prompt"
                        >
                          <Save className="w-3 h-3" />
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
                <label className="cursor-pointer bg-emerald-50 hover:bg-emerald-100 text-emerald-600 px-3 py-1.5 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1">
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
                      const targetSite = (settings.sites || []).find((s) => s.id === activeVersion.targetSiteId);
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
                <div className="flex items-center gap-2 text-[10px] text-primary-foreground/70 mb-3 animate-pulse">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Uploading... {uploadProgress}%
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                {localDraft.uploadedImages?.length === 0 && !isUploading && (
                  <div className="col-span-2 text-center py-6 text-primary-foreground/70 text-xs italic border border-dashed border-border rounded-xl">
                    No custom images uploaded.
                  </div>
                )}
                {localDraft.uploadedImages?.map((img) => (
                  <div key={img.id} className="relative group aspect-square">
                    <img 
                      src={img.url} 
                      alt={img.name} 
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover rounded-xl border border-border shadow-sm"
                    />
                    <div className="absolute inset-0 bg-black/80 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-2 rounded-xl p-3">
                      <button 
                        onClick={() => setBrandingCustomImage(img)}
                        className="px-3 py-1.5 bg-emerald-600 text-white text-[10px] font-bold rounded-lg shadow-lg w-full flex items-center justify-center gap-1.5"
                      >
                        <Layout className="w-3 h-3" />
                        Brand
                      </button>
                      <button 
                        onClick={() => setEditingImageMetadata({ id: img.id, url: img.url, alt: img.alt || "", caption: img.caption || "", description: img.description || "" })}
                        className="px-3 py-1.5 bg-primary text-white text-[10px] font-bold rounded-lg shadow-lg w-full flex items-center justify-center gap-1.5"
                      >
                        <Edit3 className="w-3 h-3" />
                        Edit Details
                      </button>
                      <button 
                        onClick={() => {
                          const textarea = contentRef.current;
                          if (textarea) {
                            const start = textarea.selectionStart;
                            const end = textarea.selectionEnd;
                            const text = activeVersion.content;
                            const imgHtml = `<figure style="text-align: center;"><img src="${img.url}" alt="${img.alt || img.name}" width="600" height="400" class="wp-image-custom" referrerPolicy="no-referrer" /><figcaption>${img.caption || ""}</figcaption></figure>`;
                            const newContent = text.substring(0, start) + imgHtml + text.substring(end);
                            updateActiveVersion({ content: newContent });
                            textarea.focus();
                          }
                        }}
                        className="px-3 py-1.5 bg-card text-foreground text-[10px] font-bold rounded-lg shadow-lg w-full flex items-center justify-center gap-1.5"
                      >
                        <Plus className="w-3 h-3" />
                        Insert
                      </button>
                      <div className="flex gap-2 w-full">
                        <button 
                          onClick={() => updateActiveVersion({ featuredImageUrl: img.url })}
                          className="flex-1 px-3 py-1.5 bg-info text-white text-[10px] font-bold rounded-lg shadow-lg flex items-center justify-center gap-1.5"
                        >
                          <Layout className="w-3 h-3" />
                          Featured
                        </button>
                        <button 
                          onClick={() => removeUploadedImage(img.id)}
                          className="p-1.5 bg-destructive text-white rounded-lg shadow-lg hover:bg-destructive/90 transition-colors"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* SEO Suite */}
            <SEOSuite 
              title={activeVersion.title} 
              content={activeVersion.content} 
              optimization={settings.apiOptimizationSettings}
              activeVersion={activeVersion}
            />

            {/* SEO Analysis Display */}
            {seoAnalysis && (
              <div className="p-4 bg-card border border-border rounded-xl">
                <h3 className="font-semibold mb-2">SEO Analysis</h3>
                <p>Score: {seoAnalysis.score}/100</p>
                <ul className="list-disc pl-4">
                  {seoAnalysis.suggestions.map((s: string, i: number) => <li key={i}>{s}</li>)}
                </ul>
              </div>
            )}
            
            {/* Internal Linker */}
            <InternalLinker 
              article={{ title: activeVersion.title, content: activeVersion.content }} 
              allDrafts={allDrafts}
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
                    className="flex items-center justify-center gap-2 px-2 py-2 bg-pink-50 text-pink-700 rounded-lg text-xs font-bold hover:bg-pink-100 transition-all disabled:opacity-50"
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
                    {(activeVersion.repurposedContent?.[platform] || []).map((snippet: any, i: number) => (
                      <div key={i} className="p-3 bg-background rounded-xl border border-border text-xs">
                        <p className="text-muted-foreground">{snippet.content}</p>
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
              <button onClick={() => setIsMediaGalleryOpen(false)} className="text-primary-foreground/70 hover:text-muted-foreground">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 overflow-y-auto grid grid-cols-4 gap-4">
              {isFetchingMedia ? (
                <div className="col-span-4 text-center py-10 text-primary-foreground/70">Loading...</div>
              ) : (
                mediaItems.map((item: any) => (
                  <div key={item.id} className="relative group aspect-square">
                    <img
                      src={item.source_url}
                      alt={item.title.rendered}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover rounded-xl border border-border"
                    />
                    <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-2 rounded-xl p-2">
                      <button
                        onClick={() => {
                          const textarea = contentRef.current;
                          if (textarea) {
                            const start = textarea.selectionStart;
                            const end = textarea.selectionEnd;
                            const text = activeVersion.content;
                            const imgHtml = `<figure style="text-align: center;"><img src="${item.source_url}" alt="${item.title.rendered}" width="600" class="wp-image-gallery" referrerPolicy="no-referrer" /></figure>`;
                            const newContent = text.substring(0, start) + imgHtml + text.substring(end);
                            updateActiveVersion({ content: newContent });
                            textarea.focus();
                          }
                          setIsMediaGalleryOpen(false);
                        }}
                        className="px-3 py-1.5 bg-card text-foreground text-[10px] font-bold rounded shadow-lg w-full"
                      >
                        Insert
                      </button>
                    </div>
                  </div>
                ))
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
              <button onClick={() => { setBrandingImageIndex(null); setBrandingCustomImage(null); }} className="text-primary-foreground/70 hover:text-muted-foreground">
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
                    const siteIdToUse = activeVersion.targetSiteId || settings.sites?.[0]?.id;
                    const targetSite = settings.sites?.find(s => s.id === siteIdToUse);
                    let finalUrl = "";

                    if (targetSite) {
                      const { base64: optimizedBase64, mimeType } = await optimizeBase64Image(brandedUrl, settings.imageOptimization);
                      
                      let res;
                      try {
                        res = await fetch("/api/wp-upload", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            wpUrl: targetSite.wpUrl,
                            username: targetSite.username,
                            password: targetSite.appPassword,
                            fileData: optimizedBase64,
                            fileName: `branded_${imageId}.jpg`,
                            mimeType: mimeType,
                            alt_text: activeVersion.title || "Untitled Image",
                            caption: activeVersion.title || "Untitled Image",
                            description: activeVersion.title || "Untitled Image"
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
                      const storageRef = ref(storage, `images/${auth.currentUser?.uid || 'anonymous'}/${localDraft.id}/branded_${imageId}.jpg`);
                      await uploadString(storageRef, brandedUrl, 'data_url');
                      finalUrl = await getDownloadURL(storageRef);
                    }

                    if (brandingImageIndex !== null) {
                      if (asNew) {
                        // Add as a new suggestion or just add to uploads
                        const newUploads = [...(localDraft.uploadedImages || [])];
                        newUploads.push({
                          id: imageId,
                          url: finalUrl,
                          name: `Branded AI Image ${imageId.slice(0, 4)}`,
                        });
                        setLocalDraft({ ...localDraft, uploadedImages: newUploads });
                      } else {
                        const newSuggestions = [...(localDraft.imageSuggestions || [])];
                        newSuggestions[brandingImageIndex] = { ...newSuggestions[brandingImageIndex], url: finalUrl };
                        setLocalDraft({ ...localDraft, imageSuggestions: newSuggestions });
                      }
                    } else if (brandingCustomImage) {
                      if (asNew) {
                        const newUploads = [...(localDraft.uploadedImages || [])];
                        newUploads.push({
                          ...brandingCustomImage,
                          id: imageId,
                          url: finalUrl,
                          name: `Branded ${brandingCustomImage.name}`,
                        });
                        setLocalDraft({ ...localDraft, uploadedImages: newUploads });
                      } else {
                        const newUploads = [...(localDraft.uploadedImages || [])];
                        const index = newUploads.findIndex(img => img.id === brandingCustomImage.id);
                        if (index !== -1) {
                          newUploads[index] = { ...newUploads[index], url: finalUrl };
                          setLocalDraft({ ...localDraft, uploadedImages: newUploads });
                        }
                      }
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
          <div className="bg-card rounded-3xl shadow-2xl border border-border p-8 max-w-md w-full animate-in fade-in zoom-in duration-200">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold text-foreground">Edit Image Details</h2>
              <div className="flex items-center gap-2">
                <button
                  onClick={async () => {
                    setIsGeneratingImageMetadata(true);
                    try {
                      const metadata = await generateImageMetadataAI(editingImageMetadata.url, activeVersion.title);
                      setEditingImageMetadata({
                        ...editingImageMetadata,
                        alt: metadata.altText,
                        caption: metadata.caption,
                        description: metadata.description
                      });
                    } catch (err) {
                      console.error("Failed to generate AI metadata", err);
                    } finally {
                      setIsGeneratingImageMetadata(false);
                    }
                  }}
                  disabled={isGeneratingImageMetadata}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 text-emerald-700 rounded-lg text-[10px] font-bold hover:bg-emerald-100 transition-all disabled:opacity-50"
                >
                  {isGeneratingImageMetadata ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                  AI Generate
                </button>
                <button onClick={() => setEditingImageMetadata(null)} className="p-2 hover:bg-muted rounded-full transition-colors">
                  <X className="w-5 h-5 text-muted-foreground" />
                </button>
              </div>
            </div>
            
            <div className="aspect-video w-full mb-6 rounded-2xl overflow-hidden border border-border">
              <img src={editingImageMetadata.url} alt="Preview" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
            </div>

            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Alt Text</label>
                <input 
                  type="text" 
                  value={editingImageMetadata.alt} 
                  onChange={(e) => setEditingImageMetadata({...editingImageMetadata, alt: e.target.value})}
                  placeholder="Describe the image for SEO and accessibility"
                  className="w-full px-4 py-3 bg-muted border border-border rounded-xl text-sm focus:ring-2 focus:ring-primary/20 outline-none transition-all"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Caption</label>
                <input 
                  type="text" 
                  value={editingImageMetadata.caption} 
                  onChange={(e) => setEditingImageMetadata({...editingImageMetadata, caption: e.target.value})}
                  placeholder="Visible text below the image"
                  className="w-full px-4 py-3 bg-muted border border-border rounded-xl text-sm focus:ring-2 focus:ring-primary/20 outline-none transition-all"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Description</label>
                <textarea 
                  value={editingImageMetadata.description} 
                  onChange={(e) => setEditingImageMetadata({...editingImageMetadata, description: e.target.value})}
                  placeholder="Internal notes or extended description"
                  rows={3}
                  className="w-full px-4 py-3 bg-muted border border-border rounded-xl text-sm focus:ring-2 focus:ring-primary/20 outline-none transition-all resize-none"
                />
              </div>
            </div>

            <div className="flex gap-3 mt-8">
              <button
                onClick={() => setEditingImageMetadata(null)}
                className="flex-1 px-6 py-3 bg-muted hover:bg-muted-hover text-muted-foreground rounded-xl font-bold transition-all"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  const newImages = localDraft.uploadedImages.map(img => 
                    img.id === editingImageMetadata.id 
                      ? { ...img, alt: editingImageMetadata.alt, caption: editingImageMetadata.caption, description: editingImageMetadata.description } 
                      : img
                  );
                  setLocalDraft({ ...localDraft, uploadedImages: newImages });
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
    </div>
  );
}
