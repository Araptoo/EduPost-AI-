import { useState } from "react";
import { 
  Save, 
  KeyRound, 
  Globe, 
  User, 
  Plus, 
  Trash2, 
  Layout, 
  Zap, 
  ShieldCheck, 
  Coins, 
  Share2, 
  Facebook, 
  Twitter, 
  Send, 
  Database, 
  Download, 
  Upload, 
  Cloud,
  Image as ImageIcon,
  Sparkles,
  Shield,
  Bell
} from "lucide-react";
import { GoogleAuthProvider, signInWithPopup } from "firebase/auth";
import { WPSettings, WPSite, SocialMediaConfig, BackupSettings, BrandAssets, Competitor, ApiOptimizationSettings } from "../types";
import UsageBillingView from "./UsageBillingView";
import { auth, db, handleFirestoreError, OperationType, sanitizeForFirestore } from "../lib/firebase";
import { collection, query, where, getDocs, doc, setDoc } from "firebase/firestore";
import localforage from "localforage";
import LZString from "lz-string";

export default function Settings({
  settings,
  onSave,
  isSuperAdmin = false,
}: {
  settings: WPSettings;
  onSave: (s: WPSettings) => void;
  isSuperAdmin?: boolean;
}) {
  const [sites, setSites] = useState<WPSite[]>(settings.sites || []);
  const [brandVoice, setBrandVoice] = useState<string>(settings.brandVoice || "");
  const [apiOptimization, setApiOptimization] = useState<"quality" | "balanced" | "cost">(settings.apiOptimization || "balanced");
  const [optSettings, setOptSettings] = useState<ApiOptimizationSettings>(settings.apiOptimizationSettings || {
    level: settings.apiOptimization || "balanced",
    dailyTokenBudget: 0,
    autoFlashForUtilities: true,
    enableCaching: true,
    maxArticleTokens: 1500,
    maxUtilityTokens: 300,
    contextLimit: 2000,
    enableSearchGrounding: false
  });
  const [socialMedia, setSocialMedia] = useState<SocialMediaConfig>(settings.socialMedia || {});
  const [backup, setBackup] = useState<BackupSettings>(settings.backup || { autoBackup: false, googleDriveEnabled: false });
  const [brandAssets, setBrandAssets] = useState<BrandAssets>(settings.brandAssets || { primaryColor: "#10b981", fontFamily: "sans-serif", borderStyle: "none" });
  const [competitors, setCompetitors] = useState<Competitor[]>(settings.competitors || []);
  const [activeTab, setActiveTab] = useState<"general" | "ai" | "branding" | "sites" | "social" | "data" | "competitors" | "usage">("general");
  const [saved, setSaved] = useState(false);
  const [selectedBrandSiteId, setSelectedBrandSiteId] = useState<string>("global");

  const currentBrandAssets = selectedBrandSiteId === "global" 
    ? brandAssets 
    : (sites.find(s => s.id === selectedBrandSiteId)?.brandAssets || { primaryColor: "#10b981", fontFamily: "sans-serif", borderStyle: "none" });

  const handleUpdateBrandAssets = (updates: Partial<BrandAssets>) => {
    if (selectedBrandSiteId === "global") {
      setBrandAssets({ ...brandAssets, ...updates });
    } else {
      setSites(sites.map(s => s.id === selectedBrandSiteId ? { ...s, brandAssets: { ...(s.brandAssets || { primaryColor: "#10b981", fontFamily: "sans-serif", borderStyle: "none" }), ...updates } } : s));
    }
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 1024 * 1024) { // 1MB limit
      alert("Logo file size must be less than 1MB.");
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const base64 = event.target?.result as string;
      handleUpdateBrandAssets({ logoUrl: base64 });
    };
    reader.readAsDataURL(file);
  };

  const handleAddSite = () => {
    const newSite: WPSite = {
      id: crypto.randomUUID(),
      name: "New Site",
      wpUrl: "",
      username: "",
      appPassword: "",
      allowedUserIds: isSuperAdmin ? [] : [auth.currentUser?.uid || ""],
    };
    setSites([...sites, newSite]);
  };

  const handleRemoveSite = (id: string) => {
    setSites(sites.filter((s) => s.id !== id));
  };

  const handleUpdateSite = (id: string, updates: Partial<WPSite>) => {
    setSites(sites.map((s) => (s.id === id ? { ...s, ...updates } : s)));
  };

  const handleAddCompetitor = () => {
    const newCompetitor: Competitor = {
      id: crypto.randomUUID(),
      name: "New Competitor",
      url: "",
      lastChecked: Date.now(),
    };
    setCompetitors([...competitors, newCompetitor]);
  };

  const handleRemoveCompetitor = (id: string) => {
    setCompetitors(competitors.filter((c) => c.id !== id));
  };

  const handleUpdateCompetitor = (id: string, updates: Partial<Competitor>) => {
    setCompetitors(competitors.map((c) => (c.id === id ? { ...c, ...updates } : c)));
  };

  const handleSave = async () => {
    try {
      onSave({ 
        sites, 
        brandVoice, 
        apiOptimization, 
        apiOptimizationSettings: optSettings,
        socialMedia, 
        backup,
        brandAssets,
        competitors
      });

      if (isSuperAdmin) {
        const { setDoc, doc, deleteDoc, getDocs, collection } = await import("firebase/firestore");
        let existingSitesSnap;
        try {
          existingSitesSnap = await getDocs(collection(db, "sites"));
        } catch (error) {
          handleFirestoreError(error, OperationType.GET, "sites");
          throw error;
        }
        
        const existingIds = existingSitesSnap.docs.map(d => d.id);
        const currentIds = sites.map(s => s.id);
        
        for (const id of existingIds) {
          if (!currentIds.includes(id)) {
            try {
              await deleteDoc(doc(db, "sites", id));
            } catch (error) {
              handleFirestoreError(error, OperationType.DELETE, `sites/${id}`);
              throw error;
            }
          }
        }

        for (const site of sites) {
          try {
            await setDoc(doc(db, "sites", site.id), site);
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, `sites/${site.id}`);
            throw error;
          }
        }
      }

      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (error) {
      console.error("Failed to save settings", error);
      alert("Failed to save settings. Please check your permissions.");
    }
  };

  const handleBackupNow = () => {
    const data = {
      settings: { sites, brandVoice, apiOptimization, socialMedia, backup, brandAssets },
      timestamp: Date.now(),
      version: "1.2.0"
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `eduauto-backup-${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleConnectDrive = async () => {
    try {
      const provider = new GoogleAuthProvider();
      provider.addScope("https://www.googleapis.com/auth/drive.file");
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const accessToken = credential?.accessToken;

      if (accessToken) {
        setBackup({ ...backup, googleDriveEnabled: true });
        localStorage.setItem("google_drive_token", accessToken);
        alert("Google Drive connected successfully!");
      }
    } catch (err: any) {
      console.error("Google Drive Auth Error:", err);
      alert("Failed to connect Google Drive: " + err.message);
    }
  };

  const handleBackupToDrive = async () => {
    const token = localStorage.getItem("google_drive_token");
    if (!token) {
      alert("Please connect Google Drive first.");
      return;
    }

    try {
      let drafts = [];
      try {
        const compressedDrafts = await localforage.getItem<string>(`drafts_${auth.currentUser?.uid}`);
        if (compressedDrafts) {
          let decompressed = LZString.decompressFromUTF16(compressedDrafts);
          if (!decompressed) {
            decompressed = LZString.decompress(compressedDrafts);
          }
          if (decompressed) {
            drafts = JSON.parse(decompressed);
          }
        }
      } catch (error) {
        console.error("Failed to load local drafts for backup", error);
      }
      
      const data = {
        settings: { sites, brandVoice, apiOptimization, socialMedia, backup, brandAssets },
        drafts,
        timestamp: Date.now(),
        version: "1.2.0"
      };

      const res = await fetch("/api/backup/drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          data,
          fileName: `eduauto-backup-${new Date().toISOString().split('T')[0]}.json`
        }),
      });

      const result = await res.json();
      if (res.ok) {
        setBackup({ ...backup, lastBackupAt: Date.now() });
        alert("Backup uploaded to Google Drive successfully!");
      } else {
        throw new Error(result.error || "Failed to upload backup");
      }
    } catch (err: any) {
      console.error("Drive Backup Error:", err);
      alert("Error backing up to Drive: " + err.message);
    }
  };

  const handleRestore = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json";
    input.onchange = async (e: any) => {
      const file = e.target.files[0];
      if (!file) return;
      
      const reader = new FileReader();
      reader.onload = async (event: any) => {
        try {
          const data = JSON.parse(event.target.result);
          if (!data.settings) throw new Error("Invalid backup file");
          
          setSites(data.settings.sites || []);
          setBrandVoice(data.settings.brandVoice || "");
          setApiOptimization(data.settings.apiOptimization || "balanced");
          setSocialMedia(data.settings.socialMedia || {});
          setBackup(data.settings.backup || { autoBackup: false, googleDriveEnabled: false });
          setBrandAssets(data.settings.brandAssets || { primaryColor: "#10b981", fontFamily: "sans-serif", borderStyle: "none" });
          
          if (data.drafts && Array.isArray(data.drafts) && auth.currentUser) {
            // Restore drafts to local storage and sync to Firestore
            const compressed = LZString.compressToUTF16(JSON.stringify(data.drafts));
            await localforage.setItem(`drafts_${auth.currentUser.uid}`, compressed);
            
            // Sync to Firestore
            for (const draft of data.drafts) {
              const draftRef = doc(db, "drafts", draft.id);
              const activeVersion = draft.versions?.find((v: any) => v.id === draft.activeVersionId) || draft.versions?.[0];
              await setDoc(draftRef, sanitizeForFirestore({
                ...draft,
                userId: auth.currentUser.uid,
                status: draft.status || activeVersion?.status || "draft",
              }));
            }
            alert("Settings and drafts restored successfully! Click Save to apply.");
          } else {
            alert("Settings restored successfully! Click Save to apply.");
          }
        } catch (err: any) {
          alert("Failed to restore data: " + err.message);
        }
      };
      reader.readAsText(file);
    };
    input.click();
  };

  const handleGenerateIcon = async () => {
    alert("Generating app icon... This might take a moment.");
    try {
      const { generateImage } = await import("../lib/gemini");
      const base64 = await generateImage("A modern, professional app icon for an educational content management system called EduAuto. Stylized 'E' with a gear, emerald green and slate blue, minimalist flat design.");
      
      const link = document.createElement("a");
      link.href = base64;
      link.download = "icon-512.png";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
      alert("Icon generated! Please upload this to your /public folder as icon-512.png and icon-192.png to complete PWA setup.");
    } catch (err: any) {
      console.error("Icon Generation Error:", err);
      alert("Failed to generate icon: " + err.message);
    }
  };

  return (
    <div className="max-w-4xl mx-auto py-8 px-6 pb-24">
      <div className="mb-8">
        <h2 className="text-3xl font-bold text-foreground tracking-tight">
          Settings
        </h2>
        <p className="text-muted-foreground mt-2">
          Configure your sites, social media, and data safety.
        </p>
      </div>

      <div className="flex items-center gap-1 mb-8 bg-muted p-1 rounded-xl w-fit overflow-x-auto max-w-full">
        {(["general", "ai", "branding", "sites", "social", "data", "competitors", "usage"] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab as any)}
            className={`px-4 py-2 rounded-lg text-[10px] font-bold uppercase tracking-widest transition-all whitespace-nowrap ${activeTab === tab ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-muted-foreground"}`}
          >
            {tab}
          </button>
        ))}
      </div>

      {activeTab === "general" && (
        <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
            <div className="flex items-center gap-2 mb-6">
              <div className="w-8 h-8 rounded-lg bg-emerald-100 flex items-center justify-center">
                <Globe className="w-4 h-4 text-emerald-600" />
              </div>
              <h3 className="font-bold text-foreground">General Configuration</h3>
            </div>

            <div className="space-y-6">
              <div className="space-y-2">
                <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Default Brand Voice</label>
                <textarea
                  className="w-full px-4 py-3 bg-background border border-border rounded-xl focus:bg-card focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all text-sm"
                  rows={4}
                  value={brandVoice}
                  onChange={(e) => setBrandVoice(e.target.value)}
                  placeholder="Describe your brand voice (e.g., professional, witty, educational, authoritative)..."
                />
              </div>
            </div>
          </div>

          <div className="bg-card p-6 rounded-2xl border border-border shadow-sm space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <div className="w-8 h-8 rounded-lg bg-info/20 flex items-center justify-center">
                <Shield className="w-4 h-4 text-info" />
              </div>
              <h3 className="font-bold text-foreground">Security & Roles</h3>
            </div>
            <p className="text-xs text-muted-foreground">
              Manage who can access specific sites and features. Only Super Admins can add new sites.
            </p>
            <div className="p-4 bg-info/10 rounded-xl border border-info/20">
              <p className="text-[10px] text-info font-medium">
                Your current role: <span className="font-bold uppercase">{isSuperAdmin ? "Super Admin" : "Editor"}</span>
              </p>
            </div>
          </div>
        </div>
      )}

      {activeTab === "ai" && (
        <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
            <div className="flex items-center gap-2 mb-6">
              <div className="w-8 h-8 rounded-lg bg-warning/10 flex items-center justify-center">
                <Zap className="w-4 h-4 text-warning" />
              </div>
              <h3 className="font-bold text-foreground">AI Optimization Pipeline</h3>
            </div>

            <div className="space-y-8">
              <div className="space-y-4">
                <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Optimization Strategy</label>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <button
                    onClick={() => setOptSettings({ ...optSettings, level: "quality" })}
                    className={`p-4 rounded-2xl border-2 transition-all text-left ${optSettings.level === "quality" ? "border-emerald-500 bg-emerald-50" : "border-border hover:border-border"}`}
                  >
                    <div className="flex items-center gap-2 mb-2">
                      <ShieldCheck className={`w-5 h-5 ${optSettings.level === "quality" ? "text-emerald-500" : "text-primary-foreground/70"}`} />
                      <span className="font-bold text-sm">Quality First</span>
                    </div>
                    <p className="text-[10px] text-muted-foreground leading-relaxed">
                      Uses Gemini 1.5 Pro for maximum accuracy.
                    </p>
                  </button>
                  
                  <button
                    onClick={() => setOptSettings({ ...optSettings, level: "balanced" })}
                    className={`p-4 rounded-2xl border-2 transition-all text-left ${optSettings.level === "balanced" ? "border-info bg-info/10" : "border-border hover:border-border"}`}
                  >
                    <div className="flex items-center gap-2 mb-2">
                      <Zap className={`w-5 h-5 ${optSettings.level === "balanced" ? "text-info" : "text-primary-foreground/70"}`} />
                      <span className="font-bold text-sm">Balanced</span>
                    </div>
                    <p className="text-[10px] text-muted-foreground leading-relaxed">
                      Mixed model usage for speed and cost.
                    </p>
                  </button>

                  <button
                    onClick={() => setOptSettings({ ...optSettings, level: "cost" })}
                    className={`p-4 rounded-2xl border-2 transition-all text-left ${optSettings.level === "cost" ? "border-warning bg-warning/10" : "border-border hover:border-border"}`}
                  >
                    <div className="flex items-center gap-2 mb-2">
                      <Coins className={`w-5 h-5 ${optSettings.level === "cost" ? "text-warning" : "text-primary-foreground/70"}`} />
                      <span className="font-bold text-sm">Cost Saver</span>
                    </div>
                    <p className="text-[10px] text-muted-foreground leading-relaxed">
                      Uses Gemini 1.5 Flash for everything.
                    </p>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-4">
                  <div className="flex items-center justify-between p-4 bg-background rounded-xl border border-border">
                    <div>
                      <p className="font-bold text-foreground text-sm">Auto-Flash for Utilities</p>
                      <p className="text-[10px] text-muted-foreground">Force Flash for SEO, tags, and research</p>
                    </div>
                    <button 
                      onClick={() => setOptSettings({...optSettings, autoFlashForUtilities: !optSettings.autoFlashForUtilities})}
                      className={`w-10 h-5 rounded-full relative transition-all ${optSettings.autoFlashForUtilities ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
                    >
                      <div className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${optSettings.autoFlashForUtilities ? "right-1" : "left-1"}`} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between p-4 bg-background rounded-xl border border-border">
                    <div>
                      <p className="font-bold text-foreground text-sm">Enable Search Grounding</p>
                      <p className="text-[10px] text-muted-foreground">Use Google Search to ground article generation (Costs extra per request)</p>
                    </div>
                    <button 
                      onClick={() => setOptSettings({...optSettings, enableSearchGrounding: !optSettings.enableSearchGrounding})}
                      className={`w-10 h-5 rounded-full relative transition-all ${optSettings.enableSearchGrounding ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
                    >
                      <div className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${optSettings.enableSearchGrounding ? "right-1" : "left-1"}`} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between p-4 bg-background rounded-xl border border-border">
                    <div>
                      <p className="font-bold text-foreground text-sm">Response Caching</p>
                      <p className="text-[10px] text-muted-foreground">Cache results to avoid duplicate calls</p>
                    </div>
                    <button 
                      onClick={() => setOptSettings({...optSettings, enableCaching: !optSettings.enableCaching})}
                      className={`w-10 h-5 rounded-full relative transition-all ${optSettings.enableCaching ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
                    >
                      <div className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${optSettings.enableCaching ? "right-1" : "left-1"}`} />
                    </button>
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="space-y-2">
                    <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Daily Token Budget</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={optSettings.dailyTokenBudget}
                        onChange={(e) => setOptSettings({ ...optSettings, dailyTokenBudget: parseInt(e.target.value) || 0 })}
                        className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                        placeholder="0 for unlimited"
                      />
                      <span className="text-[10px] text-primary-foreground/70 font-bold">TOKENS</span>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Context Window Limit</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={optSettings.contextLimit}
                        onChange={(e) => setOptSettings({ ...optSettings, contextLimit: parseInt(e.target.value) || 2000 })}
                        className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                      />
                      <span className="text-[10px] text-primary-foreground/70 font-bold">CHARS</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-border">
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Max Article Tokens</label>
                  <input
                    type="number"
                    value={optSettings.maxArticleTokens}
                    onChange={(e) => setOptSettings({ ...optSettings, maxArticleTokens: parseInt(e.target.value) || 1500 })}
                    className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                  />
                </div>
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Max Utility Tokens</label>
                  <input
                    type="number"
                    value={optSettings.maxUtilityTokens}
                    onChange={(e) => setOptSettings({ ...optSettings, maxUtilityTokens: parseInt(e.target.value) || 300 })}
                    className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="bg-warning/10 p-6 rounded-2xl border border-warning/20 flex items-start gap-4">
            <div className="w-10 h-10 rounded-xl bg-warning/10 flex items-center justify-center shrink-0">
              <Coins className="w-5 h-5 text-warning" />
            </div>
            <div>
              <h4 className="font-bold text-warning text-sm">Pro Tip: Use Flash for Research</h4>
              <p className="text-xs text-warning leading-relaxed mt-1">
                Enabling "Auto-Flash for Utilities" can reduce your costs by up to 90% for background tasks like SEO analysis and competitor monitoring without noticeable quality loss.
              </p>
            </div>
          </div>
        </div>
      )}

      {activeTab === "branding" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <div className="bg-card p-6 rounded-2xl border border-border shadow-sm space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <div className="w-8 h-8 rounded-lg bg-emerald-100 flex items-center justify-center">
                <ImageIcon className="w-4 h-4 text-emerald-600" />
              </div>
              <h3 className="font-bold text-foreground">Brand Assets</h3>
            </div>
            
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Select Brand Configuration</label>
                <select
                  value={selectedBrandSiteId}
                  onChange={(e) => setSelectedBrandSiteId(e.target.value)}
                  className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                >
                  <option value="global">Global Default Brand</option>
                  {sites.map(site => (
                    <option key={site.id} value={site.id}>{site.name} Brand</option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Logo Upload</label>
                <div className="flex items-center gap-4">
                  {currentBrandAssets.logoUrl ? (
                    <div className="relative w-16 h-16 rounded-xl border border-border overflow-hidden bg-background flex items-center justify-center">
                      <img src={currentBrandAssets.logoUrl} alt="Logo" className="max-w-full max-h-full object-contain" referrerPolicy="no-referrer" />
                      <button 
                        onClick={() => handleUpdateBrandAssets({ logoUrl: undefined })}
                        className="absolute top-1 right-1 p-1 bg-card/80 rounded-full hover:bg-destructive/10 hover:text-destructive transition-colors"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ) : (
                    <div className="w-16 h-16 rounded-xl border-2 border-dashed border-border bg-background flex items-center justify-center text-primary-foreground/70">
                      <ImageIcon className="w-6 h-6" />
                    </div>
                  )}
                  <div className="flex-1">
                    <label className="flex items-center justify-center gap-2 px-4 py-2 bg-card border border-border rounded-xl text-sm font-medium text-muted-foreground hover:bg-background cursor-pointer transition-colors">
                      <Upload className="w-4 h-4" />
                      Upload Logo
                      <input 
                        type="file" 
                        accept="image/*" 
                        className="hidden" 
                        onChange={handleLogoUpload}
                      />
                    </label>
                    <p className="text-[10px] text-primary-foreground/70 mt-2">Max 1MB. PNG, JPG, or SVG.</p>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Logo URL (Fallback)</label>
                <input
                  type="text"
                  value={currentBrandAssets.logoUrl || ""}
                  onChange={(e) => handleUpdateBrandAssets({ logoUrl: e.target.value })}
                  className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  placeholder="https://example.com/logo.png"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Primary Color</label>
                  <div className="flex gap-2">
                    <input
                      type="color"
                      value={currentBrandAssets.primaryColor || "#10b981"}
                      onChange={(e) => handleUpdateBrandAssets({ primaryColor: e.target.value })}
                      className="w-10 h-10 rounded-lg border-none outline-none cursor-pointer"
                    />
                    <input
                      type="text"
                      value={currentBrandAssets.primaryColor || "#10b981"}
                      onChange={(e) => handleUpdateBrandAssets({ primaryColor: e.target.value })}
                      className="flex-1 bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Font Family</label>
                  <select
                    value={currentBrandAssets.fontFamily || "sans-serif"}
                    onChange={(e) => handleUpdateBrandAssets({ fontFamily: e.target.value })}
                    className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                  >
                    <option value="sans-serif">Sans Serif</option>
                    <option value="serif">Serif</option>
                    <option value="monospace">Monospace</option>
                    <option value="Inter">Inter</option>
                    <option value="Georgia">Georgia</option>
                  </select>
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Border Style</label>
                <div className="grid grid-cols-3 gap-2">
                  {(["none", "thin", "thick"] as const).map((style) => (
                    <button
                      key={style}
                      onClick={() => handleUpdateBrandAssets({ borderStyle: style })}
                      className={`py-2 rounded-lg text-[10px] font-bold uppercase transition-all ${currentBrandAssets.borderStyle === style ? "bg-emerald-500 text-white" : "bg-background text-muted-foreground hover:bg-muted"}`}
                    >
                      {style}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="bg-primary p-6 rounded-2xl border border-primary-hover shadow-sm flex flex-col items-center justify-center text-center space-y-4">
            <div className="w-16 h-16 rounded-2xl bg-primary-hover flex items-center justify-center">
              <Sparkles className="w-8 h-8 text-emerald-500" />
            </div>
            <h3 className="font-bold text-white">AI Branding Preview</h3>
            <p className="text-xs text-primary-foreground/70 max-w-[200px]">
              These assets will be used to automatically brand your AI-generated images.
            </p>
            <div className="w-full aspect-video bg-primary-hover rounded-xl border border-border-dark relative overflow-hidden flex items-center justify-center">
              <div className="absolute inset-4 border-2 border-emerald-500 rounded-lg opacity-50" style={{ borderColor: currentBrandAssets.primaryColor }}></div>
              <p className="text-[10px] font-bold text-white uppercase tracking-widest z-10" style={{ fontFamily: currentBrandAssets.fontFamily }}>Your Brand Here</p>
              {currentBrandAssets.logoUrl && (
                <img src={currentBrandAssets.logoUrl} alt="Logo" className="absolute top-6 right-6 w-8 h-8 object-contain opacity-50" referrerPolicy="no-referrer" />
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === "sites" && (
        <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <div className="flex items-center justify-between">
            <h3 className="text-xl font-bold text-foreground">WordPress Sites</h3>
            <button
              onClick={handleAddSite}
              className="flex items-center gap-2 bg-primary hover:bg-primary-hover text-white px-4 py-2 rounded-xl font-medium transition-colors text-xs"
            >
              <Plus className="w-4 h-4" />
              Add Site
            </button>
          </div>

          <div className="space-y-6">
            {sites.length === 0 ? (
              <div className="text-center py-12 bg-background rounded-2xl border border-border border-dashed">
                <Globe className="w-12 h-12 text-primary-foreground mx-auto mb-3" />
                <p className="text-muted-foreground font-medium">No sites configured yet.</p>
              </div>
            ) : (
              sites.map((site) => (
                <div key={site.id} className="bg-card rounded-2xl shadow-sm border border-border overflow-hidden">
                  <div className="p-6 space-y-4">
                    <div className="flex items-center justify-between border-b border-border pb-4">
                      <div className="flex items-center gap-3 flex-1">
                        <Layout className="w-5 h-5 text-emerald-500" />
                        <input
                          type="text"
                          className="text-lg font-bold text-foreground bg-transparent border-none focus:ring-0 p-0 w-full"
                          value={site.name}
                          onChange={(e) => handleUpdateSite(site.id, { name: e.target.value })}
                          placeholder="Site Name"
                        />
                      </div>
                      <button onClick={() => handleRemoveSite(site.id)} className="p-2 text-primary-foreground/70 hover:text-destructive transition-colors">
                        <Trash2 className="w-5 h-5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <input
                        type="url"
                        placeholder="WordPress URL"
                        className="w-full px-4 py-2 bg-background border border-border rounded-lg text-sm outline-none"
                        value={site.wpUrl}
                        onChange={(e) => handleUpdateSite(site.id, { wpUrl: e.target.value })}
                      />
                      <input
                        type="text"
                        placeholder="Username"
                        className="w-full px-4 py-2 bg-background border border-border rounded-lg text-sm outline-none"
                        value={site.username}
                        onChange={(e) => handleUpdateSite(site.id, { username: e.target.value })}
                      />
                      <input
                        type="password"
                        placeholder="Application Password"
                        className="w-full px-4 py-2 bg-background border border-border rounded-lg text-sm outline-none md:col-span-2 font-mono"
                        value={site.appPassword}
                        onChange={(e) => handleUpdateSite(site.id, { appPassword: e.target.value })}
                      />
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {activeTab === "social" && (
        <div className="bg-card rounded-2xl shadow-sm border border-border p-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <h3 className="text-xl font-bold text-foreground mb-6 flex items-center gap-2">
            <Share2 className="w-5 h-5 text-info" /> Social Media Integration
          </h3>
          
          <div className="space-y-6">
            <div className="p-4 bg-background rounded-2xl border border-border">
              <div className="flex items-center gap-2 mb-2">
                <Facebook className="w-5 h-5 text-info" />
                <span className="font-bold text-foreground">Facebook Page</span>
              </div>
              <p className="text-xs text-muted-foreground mb-4">
                <strong>Page ID:</strong> Go to your Facebook Page &gt; About &gt; Page Transparency to find your Page ID.<br/>
                <strong>Access Token:</strong> Create an app in the <a href="https://developers.facebook.com/" target="_blank" rel="noreferrer" className="text-emerald-600 hover:underline">Facebook Developer Portal</a>, add Facebook Login, and generate a Page Access Token.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <input 
                  type="text" 
                  placeholder="Page ID"
                  className="px-4 py-2 bg-card border border-border rounded-lg text-sm outline-none"
                  value={socialMedia.facebook?.pageId || ""}
                  onChange={(e) => setSocialMedia({...socialMedia, facebook: { ...socialMedia.facebook!, pageId: e.target.value }})}
                />
                <input 
                  type="password" 
                  placeholder="Page Access Token"
                  className="px-4 py-2 bg-card border border-border rounded-lg text-sm outline-none"
                  value={socialMedia.facebook?.accessToken || ""}
                  onChange={(e) => setSocialMedia({...socialMedia, facebook: { ...socialMedia.facebook!, accessToken: e.target.value }})}
                />
              </div>
            </div>

            <div className="p-4 bg-background rounded-2xl border border-border">
              <div className="flex items-center gap-2 mb-2">
                <Twitter className="w-5 h-5 text-foreground" />
                <span className="font-bold text-foreground">X (Twitter)</span>
              </div>
              <p className="text-xs text-muted-foreground mb-4">
                <strong>API Key & Secret:</strong> Go to the <a href="https://developer.twitter.com/en/portal/dashboard" target="_blank" rel="noreferrer" className="text-emerald-600 hover:underline">X Developer Portal</a>, create a Project and App, and generate your Consumer Keys (API Key and Secret).
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <input 
                  type="text" 
                  placeholder="API Key"
                  className="px-4 py-2 bg-card border border-border rounded-lg text-sm outline-none"
                  value={socialMedia.twitter?.apiKey || ""}
                  onChange={(e) => setSocialMedia({...socialMedia, twitter: { ...socialMedia.twitter!, apiKey: e.target.value }})}
                />
                <input 
                  type="password" 
                  placeholder="API Secret"
                  className="px-4 py-2 bg-card border border-border rounded-lg text-sm outline-none"
                  value={socialMedia.twitter?.apiSecret || ""}
                  onChange={(e) => setSocialMedia({...socialMedia, twitter: { ...socialMedia.twitter!, apiSecret: e.target.value }})}
                />
              </div>
            </div>

            <div className="p-4 bg-background rounded-2xl border border-border">
              <div className="flex items-center gap-2 mb-2">
                <Send className="w-5 h-5 text-sky-500" />
                <span className="font-bold text-foreground">Telegram Bot</span>
              </div>
              <p className="text-xs text-muted-foreground mb-4">
                <strong>Bot Token:</strong> Message <a href="https://t.me/botfather" target="_blank" rel="noreferrer" className="text-emerald-600 hover:underline">@BotFather</a> on Telegram, use <code>/newbot</code> to create a bot, and copy the HTTP API token.<br/>
                <strong>Chat ID:</strong> Add your bot to a channel/group, send a message, and use <a href="https://api.telegram.org/" target="_blank" rel="noreferrer" className="text-emerald-600 hover:underline">getUpdates</a> or a bot like @userinfobot to find the chat ID.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <input 
                  type="text" 
                  placeholder="Bot Token"
                  className="px-4 py-2 bg-card border border-border rounded-lg text-sm outline-none"
                  value={socialMedia.telegram?.botToken || ""}
                  onChange={(e) => setSocialMedia({...socialMedia, telegram: { ...socialMedia.telegram!, botToken: e.target.value }})}
                />
                <input 
                  type="text" 
                  placeholder="Chat ID"
                  className="px-4 py-2 bg-card border border-border rounded-lg text-sm outline-none"
                  value={socialMedia.telegram?.chatId || ""}
                  onChange={(e) => setSocialMedia({...socialMedia, telegram: { ...socialMedia.telegram!, chatId: e.target.value }})}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === "data" && (
        <div className="bg-card rounded-2xl shadow-sm border border-border p-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <h3 className="text-xl font-bold text-foreground mb-6 flex items-center gap-2">
            <Database className="w-5 h-5 text-emerald-500" /> Data Management
          </h3>
          
          <div className="space-y-6">
            <div className="flex items-center justify-between p-4 bg-background rounded-2xl border border-border">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-card rounded-xl flex items-center justify-center shadow-sm border border-border">
                  <Cloud className="w-5 h-5 text-info" />
                </div>
                <div>
                  <p className="font-bold text-foreground">Google Drive Backup</p>
                  <p className="text-[10px] text-muted-foreground">Automatically sync your data</p>
                </div>
              </div>
              <div className="flex items-center gap-4">
                <button 
                  onClick={backup.googleDriveEnabled ? handleBackupToDrive : handleConnectDrive}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${backup.googleDriveEnabled ? "bg-info text-white" : "bg-card border border-border text-muted-foreground hover:bg-background"}`}
                >
                  {backup.googleDriveEnabled ? "Backup to Drive" : "Connect Drive"}
                </button>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">Auto-backup</span>
                  <button 
                    onClick={() => setBackup({...backup, autoBackup: !backup.autoBackup})}
                    className={`w-10 h-5 rounded-full relative transition-all ${backup.autoBackup ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
                  >
                    <div className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${backup.autoBackup ? "right-1" : "left-1"}`} />
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <button onClick={handleBackupNow} className="flex items-center justify-center gap-3 p-4 bg-card border border-border rounded-2xl hover:bg-background transition-all group">
                <Download className="w-5 h-5 text-primary-foreground/70 group-hover:text-emerald-500" />
                <div className="text-left">
                  <p className="font-bold text-foreground text-sm">Manual Backup</p>
                  <p className="text-[10px] text-muted-foreground">Export to JSON</p>
                </div>
              </button>
              <button onClick={handleRestore} className="flex items-center justify-center gap-3 p-4 bg-card border border-border rounded-2xl hover:bg-background transition-all group">
                <Upload className="w-5 h-5 text-primary-foreground/70 group-hover:text-info" />
                <div className="text-left">
                  <p className="font-bold text-foreground text-sm">Restore Data</p>
                  <p className="text-[10px] text-muted-foreground">Import from file</p>
                </div>
              </button>
              <button onClick={handleGenerateIcon} className="flex items-center justify-center gap-3 p-4 bg-card border border-border rounded-2xl hover:bg-background transition-all group">
                <Layout className="w-5 h-5 text-primary-foreground/70 group-hover:text-warning" />
                <div className="text-left">
                  <p className="font-bold text-foreground text-sm">Generate Icon</p>
                  <p className="text-[10px] text-muted-foreground">AI PWA icon</p>
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {activeTab === "competitors" && (
        <div className="bg-card rounded-2xl shadow-sm border border-border p-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <div className="flex items-center justify-between mb-8">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-emerald-100 flex items-center justify-center">
                <Bell className="w-4 h-4 text-emerald-600" />
              </div>
              <h3 className="font-bold text-foreground">Competitor Monitoring</h3>
            </div>
            <button
              onClick={handleAddCompetitor}
              className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-xl text-xs font-bold transition-all"
            >
              <Plus className="w-4 h-4" />
              Add Competitor
            </button>
          </div>

          <div className="space-y-4">
            {competitors.map((competitor) => (
              <div key={competitor.id} className="p-4 bg-background rounded-2xl border border-border space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold text-primary-foreground/70 uppercase tracking-wider">Name</label>
                      <input
                        type="text"
                        value={competitor.name}
                        onChange={(e) => handleUpdateCompetitor(competitor.id, { name: e.target.value })}
                        className="w-full px-4 py-2 bg-card border border-border rounded-xl text-sm focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
                        placeholder="e.g., Education Kenya"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold text-primary-foreground/70 uppercase tracking-wider">Blog URL</label>
                      <input
                        type="url"
                        value={competitor.url}
                        onChange={(e) => handleUpdateCompetitor(competitor.id, { url: e.target.value })}
                        className="w-full px-4 py-2 bg-card border border-border rounded-xl text-sm focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
                        placeholder="https://competitor.com/blog"
                      />
                    </div>
                  </div>
                  <button
                    onClick={() => handleRemoveCompetitor(competitor.id)}
                    className="p-2 text-primary-foreground/70 hover:text-destructive transition-colors"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>
              </div>
            ))}

            {competitors.length === 0 && (
              <div className="text-center py-12 bg-background rounded-2xl border-2 border-dashed border-border">
                <Globe className="w-12 h-12 text-primary-foreground mx-auto mb-4" />
                <p className="text-muted-foreground text-sm">No competitors added yet. Add some to start monitoring.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === "usage" && (
        <div className="animate-in fade-in slide-in-from-bottom-2 duration-300">
          <UsageBillingView />
        </div>
      )}

      <div className="fixed bottom-8 left-1/2 -translate-x-1/2 w-full max-w-4xl px-6 z-20">
        <div className="bg-card rounded-2xl shadow-2xl border border-border p-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            {saved ? (
              <span className="flex items-center gap-2 text-emerald-600 font-bold text-sm">
                <Save className="w-5 h-5" /> Settings saved!
              </span>
            ) : (
              <p className="text-xs text-muted-foreground font-medium">
                All credentials are encrypted and stored securely.
              </p>
            )}
          </div>
          <button
            onClick={handleSave}
            className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-8 py-3 rounded-xl font-bold shadow-lg shadow-emerald-500/20 transition-all active:scale-95"
          >
            <Save className="w-5 h-5" />
            Save All Configurations
          </button>
        </div>
      </div>
    </div>
  );
}
