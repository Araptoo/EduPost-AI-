import { useState, useEffect } from "react";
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
  X
} from "lucide-react";
import { ArticleDraft, TrendingTopic, Competitor, ApiOptimizationSettings, Persona, WPSite } from "../types";
import { generateEducationArticle, getTrendingTopics, generateArticleFromUrl, getCompetitorAlerts, generateArticleFromImage, generateArticleFromText, generateArticleFromDocument } from "../lib/gemini";
import { doc, setDoc, getDoc } from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { auth, db, storage, handleFirestoreError, OperationType, sanitizeForFirestore } from "../lib/firebase";
import localforage from "localforage";
import { optimizeImage } from "../lib/imageUtils";
import { saveDraftsLocally } from "../lib/storage";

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
}: {
  drafts: ArticleDraft[];
  setDrafts: (d: ArticleDraft[]) => void;
  onEdit: (d: ArticleDraft) => void;
  competitors?: Competitor[];
  isSuperAdmin?: boolean;
  optimization?: ApiOptimizationSettings;
  personas?: Persona[];
  sites?: WPSite[];
  settings?: any;
}) {
  const [topic, setTopic] = useState("");
  const [urls, setUrls] = useState<string[]>([""]);
  const [textSnippet, setTextSnippet] = useState("");
  const [imageFiles, setImageFiles] = useState<File[]>([]);
  const [imagePreviews, setImagePreviews] = useState<string[]>([]);
  const [documentFiles, setDocumentFiles] = useState<File[]>([]);

  const getEstimatedCost = () => {
    const isPro = optimization?.level === "quality";
    const inputRate = isPro ? 3.5 / 1000000 : 0.075 / 1000000;
    const outputRate = isPro ? 10.5 / 1000000 : 0.30 / 1000000;
    
    let estInputTokens = 1500; // Base article prompt
    if (genMode === "url") estInputTokens += urls.length * 500;
    if (genMode === "image") estInputTokens += imageFiles.length * 1000;
    if (genMode === "document") estInputTokens += documentFiles.length * 2000;

    const estOutputTokens = 1000;
    return (estInputTokens * inputRate) + (estOutputTokens * outputRate);
  };
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>("");
  const [genMode, setGenMode] = useState<"topic" | "url" | "text" | "image" | "document">("topic");
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState("");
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
      
      alert(`Successfully synced ${allNewDrafts.length} new posts from WordPress.`);
    } catch (err: any) {
      setError("Sync failed: " + err.message);
    } finally {
      setIsSyncing(false);
    }
  };

  const loadCachedData = async () => {
    if (!auth.currentUser) return;

    // Load Trending Cache
    try {
      const trendingRef = doc(db, "cache", "trending");
      const trendingSnap = await getDoc(trendingRef);
      if (trendingSnap.exists()) {
        const data = trendingSnap.data();
        // Cache valid for 12 hours
        if (Date.now() - data.timestamp < 12 * 60 * 60 * 1000) {
          setTrending(data.topics);
        } else {
          fetchTrending();
        }
      } else {
        fetchTrending();
      }
    } catch (err) {
      console.warn("Could not load trending cache from firestore (client might be offline):", err);
      // Fallback: we could also attempt to retrieve or generate if online, but if offline we just fail silently or do nothing
    }

    // Load Alerts Cache
    if (competitors && competitors.length > 0) {
      try {
        const alertsRef = doc(db, "cache", "alerts");
        const alertsSnap = await getDoc(alertsRef);
        if (alertsSnap.exists()) {
          const data = alertsSnap.data();
          // Cache valid for 6 hours
          if (Date.now() - data.timestamp < 6 * 60 * 60 * 1000) {
            setCompetitorAlerts(data.alerts);
          } else {
            fetchCompetitorAlerts();
          }
        } else {
          fetchCompetitorAlerts();
        }
      } catch (err) {
        console.warn("Could not load alerts cache from firestore (client might be offline):", err);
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
    try {
      const selectedPersona = personas.find(p => p.id === selectedPersonaId);
      const personaInstructions = selectedPersona ? selectedPersona.instructions : undefined;

      let result;
      let uploadedImages: { id: string; url: string; name: string }[] = [];

      if (genMode === "topic") {
        if (!topic) throw new Error("Please enter a topic");
        result = await generateEducationArticle(topic, personaInstructions, optimization);
      } else if (genMode === "url") {
        const validUrls = urls.filter(u => u.trim() !== "");
        if (validUrls.length === 0) throw new Error("Please enter at least one valid URL");
        result = await generateArticleFromUrl(validUrls, personaInstructions, optimization);
      } else if (genMode === "text") {
        if (!textSnippet) throw new Error("Please enter some text");
        result = await generateArticleFromText(textSnippet, personaInstructions, optimization);
      } else if (genMode === "image") {
        if (imageFiles.length === 0) throw new Error("Please select at least one image");
        
        const imagesData = await Promise.all(imageFiles.map(async (file) => {
          const reader = new FileReader();
          const base64Promise = new Promise<string>((resolve, reject) => {
            reader.onload = () => {
              const result = reader.result as string;
              const base64 = result.split(',')[1];
              resolve(base64);
            };
            reader.onerror = reject;
          });
          reader.readAsDataURL(file);
          const base64 = await base64Promise;
          return { base64, mimeType: file.type };
        }));
        
        result = await generateArticleFromImage(imagesData, personaInstructions, optimization);

        // Upload images
        if (auth.currentUser) {
          for (const file of imageFiles) {
            const imageId = crypto.randomUUID();
            const targetSite = sites?.[0];
            
            if (targetSite) {
              try {
                const { file: optimizedFile, base64: optimizedBase64 } = await optimizeImage(file, settings?.imageOptimization);
                const res = await fetch("/api/wp-upload", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    wpUrl: targetSite.wpUrl,
                    username: targetSite.username,
                    password: targetSite.appPassword,
                    fileData: optimizedBase64,
                    fileName: optimizedFile.name,
                    mimeType: optimizedFile.type,
                    alt_text: result.title,
                    caption: result.title,
                    description: result.title
                  })
                });
                const data = await res.json();
                if (res.ok) {
                  uploadedImages.push({ id: imageId, url: data.url, name: optimizedFile.name });
                } else {
                  throw new Error(data.error);
                }
              } catch (error) {
                const storageRef = ref(storage, `images/${auth.currentUser.uid}/temp/${imageId}_${file.name}`);
                await uploadBytes(storageRef, file);
                const downloadURL = await getDownloadURL(storageRef);
                uploadedImages.push({ id: imageId, url: downloadURL, name: file.name });
              }
            } else {
              const storageRef = ref(storage, `images/${auth.currentUser.uid}/temp/${imageId}_${file.name}`);
              await uploadBytes(storageRef, file);
              const downloadURL = await getDownloadURL(storageRef);
              uploadedImages.push({ id: imageId, url: downloadURL, name: file.name });
            }
          }
        }
      } else if (genMode === "document") {
        if (documentFiles.length === 0) throw new Error("Please select at least one document");
        
        const docsData = await Promise.all(documentFiles.map(async (file) => {
          const reader = new FileReader();
          const base64Promise = new Promise<string>((resolve, reject) => {
            reader.onload = () => {
              const result = reader.result as string;
              const base64 = result.split(',')[1];
              resolve(base64);
            };
            reader.onerror = reject;
          });
          reader.readAsDataURL(file);
          const base64 = await base64Promise;
          return { base64, mimeType: file.type };
        }));
        
        result = await generateArticleFromDocument(docsData, personaInstructions, optimization);
      }

      const versionId = crypto.randomUUID();
      const draftId = crypto.randomUUID();

      // If we uploaded a temp image, move it to the draft's folder (or just use it)
      // For simplicity, we'll just use the temp URL for now, or we could have uploaded it to the draft folder directly if we had the draftId earlier.
      // Let's re-upload to the correct folder if we want to be clean, but draftId is generated here.
      
      const newDraft: ArticleDraft = {
        id: draftId,
        userId: auth.currentUser?.uid || "",
        activeVersionId: versionId,
        type: "article",
        status: "draft",
        versions: [
          {
            id: versionId,
            draftId: draftId,
            userId: auth.currentUser?.uid || "",
            versionNumber: 1,
            title: result.title,
            content: result.content,
            excerpt: result.excerpt,
            seoKeywords: result.seoKeywords,
            tags: result.tags || [],
            categories: result.categories || [],
            scores: result.scores || { seo: 0, plagiarism: 0, aiSearch: 0 },
            createdAt: Date.now(),
            status: "draft",
            personaId: selectedPersonaId || undefined,
            socialMediaSnippets: result.socialMediaSnippets || [],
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
                <div className="flex flex-col md:flex-row gap-6">
                  <div className="w-full md:w-72 shrink-0">
                    <label className="block text-[10px] font-black text-foreground uppercase tracking-widest mb-2 ml-1">Writing Persona</label>
                    <div className="relative">
                      <select
                        value={selectedPersonaId}
                        onChange={(e) => setSelectedPersonaId(e.target.value)}
                        className="w-full px-5 py-4 bg-muted/50 border border-border rounded-2xl focus:ring-4 focus:ring-primary/10 focus:border-primary outline-none transition-all font-bold text-sm appearance-none cursor-pointer hover:bg-muted/70 text-foreground"
                      >
                        <option value="">Standard Editorial</option>
                        {personas.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                      <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-primary">
                        <ArrowRight className="w-4 h-4 rotate-90" />
                      </div>
                    </div>
                  </div>
                  
                  <div className="flex-1">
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
                              onChange={(e) => {
                                const files = Array.from(e.target.files || []);
                                if (files.length > 0) {
                                  setImageFiles(prev => [...prev, ...files]);
                                  files.forEach(file => {
                                    const reader = new FileReader();
                                    reader.onloadend = () => setImagePreviews(prev => [...prev, reader.result as string]);
                                    reader.readAsDataURL(file);
                                  });
                                }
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
                                className="absolute top-2 right-2 bg-black/60 text-white rounded-full p-1.5 hover:bg-destructive transition-all opacity-0 group-hover/preview:opacity-100 scale-75 group-hover/preview:scale-100"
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
                        <span className="text-[10px] opacity-70 font-bold normal-case tracking-normal">
                          Est. Cost: ${getEstimatedCost().toFixed(4)}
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
                      <p className="text-sm font-black text-primary uppercase tracking-widest mb-1">Neural Synthesis in Progress</p>
                      <p className="text-xs text-muted-foreground font-medium leading-relaxed">
                        {genMode === "topic" 
                          ? "Aggregating global data sources, cross-referencing facts, and architecting your editorial piece..." 
                          : "Processing source intelligence and mapping to target persona requirements..."}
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
              <div className="flex items-center justify-between mb-8">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 rounded-2xl bg-primary/10 flex items-center justify-center shadow-inner">
                    <History className="w-6 h-6 text-primary" />
                  </div>
                  <div>
                    <h3 className="text-2xl font-black text-foreground tracking-tight">Recent Operations</h3>
                    <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest">Live Content Stream</p>
                  </div>
                </div>
              </div>

              <div className="space-y-6">
                {drafts.filter(d => d.type !== "resource").length === 0 ? (
                  <div className="text-center py-24 bg-card rounded-3xl border-2 border-dashed border-border">
                    <div className="w-20 h-20 rounded-full bg-muted flex items-center justify-center mx-auto mb-6">
                      <FileText className="w-10 h-10 text-muted-foreground/30" />
                    </div>
                    <p className="text-lg font-black text-muted-foreground uppercase tracking-widest">Pipeline Empty</p>
                    <p className="text-sm text-muted-foreground font-medium mt-2">Initiate research above to start your content stream.</p>
                  </div>
                ) : (
                  [...drafts].filter(d => d.type !== "resource").sort((a, b) => b.createdAt - a.createdAt).map((draft) => {
                    const activeVersion = (draft.versions || []).find(v => v.id === draft.activeVersionId) || (draft.versions || [])[0];
                    if (!activeVersion) return null;
                    
                    const publishedSites = (draft.versions || [])
                      .filter(v => v && v.status === "published" && v.targetSiteId)
                      .map(v => {
                        const site = sites.find(s => s.id === v.targetSiteId);
                        return site?.name || site?.wpUrl.replace(/^https?:\/\//, '').replace(/\/$/, '') || "Unknown Site";
                      });
                    const uniquePublishedSites = Array.from(new Set(publishedSites));

                    return (
                      <div
                        key={draft.id}
                        className="bg-card rounded-3xl shadow-sm border border-border p-8 flex flex-col md:flex-row md:items-center justify-between hover:shadow-2xl hover:shadow-black/5 hover:border-primary/40 transition-all cursor-pointer group relative overflow-hidden"
                        onClick={() => onEdit(draft)}
                      >
                        <div className="absolute top-0 left-0 w-1.5 h-full bg-primary opacity-0 group-hover:opacity-100 transition-opacity" />
                        <div className="flex-1 min-w-0 pr-8">
                          <div className="flex flex-wrap items-center gap-3 mb-4">
                            {((activeVersion as any)?.status || (draft as any)?.status || "draft") === "published" ? (
                              <div className="flex items-center gap-1.5 text-[10px] font-black text-emerald-600 bg-emerald-50 px-3 py-1 rounded-lg uppercase tracking-widest border border-emerald-200">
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
                                <Globe className="w-3 h-3 text-primary" /> {siteName}
                              </div>
                            ))}

                            <div className="text-[10px] font-black text-muted-foreground uppercase tracking-widest ml-auto md:ml-0">
                              {new Date(activeVersion.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                            </div>
                          </div>
                          
                          <h4 className="text-xl font-black text-foreground mb-3 group-hover:text-primary transition-colors leading-tight truncate">
                            {activeVersion.title}
                          </h4>
                          <p className="text-sm text-muted-foreground font-semibold line-clamp-2 leading-relaxed opacity-80">
                            {activeVersion.excerpt}
                          </p>
                        </div>

                        <div className="mt-6 md:mt-0 flex items-center gap-6 shrink-0">
                          {((activeVersion as any)?.status || (draft as any)?.status) === "published" && activeVersion.publishedUrl && (
                            <a
                              href={activeVersion.publishedUrl}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg text-xs font-bold transition-all"
                            >
                              <ExternalLink className="w-3.5 h-3.5" /> View
                            </a>
                          )}
                          <div className="text-right hidden md:block">
                            <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-1">Versions</p>
                            <p className="text-xl font-black text-foreground leading-none">{(draft.versions || []).length}</p>
                          </div>
                          <div className="w-14 h-14 rounded-2xl bg-muted group-hover:bg-primary transition-all flex items-center justify-center text-muted-foreground group-hover:text-white shadow-xl border border-transparent group-hover:border-primary/20">
                            <ArrowRight className="w-6 h-6 transition-transform group-hover:translate-x-1" />
                          </div>
                          <button
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (window.confirm("Are you sure you want to delete this draft?")) {
                                try {
                                  const newDrafts = drafts.filter(d => d.id !== draft.id);
                                  setDrafts(newDrafts);
                                  if (auth.currentUser) {
                                    saveDraftsLocally(auth.currentUser.uid, newDrafts);
                                  }
                                } catch (error) {
                                  console.error("Failed to delete draft", error);
                                }
                              }
                            }}
                            className="w-14 h-14 rounded-2xl bg-destructive/10 text-destructive hover:bg-destructive hover:text-white transition-all flex items-center justify-center shadow-sm border border-destructive/20"
                            title="Delete Draft"
                          >
                            <Trash2 className="w-5 h-5" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </div>
        </div>

        {/* Sidebar - Trending Intelligence */}
        <aside className="w-full lg:w-96 shrink-0">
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
                      className="w-full bg-white border border-border rounded-xl px-3 py-2.5 text-xs font-bold outline-none focus:ring-2 focus:ring-primary/10"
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
                      className="w-full bg-white border border-border rounded-xl px-3 py-2.5 text-xs font-bold outline-none focus:ring-2 focus:ring-primary/10"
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
    </div>
  );
}
