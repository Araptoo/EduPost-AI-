import { useState, useMemo, ChangeEvent } from "react";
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
  Plus
} from "lucide-react";
import { ArticleDraft, WPSettings, ArticleVersion } from "../types";
import { generateArticleVariation, generateImage, generateSocialMediaSnippets, generateSEOAnalysis, generateInternalLinkSuggestions } from "../lib/gemini";
import SEOSuite from "./SEOSuite";
import InternalLinker from "./InternalLinker";

export default function ArticleEditor({
  draft,
  allDrafts,
  settings,
  onSave,
  onClose,
}: {
  draft: ArticleDraft;
  allDrafts: ArticleDraft[];
  settings: WPSettings;
  onSave: (d: ArticleDraft) => void;
  onClose: () => void;
}) {
  const [localDraft, setLocalDraft] = useState(draft);
  const [activeVersionId, setActiveVersionId] = useState(draft.activeVersionId);
  const [viewMode, setViewMode] = useState<"edit" | "preview">("edit");
  const [isPublishing, setIsPublishing] = useState(false);
  const [isGeneratingVariation, setIsGeneratingVariation] = useState(false);
  const [isGeneratingSnippets, setIsGeneratingSnippets] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [generatingImageIndex, setGeneratingImageIndex] = useState<number | null>(
    null,
  );
  const [imageConfig, setImageConfig] = useState<{ width: number; height: number; caption: string; align: "left" | "center" | "right" }>({ width: 600, height: 400, caption: "", align: "center" });
  const [publishStatus, setPublishStatus] = useState<"publish" | "draft">(
    localDraft.status === "published" ? "publish" : "draft",
  );
  const [scheduledAt, setScheduledAt] = useState<string>(
    draft.scheduledAt ? new Date(draft.scheduledAt).toISOString().slice(0, 16) : ""
  );
  const [targetSiteId, setTargetSiteId] = useState(
    draft.targetSiteId || (settings.sites || [])[0]?.id || "",
  );
  const [publishError, setPublishError] = useState("");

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

  const updateActiveVersion = (updates: Partial<ArticleVersion>) => {
    const newVersions = (localDraft.versions || []).map((v) =>
      v.id === activeVersionId ? { ...v, ...updates } : v
    );
    setLocalDraft({ ...localDraft, versions: newVersions });
  };

  const handleSave = () => {
    onSave({ ...localDraft, targetSiteId, activeVersionId });
  };

  const handleImageUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setIsUploading(true);
    const newUploadedImages = [...(localDraft.uploadedImages || [])];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const reader = new FileReader();
      
      const promise = new Promise<void>((resolve) => {
        reader.onloadend = () => {
          newUploadedImages.push({
            id: crypto.randomUUID(),
            url: reader.result as string,
            name: file.name
          });
          resolve();
        };
      });
      
      reader.readAsDataURL(file);
      await promise;
    }

    setLocalDraft({ ...localDraft, uploadedImages: newUploadedImages });
    setIsUploading(false);
  };

  const removeUploadedImage = (id: string) => {
    setLocalDraft({
      ...localDraft,
      uploadedImages: (localDraft.uploadedImages || []).filter(img => img.id !== id)
    });
  };

  const handleGenerateVariation = async () => {
    setIsGeneratingVariation(true);
    try {
      const variation = await generateArticleVariation({
        title: activeVersion.title,
        content: activeVersion.content,
      }, settings.brandVoice);
      
      const newVersion: ArticleVersion = {
        id: crypto.randomUUID(),
        versionNumber: (localDraft.versions || []).length + 1,
        ...variation,
        createdAt: Date.now(),
      };

      const updatedDraft = {
        ...localDraft,
        versions: [...(localDraft.versions || []), newVersion],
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

  const handleGenerateSnippets = async () => {
    setIsGeneratingSnippets(true);
    try {
      const snippets = await generateSocialMediaSnippets({
        title: activeVersion.title,
        content: activeVersion.content,
      });
      setLocalDraft({ ...localDraft, socialMediaSnippets: snippets });
    } catch (err: any) {
      setPublishError("Failed to generate snippets: " + err.message);
    } finally {
      setIsGeneratingSnippets(false);
    }
  };

  const handleGenerateImage = async (index: number) => {
    const suggestion = (localDraft.imageSuggestions || [])[index];
    if (!suggestion || !suggestion.prompt) return;

    setGeneratingImageIndex(index);
    try {
      const imageUrl = await generateImage(suggestion.prompt);
      const newSuggestions = [...(localDraft.imageSuggestions || [])];
      newSuggestions[index] = { ...suggestion, url: imageUrl };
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

  const handlePublish = async () => {
    const targetSite = (settings.sites || []).find((s) => s.id === targetSiteId);
    if (!targetSite) {
      setPublishError("Please select a target WordPress site.");
      return;
    }

    setIsPublishing(true);
    setPublishError("");

    const featuredImageUrl = activeVersion.featuredImageUrl || getFirstImageUrl(activeVersion.content);
    console.log("Publishing with Featured Image URL:", featuredImageUrl ? featuredImageUrl.substring(0, 50) + "..." : "None");

    try {
      const res = await fetch("/api/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          wpUrl: targetSite.wpUrl,
          username: targetSite.username,
          password: targetSite.appPassword,
          title: activeVersion.title,
          content: activeVersion.content,
          excerpt: activeVersion.excerpt,
          status: publishStatus,
          tags: activeVersion.tags,
          categories: activeVersion.categories,
          wpPostId: localDraft.wpPostId,
          featuredImageUrl,
          scheduledAt: scheduledAt ? new Date(scheduledAt).getTime() : undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to publish");
      }

      const updatedDraft = {
        ...localDraft,
        targetSiteId,
        status: (publishStatus === "publish"
          ? "published"
          : "draft") as ArticleDraft["status"],
        publishedUrl: data.postUrl,
        wpPostId: data.wpPostId,
      };
      setLocalDraft(updatedDraft);
      onSave(updatedDraft);
    } catch (err: any) {
      setPublishError(err.message || "An error occurred while publishing.");
    } finally {
      setIsPublishing(false);
    }
  };

  const getScoreColor = (score: number) => {
    if (score >= 80) return "text-emerald-500";
    if (score >= 50) return "text-amber-500";
    return "text-red-500";
  };

  return (
    <div className="flex flex-col h-full bg-slate-50">
      <header className="bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between shrink-0 sticky top-0 z-10 shadow-sm">
        <div className="flex items-center gap-4">
          <button
            onClick={onClose}
            className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-500"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h2 className="font-bold text-slate-900">Review & Optimize</h2>
            <p className="text-xs text-slate-500">
              {localDraft.status === "published" ? "Published" : "Drafting"} •{" "}
              Version {activeVersion.versionNumber}
            </p>
          </div>
        </div>
        
        <div className="flex items-center gap-2 bg-slate-100 p-1 rounded-xl">
          <button
            onClick={() => setViewMode("edit")}
            className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${viewMode === "edit" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}
          >
            <Edit3 className="w-3.5 h-3.5" /> Edit
          </button>
          <button
            onClick={() => setViewMode("preview")}
            className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${viewMode === "preview" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}
          >
            <Eye className="w-3.5 h-3.5" /> Preview
          </button>
        </div>

        <div className="flex items-center gap-3">
          {localDraft.status === "published" && localDraft.publishedUrl && (
            <a
              href={localDraft.publishedUrl}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2 px-4 py-2 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg text-sm font-bold transition-all"
            >
              <ExternalLink className="w-4 h-4" /> View Live
            </a>
          )}
          <div className="flex items-center gap-2 bg-slate-100 p-1 rounded-lg border border-slate-200">
            <select
              value={targetSiteId}
              onChange={(e) => setTargetSiteId(e.target.value)}
              className="bg-transparent text-slate-700 text-xs font-bold px-2 py-1 outline-none border-r border-slate-200"
              disabled={isPublishing}
            >
              <option value="">Select Site</option>
              {(settings.sites || []).map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </select>
            <select
              value={publishStatus}
              onChange={(e) =>
                setPublishStatus(e.target.value as "publish" | "draft")
              }
              className="bg-transparent text-slate-700 text-xs font-bold px-2 py-1 outline-none"
              disabled={isPublishing}
            >
              <option value="publish">Live</option>
              <option value="draft">Draft</option>
            </select>
          </div>
          <button
            onClick={handleGenerateVariation}
            disabled={isGeneratingVariation || isPublishing}
            className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-200 text-slate-700 rounded-lg text-sm font-bold hover:bg-slate-50 transition-all disabled:opacity-50"
          >
            {isGeneratingVariation ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <RefreshCw className="w-4 h-4" />
            )}
            Variation
          </button>
          <button
            onClick={handleSave}
            className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-200 text-slate-700 rounded-lg text-sm font-bold hover:bg-slate-50 transition-all"
          >
            <Save className="w-4 h-4" /> Save
          </button>
          <button
            onClick={handlePublish}
            disabled={isPublishing || !targetSiteId}
            className="flex items-center gap-2 px-6 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-sm font-bold transition-all disabled:opacity-50 shadow-lg shadow-slate-900/10"
          >
            {isPublishing ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
            {publishStatus === "publish" ? "Publish Now" : "Send to WP"}
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-auto">
        <div className="max-w-6xl mx-auto p-8 grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Main Content Area */}
          <div className="lg:col-span-2 space-y-6">
            {publishError && (
              <div className="p-4 bg-red-50 text-red-700 rounded-xl border border-red-100 text-sm font-medium">
                {publishError}
              </div>
            )}

            {viewMode === "edit" ? (
              <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 space-y-6">
                <div>
                  <label className="block text-xs font-bold text-slate-400 uppercase tracking-widest mb-2">
                    Article Title
                  </label>
                  <input
                    type="text"
                    className="w-full px-0 py-2 bg-transparent border-b-2 border-slate-100 focus:border-emerald-500 focus:outline-none font-bold text-2xl text-slate-900 transition-all"
                    value={activeVersion.title}
                    onChange={(e) => updateActiveVersion({ title: e.target.value })}
                    disabled={localDraft.status === "published"}
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-400 uppercase tracking-widest mb-2">
                    SEO Excerpt
                  </label>
                  <textarea
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all text-slate-600 text-sm leading-relaxed h-24 resize-none"
                    value={activeVersion.excerpt}
                    onChange={(e) => updateActiveVersion({ excerpt: e.target.value })}
                    disabled={localDraft.status === "published"}
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-400 uppercase tracking-widest mb-2">
                    Article Content (HTML)
                  </label>
                  <textarea
                    className="w-full px-4 py-4 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all font-mono text-sm h-[600px] leading-relaxed"
                    value={activeVersion.content}
                    onChange={(e) => updateActiveVersion({ content: e.target.value })}
                    disabled={localDraft.status === "published"}
                  />
                </div>
              </div>
            ) : (
              <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="bg-slate-50 border-b border-slate-200 px-6 py-3 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="flex gap-1">
                      <div className="w-2.5 h-2.5 rounded-full bg-red-400" />
                      <div className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                      <div className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                    </div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase ml-2">
                      Live Preview
                    </span>
                  </div>
                </div>
                <div className="p-12 max-w-3xl mx-auto journalist-content">
                  <h1 className="text-4xl font-bold text-slate-900 mb-8">
                    {activeVersion.title}
                  </h1>
                  <div 
                    className="leading-relaxed space-y-6"
                    dangerouslySetInnerHTML={{ __html: activeVersion.content }} 
                  />
                </div>
              </div>
            )}
          </div>

          {/* Sidebar - Metadata & Scores */}
          <div className="space-y-6">
            {/* Version History */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
              <h3 className="text-sm font-bold text-slate-900 mb-4 flex items-center gap-2">
                <History className="w-4 h-4 text-indigo-500" /> Version History
              </h3>
              <div className="space-y-2">
                {(localDraft.versions || []).map((v) => (
                  <button
                    key={v.id}
                    onClick={() => setActiveVersionId(v.id)}
                    className={`w-full flex items-center justify-between p-3 rounded-xl border transition-all ${v.id === activeVersionId ? "bg-indigo-50 border-indigo-200 text-indigo-700" : "bg-white border-slate-100 text-slate-500 hover:border-slate-200"}`}
                  >
                    <div className="flex items-center gap-3">
                      <div className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold ${v.id === activeVersionId ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-400"}`}>
                        {v.versionNumber}
                      </div>
                      <div className="text-left">
                        <div className="text-xs font-bold">Version {v.versionNumber}</div>
                        <div className="text-[10px] opacity-60">
                          {new Date(v.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </div>
                      </div>
                    </div>
                    {v.id === activeVersionId && <Check className="w-4 h-4" />}
                  </button>
                ))}
              </div>
            </div>

            {/* Featured Image Section */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
              <h3 className="text-sm font-bold text-slate-900 mb-4 flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-indigo-500" /> Featured Image
              </h3>
              {activeVersion.featuredImageUrl || getFirstImageUrl(activeVersion.content) ? (
                <div className="relative group aspect-video">
                  <img 
                    src={activeVersion.featuredImageUrl || getFirstImageUrl(activeVersion.content) || ""} 
                    alt="Featured" 
                    className="w-full h-full object-cover rounded-xl border border-slate-200"
                    referrerPolicy="no-referrer"
                  />
                  <div className="absolute top-2 right-2">
                    <span className="px-2 py-1 bg-indigo-600 text-white text-[10px] font-bold rounded shadow-lg">
                      {activeVersion.featuredImageUrl ? "Selected" : "Auto-picked"}
                    </span>
                  </div>
                  {activeVersion.featuredImageUrl && (
                    <button 
                      onClick={() => updateActiveVersion({ featuredImageUrl: undefined })}
                      className="absolute bottom-2 right-2 p-1.5 bg-white text-slate-600 rounded-lg shadow-lg hover:text-red-600 transition-all"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ) : (
                <div className="text-center py-8 border-2 border-dashed border-slate-200 rounded-2xl text-slate-400 text-xs italic">
                  No featured image set. Will pick first image from content.
                </div>
              )}
            </div>

            {/* Analysis Scores */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
              <h3 className="text-sm font-bold text-slate-900 mb-4 flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-emerald-500" /> Content
                Analysis
              </h3>
              <div className="grid grid-cols-3 gap-4">
                <div className="text-center">
                  <div className={`text-2xl font-bold ${getScoreColor(activeVersion.scores?.seo || 0)}`}>
                    {activeVersion.scores?.seo || 0}%
                  </div>
                  <div className="text-[10px] font-bold text-slate-400 uppercase">SEO</div>
                </div>
                <div className="text-center">
                  <div className={`text-2xl font-bold ${getScoreColor(activeVersion.scores?.plagiarism || 0)}`}>
                    {activeVersion.scores?.plagiarism || 0}%
                  </div>
                  <div className="text-[10px] font-bold text-slate-400 uppercase">Unique</div>
                </div>
                <div className="text-center">
                  <div className={`text-2xl font-bold ${getScoreColor(activeVersion.scores?.aiSearch || 0)}`}>
                    {activeVersion.scores?.aiSearch || 0}%
                  </div>
                  <div className="text-[10px] font-bold text-slate-400 uppercase">AI Search</div>
                </div>
              </div>
            </div>

            {/* Categories & Tags */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 space-y-6">
              <div>
                <h3 className="text-sm font-bold text-slate-900 mb-3 flex items-center gap-2">
                  <Folder className="w-4 h-4 text-blue-500" /> Categories
                </h3>
                <div className="flex flex-wrap gap-2">
                  {(activeVersion.categories || []).map((cat, i) => (
                    <span key={i} className="px-2 py-1 bg-blue-50 text-blue-700 rounded-md text-xs font-bold border border-blue-100">
                      {cat}
                    </span>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="text-sm font-bold text-slate-900 mb-3 flex items-center gap-2">
                  <Tag className="w-4 h-4 text-amber-500" /> Tags
                </h3>
                <div className="flex flex-wrap gap-2">
                  {(activeVersion.tags || []).map((tag, i) => (
                    <span key={i} className="px-2 py-1 bg-amber-50 text-amber-700 rounded-md text-xs font-bold border border-amber-100">
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {/* Image Suggestions */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
              <h3 className="text-sm font-bold text-slate-900 mb-4 flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-purple-500" /> Visual
                Suggestions
              </h3>
              <div className="space-y-4">
                {(localDraft.imageSuggestions || []).length === 0 && (
                  <div className="text-center py-6 text-slate-400 text-xs italic">
                    No suggestions available.
                  </div>
                )}
                {(localDraft.imageSuggestions || []).map((img, i) => (
                  <div key={i} className="p-3 bg-slate-50 rounded-xl border border-slate-100 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 bg-slate-200 text-slate-600 rounded">
                        {img.type}
                      </span>
                      {img.type === "ai" && !img.url && (
                        <button
                          onClick={() => handleGenerateImage(i)}
                          disabled={generatingImageIndex !== null}
                          className="flex items-center gap-1 text-[10px] font-bold text-purple-600 hover:text-purple-700 transition-colors"
                        >
                          {generatingImageIndex === i ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Sparkles className="w-3 h-3" />
                          )}
                          Generate
                        </button>
                      )}
                      {img.type === "search" && (
                        <a
                          href={`https://www.google.com/search?q=${encodeURIComponent(img.description)}&tbm=isch`}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1 text-[10px] font-bold text-blue-600 hover:text-blue-700 transition-colors"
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
                          className="w-full h-40 object-cover rounded-lg border border-slate-200 shadow-sm"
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
                              const imgHtml = `<figure style="text-align: ${imageConfig.align};"><img src="${img.url}" alt="${img.description}" width="${imageConfig.width}" height="${imageConfig.height}" class="wp-image-ai" /><figcaption>${imageConfig.caption}</figcaption></figure>`;
                              updateActiveVersion({ content: activeVersion.content + "\n\n" + imgHtml });
                            }}
                            className="px-3 py-1.5 bg-white text-slate-900 text-[10px] font-bold rounded shadow-lg"
                          >
                            Insert into Content
                          </button>
                          <button 
                            onClick={() => updateActiveVersion({ featuredImageUrl: img.url })}
                            className="px-3 py-1.5 bg-indigo-600 text-white text-[10px] font-bold rounded shadow-lg"
                          >
                            Set as Featured
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-600 leading-relaxed">
                        {img.description}
                      </p>
                    )}

                    {img.prompt && !img.url && (
                      <div className="text-[10px] font-mono bg-white p-2 rounded border border-slate-200 text-slate-400 break-words relative group">
                        <span className="block opacity-60">Prompt:</span>
                        {img.prompt}
                        <button 
                          onClick={() => navigator.clipboard.writeText(img.prompt || "")}
                          className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 p-1 hover:bg-slate-100 rounded transition-all"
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
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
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
              </div>

              {isUploading && (
                <div className="flex items-center gap-2 text-[10px] text-slate-400 mb-3 animate-pulse">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Processing images...
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                {localDraft.uploadedImages?.length === 0 && !isUploading && (
                  <div className="col-span-2 text-center py-6 text-slate-400 text-xs italic border border-dashed border-slate-200 rounded-xl">
                    No custom images uploaded.
                  </div>
                )}
                {localDraft.uploadedImages?.map((img) => (
                  <div key={img.id} className="relative group aspect-square">
                    <img 
                      src={img.url} 
                      alt={img.name} 
                      className="w-full h-full object-cover rounded-xl border border-slate-200 shadow-sm"
                    />
                    <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-2 rounded-xl p-2">
                      <input type="number" placeholder="Width" value={imageConfig.width} onChange={(e) => setImageConfig({...imageConfig, width: parseInt(e.target.value)})} className="w-full text-[9px] p-1 rounded" />
                      <input type="number" placeholder="Height" value={imageConfig.height} onChange={(e) => setImageConfig({...imageConfig, height: parseInt(e.target.value)})} className="w-full text-[9px] p-1 rounded" />
                      <input type="text" placeholder="Caption" value={imageConfig.caption} onChange={(e) => setImageConfig({...imageConfig, caption: e.target.value})} className="w-full text-[9px] p-1 rounded" />
                      <select value={imageConfig.align} onChange={(e) => setImageConfig({...imageConfig, align: e.target.value as any})} className="w-full text-[9px] p-1 rounded">
                        <option value="left">Left</option>
                        <option value="center">Center</option>
                        <option value="right">Right</option>
                      </select>
                      <button 
                        onClick={() => {
                          const imgHtml = `<figure style="text-align: ${imageConfig.align};"><img src="${img.url}" alt="${img.name}" width="${imageConfig.width}" height="${imageConfig.height}" class="wp-image-custom" /><figcaption>${imageConfig.caption}</figcaption></figure>`;
                          updateActiveVersion({ content: activeVersion.content + "\n\n" + imgHtml });
                        }}
                        className="px-2 py-1 bg-white text-slate-900 text-[9px] font-bold rounded shadow-lg"
                      >
                        Insert
                      </button>
                      <button 
                        onClick={() => updateActiveVersion({ featuredImageUrl: img.url })}
                        className="px-2 py-1 bg-indigo-600 text-white text-[9px] font-bold rounded shadow-lg"
                      >
                        Featured
                      </button>
                      <button 
                        onClick={() => removeUploadedImage(img.id)}
                        className="p-1 bg-red-500 text-white rounded-full shadow-lg hover:bg-red-600 transition-colors"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* SEO Suite */}
            <SEOSuite title={activeVersion.title} content={activeVersion.content} />

            {/* Internal Linker */}
            <InternalLinker 
              article={{ title: activeVersion.title, content: activeVersion.content }} 
              allDrafts={allDrafts}
              onInsertLink={(text, url) => {
                const linkHtml = `<a href="${url}">${text}</a>`;
                updateActiveVersion({ content: activeVersion.content + "\n\n" + linkHtml });
              }}
            />

            {/* Social Media Snippets */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
              <h3 className="text-sm font-bold text-slate-900 mb-4 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-pink-500" /> Social Media
              </h3>
              <button
                onClick={handleGenerateSnippets}
                disabled={isGeneratingSnippets}
                className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-pink-50 text-pink-700 rounded-lg text-sm font-bold hover:bg-pink-100 transition-all disabled:opacity-50 mb-4"
              >
                {isGeneratingSnippets ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                Generate Snippets
              </button>
              <div className="space-y-3">
                {(localDraft.socialMediaSnippets || []).map((snippet, i) => (
                  <div key={i} className="p-3 bg-slate-50 rounded-xl border border-slate-100 text-xs">
                    <div className="font-bold text-slate-900 capitalize mb-1">{snippet.platform}</div>
                    <p className="text-slate-600">{snippet.content}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
