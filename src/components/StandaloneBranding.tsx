import React, { useState, useEffect } from "react";
import { Upload, Image as ImageIcon, Sparkles, Download, Trash2, Loader2, AlertCircle, CheckCircle2, X, Copy, Check } from "lucide-react";
import ImageBranding from "./ImageBranding";
import { BrandingPreset, WPSettings } from "../types";
import { optimizeBase64Image, readFileAsDataURL, slugifySeoFileName } from "../lib/imageUtils";
import { generateAutoImageMetadata } from "../lib/gemini";
import { formatWpSiteOptionLabel } from "../lib/editorialConfig";
import { collection, addDoc, query, where, onSnapshot } from "firebase/firestore";
import { db, auth } from "../lib/firebase";

interface StandaloneBrandingProps {
  settings: WPSettings;
  onSaveSettings: (settings: WPSettings) => void;
}

export default function StandaloneBranding({ settings, onSaveSettings }: StandaloneBrandingProps) {
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [isBranding, setIsBranding] = useState(false);
  const [activeTab, setActiveTab] = useState<"studio" | "history">("studio");
  const [brandedImages, setBrandedImages] = useState<any[]>([]);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [selectedSiteId, setSelectedSiteId] = useState<string>(settings.sites[0]?.id || '');
  const [isUploadingToWP, setIsUploadingToWP] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [copiedHistoryId, setCopiedHistoryId] = useState<string | null>(null);

  useEffect(() => {
    if ((!selectedSiteId || !settings.sites.some(s => s.id === selectedSiteId)) && settings.sites.length > 0) {
      setSelectedSiteId(settings.sites[0].id);
    }
  }, [settings.sites, selectedSiteId]);

  useEffect(() => {
    if (!auth.currentUser || activeTab !== "history") return;

    const q = query(collection(db, "branded_images"), where("userId", "==", auth.currentUser.uid));
    const unsubscribe = onSnapshot(q, (snap) => {
      const items = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .sort((a: any, b: any) => (b.createdAt || 0) - (a.createdAt || 0));
      setBrandedImages(items);
    }, (error) => {
      console.warn("Failed to load branding history:", error);
      setFeedback({ type: "error", text: "Unable to load branding history. Please try again later." });
    });
    return () => unsubscribe();
  }, [activeTab]);

  const handleSavePreset = (preset: BrandingPreset) => {
    const updatedSettings = {
      ...settings,
      presets: [...(settings.presets || []), preset],
    };
    onSaveSettings(updatedSettings);
    setFeedback({ type: "success", text: `Saved preset "${preset.name}".` });
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const dataUrl = await readFileAsDataURL(file);
      setFeedback(null);
      setSelectedImage(dataUrl);
      setIsBranding(true);
      setUploadProgress(null);
    } catch (error: any) {
      console.warn("Error reading file:", error);
      setFeedback({ type: "error", text: error?.message || "Failed to read image file." });
    } finally {
      e.target.value = "";
    }
  };

  return (
    <div className="p-6 md:p-8 max-w-6xl mx-auto space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-foreground tracking-tight">Image Branding Studio</h1>
          <p className="text-muted-foreground mt-1">Apply your brand assets to any image instantly.</p>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          <select
            className="bg-card border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-emerald-500 outline-none transition-all text-sm font-medium"
            value={selectedSiteId}
            onChange={(e) => setSelectedSiteId(e.target.value)}
          >
            <option value="">Select Target Site...</option>
            {settings.sites.map(site => (
              <option key={site.id} value={site.id}>{formatWpSiteOptionLabel(site, settings.sites)}</option>
            ))}
          </select>
          <button
            onClick={() => setActiveTab("studio")}
            className={`px-6 py-3 rounded-2xl font-bold transition-all ${activeTab === "studio" ? "bg-emerald-600 text-white shadow-lg shadow-emerald-600/20" : "bg-card text-muted-foreground hover:bg-muted"}`}
          >
            Studio
          </button>
          <button
            onClick={() => setActiveTab("history")}
            className={`px-6 py-3 rounded-2xl font-bold transition-all ${activeTab === "history" ? "bg-emerald-600 text-white shadow-lg shadow-emerald-600/20" : "bg-card text-muted-foreground hover:bg-muted"}`}
          >
            History
          </button>
        </div>
        {!isBranding && activeTab === "studio" && (
          <label className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-6 py-3 rounded-2xl font-bold transition-all shadow-lg shadow-emerald-600/20 cursor-pointer group">
            {uploadProgress !== null ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                {uploadProgress}% Uploading...
              </>
            ) : (
              <>
                <Upload className="w-5 h-5 group-hover:-translate-y-1 transition-transform" />
                Upload Image to Brand
              </>
            )}
            <input type="file" accept="image/*" className="hidden" onChange={handleImageUpload} />
          </label>
        )}
      </div>

      {feedback && (
        <div className={`p-4 rounded-2xl border text-xs font-medium flex items-center justify-between gap-3 ${
          feedback.type === "error"
            ? "bg-destructive/10 border-destructive/20 text-destructive"
            : "bg-emerald-500/10 border-emerald-500/20 text-emerald-700 dark:text-emerald-300"
        }`}>
          <div className="flex items-center gap-2">
            {feedback.type === "error" ? <AlertCircle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
            <span>{feedback.text}</span>
          </div>
          <button type="button" onClick={() => setFeedback(null)} className="p-1 rounded hover:bg-black/5">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {activeTab === "studio" ? (
        !isBranding ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="md:col-span-2 bg-card rounded-3xl border-2 border-dashed border-border p-20 flex flex-col items-center justify-center text-center space-y-6">
              <div className="w-24 h-24 bg-emerald-500/15 rounded-3xl flex items-center justify-center shadow-inner">
                <ImageIcon className="w-12 h-12 text-emerald-500" />
              </div>
              <div className="max-w-xs">
                <h3 className="text-xl font-bold text-foreground">No image selected</h3>
                <p className="text-muted-foreground mt-2">Upload a JPG or PNG image to start applying your brand colors, logos, and custom text.</p>
              </div>
              <label className="bg-primary text-white px-8 py-3 rounded-2xl font-bold hover:bg-primary-hover transition-all cursor-pointer shadow-xl shadow-slate-900/10">
                {uploadProgress !== null ? `${uploadProgress}% Uploading...` : "Browse Files"}
                <input type="file" accept="image/*" className="hidden" onChange={handleImageUpload} />
              </label>
            </div>

            <div className="space-y-6">
              <div className="bg-emerald-500 rounded-3xl p-8 text-white shadow-xl shadow-emerald-500/20 relative overflow-hidden group">
                <Sparkles className="absolute -right-4 -top-4 w-32 h-32 text-white/10 rotate-12 group-hover:scale-110 transition-transform duration-500" />
                <h3 className="text-xl font-bold mb-2 relative z-10">Brand Consistency</h3>
                <p className="text-white/80 text-sm relative z-10">Automatically apply logos, borders, and typography from your site settings to maintain a professional look across all platforms.</p>
              </div>

              <div className="bg-card rounded-3xl border border-border p-8 space-y-4 shadow-sm">
                <h4 className="font-bold text-foreground flex items-center gap-2">
                  <Download className="w-4 h-4 text-emerald-500" />
                  Quick Features
                </h4>
                <ul className="space-y-3">
                  {[
                    "Custom Text Overlays",
                    "Auto-resizing Textboxes",
                    "Brand Logo Placement",
                    "Date & Specific Text",
                    "High-quality JPG Export"
                  ].map((feature, i) => (
                    <li key={i} className="flex items-center gap-3 text-sm text-muted-foreground">
                      <div className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      {feature}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        ) : (
          <div className="bg-card rounded-3xl border border-border shadow-2xl overflow-hidden animate-in zoom-in-95 duration-300">
            <div className="p-6 border-b border-border flex items-center justify-between bg-muted/30">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-emerald-500 rounded-xl flex items-center justify-center shadow-lg shadow-emerald-500/20">
                  <Sparkles className="w-5 h-5 text-white" />
                </div>
                <h3 className="font-bold text-foreground">Branding Studio</h3>
              </div>
              <button 
                onClick={() => { setIsBranding(false); setSelectedImage(null); setUploadProgress(null); }}
                className="flex items-center gap-2 text-sm font-bold text-muted-foreground hover:text-destructive transition-colors px-4 py-2 rounded-xl hover:bg-destructive/5"
              >
                <Trash2 className="w-4 h-4" />
                {isBranding ? "Replace Image" : "Discard & Exit"}
              </button>
            </div>
            <div className="p-8 relative">
              {isUploadingToWP && (
                <div className="absolute inset-0 bg-background/80 backdrop-blur-sm z-50 flex flex-col items-center justify-center rounded-b-3xl">
                  <Loader2 className="w-10 h-10 text-emerald-500 animate-spin mb-4" />
                  <p className="text-lg font-bold text-foreground">Uploading to WordPress...</p>
                  <p className="text-sm text-muted-foreground">Please wait while the image is uploaded.</p>
                </div>
              )}
              {selectedImage && (
                <ImageBranding 
                  imageUrl={selectedImage}
                  brandAssets={settings.brandAssets}
                  allSites={settings.sites}
                  globalBrandAssets={settings.brandAssets}
                  mode="standalone"
                  onSavePreset={handleSavePreset}
                  presets={settings.presets}
                  onBranded={async (url) => {
                    if (!auth.currentUser) return;
                    if (!selectedSiteId) {
                      setFeedback({ type: "error", text: "Please select a target WordPress site first." });
                      return;
                    }
                    const site = settings.sites.find(s => s.id === selectedSiteId);
                    if (!site) {
                      setFeedback({ type: "error", text: "Selected WordPress site not found." });
                      return;
                    }

                    setIsUploadingToWP(true);
                    try {
                      let optimizedBase64 = url;
                      let fileMimeType = 'image/webp';
                      let originalSizeKB: number | undefined;
                      let optimizedSizeKB: number | undefined;
                      let wasOptimized = false;
                      try {
                        const opt = await optimizeBase64Image(url, settings.imageOptimization, true);
                        optimizedBase64 = opt.base64;
                        fileMimeType = opt.mimeType;
                        originalSizeKB = opt.originalSizeKB;
                        optimizedSizeKB = opt.optimizedSizeKB;
                        wasOptimized = opt.wasOptimized;
                      } catch (optErr) {
                        console.warn("Branded image pre-upload optimization failed, proceeding with original:", optErr);
                        fileMimeType = url.match(/^data:([^;]+);/)?.[1] || 'image/png';
                      }

                      const imgMeta = await generateAutoImageMetadata(
                        {
                          base64: optimizedBase64,
                          mimeType: fileMimeType,
                          fileName: `branded-${site.name}`,
                          articleTitle: `${site.name} Branded Editorial Image`,
                          articleTopic: site.name,
                          seoKeywords: [site.name, "Kenya Education", "Editorial Visual"],
                        },
                        settings.apiOptimizationSettings
                      );
                      const seoFileName = slugifySeoFileName(imgMeta.seoFileName || site.name, fileMimeType);

                      let response;
                      try {
                        response = await fetch('/api/wp-upload', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            wpUrl: site.wpUrl,
                            username: site.username,
                            password: site.appPassword,
                            fileData: optimizedBase64,
                            fileName: seoFileName,
                            mimeType: fileMimeType,
                            title: imgMeta.alt,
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

                      if (!response.ok) {
                        const errData = await response.json();
                        throw new Error(errData.error || "Failed to upload to WordPress");
                      }

                      const wpData = await response.json();
                      
                      // Save the WP URL + auto-generated metadata to history
                      await addDoc(collection(db, "branded_images"), {
                        id: crypto.randomUUID(),
                        userId: auth.currentUser.uid,
                        url: wpData.url,
                        name: seoFileName,
                        alt: imgMeta.alt,
                        caption: imgMeta.caption,
                        description: imgMeta.description,
                        tags: imgMeta.tags,
                        optimized: wasOptimized,
                        originalSizeKB: originalSizeKB || null,
                        optimizedSizeKB: optimizedSizeKB || null,
                        createdAt: Date.now()
                      });
                      
                      setFeedback({
                        type: "success",
                        text: `Image auto-optimized${optimizedSizeKB ? ` (${optimizedSizeKB}KB)` : ""}, tagged (${imgMeta.tags.length} tags), and uploaded to WordPress!`,
                      });
                      setIsBranding(false);
                      setSelectedImage(null);
                    } catch (err: any) {
                      console.error("Failed to upload branded image", err);
                      setFeedback({ type: "error", text: err.message || "Failed to upload branded image to WordPress." });
                    } finally {
                      setIsUploadingToWP(false);
                    }
                  }}
                />
              )}
            </div>
          </div>
        )
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
          <div className="col-span-full bg-card rounded-3xl border border-border p-8 text-center">
            <h3 className="text-xl font-bold text-foreground">Branding History</h3>
            <p className="text-muted-foreground mt-2">View your previously generated branded images here.</p>
          </div>
          {brandedImages.map(img => (
            <div key={img.id} className="bg-card rounded-3xl border border-border p-4 shadow-sm flex flex-col gap-2.5">
              <img src={img.url} alt={img.alt || "Branded"} className="w-full h-44 object-cover rounded-2xl border border-border" referrerPolicy="no-referrer" />
              <div className="min-w-0">
                <p className="text-xs font-bold text-foreground truncate">{img.name || img.alt || "Branded Image"}</p>
                <p className="text-[10px] text-muted-foreground mt-0.5 tabular-nums">
                  {new Date(img.createdAt).toLocaleDateString()}
                  {img.optimizedSizeKB ? ` · ${img.optimizedSizeKB} KB` : ""}
                </p>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(img.url).catch(() => {});
                    setCopiedHistoryId(img.id);
                    setTimeout(() => setCopiedHistoryId(null), 2000);
                  }}
                  className="flex-1 flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-xl bg-muted hover:bg-muted-hover text-foreground text-[11px] font-bold transition-colors"
                >
                  {copiedHistoryId === img.id ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedHistoryId === img.id ? "Copied" : "Copy URL"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedImage(img.url);
                    setIsBranding(true);
                    setActiveTab("studio");
                  }}
                  className="px-2.5 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold transition-colors"
                >
                  Re-brand
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
