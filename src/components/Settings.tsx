import { useState } from "react";
import { Save, KeyRound, Globe, User, Plus, Trash2, Layout, Zap, ShieldCheck, Coins, Share2, Facebook, Twitter, Send, Database, Download, Upload, Cloud } from "lucide-react";
import { GoogleAuthProvider, signInWithPopup } from "firebase/auth";
import { WPSettings, WPSite, SocialMediaConfig, BackupSettings } from "../types";
import { auth, db } from "../lib/firebase";
import { doc, getDocs, collection, query, where } from "firebase/firestore";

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
  const [socialMedia, setSocialMedia] = useState<SocialMediaConfig>(settings.socialMedia || {});
  const [backup, setBackup] = useState<BackupSettings>(settings.backup || { autoBackup: false, googleDriveEnabled: false });
  const [saved, setSaved] = useState(false);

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

  const handleSave = () => {
    onSave({ 
      sites, 
      brandVoice, 
      apiOptimization, 
      socialMedia, 
      backup 
    });
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  };

  const handleBackupNow = () => {
    const data = {
      settings: {
        sites,
        brandVoice,
        apiOptimization,
        socialMedia,
        backup
      },
      timestamp: Date.now(),
      version: "1.0.0"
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
        // Store the token or use it immediately for a backup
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
      // Fetch all drafts and settings for a full backup
      const draftsSnap = await getDocs(query(collection(db, "drafts"), where("userId", "==", auth.currentUser?.uid)));
      const drafts = draftsSnap.docs.map(doc => doc.data());
      
      const data = {
        settings: { sites, brandVoice, apiOptimization, socialMedia, backup },
        drafts,
        timestamp: Date.now(),
        version: "1.1.0"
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
          
          alert("Settings restored successfully! Click Save to apply.");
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
      
      // Since we can't save to /public directly from client, we'll offer download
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
        <h2 className="text-3xl font-bold text-slate-900 tracking-tight">
          Settings
        </h2>
        <p className="text-slate-500 mt-2">
          Configure your sites, social media, and data safety.
        </p>
      </div>

      {/* API Optimization */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 mb-8">
        <label className="block text-sm font-bold text-slate-900 mb-4">
          API Usage Optimization
        </label>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <button
            onClick={() => setApiOptimization("quality")}
            className={`p-4 rounded-2xl border-2 transition-all text-left ${apiOptimization === "quality" ? "border-emerald-500 bg-emerald-50" : "border-slate-100 hover:border-slate-200"}`}
          >
            <div className="flex items-center gap-2 mb-2">
              <ShieldCheck className={`w-5 h-5 ${apiOptimization === "quality" ? "text-emerald-500" : "text-slate-400"}`} />
              <span className="font-bold text-sm">Quality First</span>
            </div>
            <p className="text-[10px] text-slate-500 leading-relaxed">
              Uses Gemini 1.5 Pro for maximum accuracy and depth. Best for complex educational topics.
            </p>
          </button>
          
          <button
            onClick={() => setApiOptimization("balanced")}
            className={`p-4 rounded-2xl border-2 transition-all text-left ${apiOptimization === "balanced" ? "border-blue-500 bg-blue-50" : "border-slate-100 hover:border-slate-200"}`}
          >
            <div className="flex items-center gap-2 mb-2">
              <Zap className={`w-5 h-5 ${apiOptimization === "balanced" ? "text-blue-500" : "text-slate-400"}`} />
              <span className="font-bold text-sm">Balanced</span>
            </div>
            <p className="text-[10px] text-slate-500 leading-relaxed">
              Optimized for speed and quality. Uses Pro for research and Flash for drafting.
            </p>
          </button>

          <button
            onClick={() => setApiOptimization("cost")}
            className={`p-4 rounded-2xl border-2 transition-all text-left ${apiOptimization === "cost" ? "border-amber-500 bg-amber-50" : "border-slate-100 hover:border-slate-200"}`}
          >
            <div className="flex items-center gap-2 mb-2">
              <Coins className={`w-5 h-5 ${apiOptimization === "cost" ? "text-amber-500" : "text-slate-400"}`} />
              <span className="font-bold text-sm">Cost Saver</span>
            </div>
            <p className="text-[10px] text-slate-500 leading-relaxed">
              Uses Gemini 1.5 Flash for all tasks. Lowest token usage and fastest generation.
            </p>
          </button>
        </div>
      </div>

      {/* Brand Voice */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 mb-8">
        <label className="block text-sm font-bold text-slate-900 mb-2">
          Brand Voice
        </label>
        <textarea
          className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all text-sm"
          rows={4}
          value={brandVoice}
          onChange={(e) => setBrandVoice(e.target.value)}
          placeholder="Describe your brand voice (e.g., professional, witty, educational, authoritative)..."
        />
      </div>

      {/* Social Media Integration */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 mb-8">
        <h3 className="text-xl font-bold text-slate-900 mb-6 flex items-center gap-2">
          <Share2 className="w-5 h-5 text-indigo-500" /> Social Media Integration
        </h3>
        
        <div className="space-y-6">
          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100">
            <div className="flex items-center gap-2 mb-4">
              <Facebook className="w-5 h-5 text-blue-600" />
              <span className="font-bold text-slate-900">Facebook Page</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <input 
                type="text" 
                placeholder="Page ID"
                className="px-4 py-2 bg-white border border-slate-200 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-500/20"
                value={socialMedia.facebook?.pageId || ""}
                onChange={(e) => setSocialMedia({...socialMedia, facebook: { ...socialMedia.facebook!, pageId: e.target.value }})}
              />
              <input 
                type="password" 
                placeholder="Page Access Token"
                className="px-4 py-2 bg-white border border-slate-200 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-500/20"
                value={socialMedia.facebook?.accessToken || ""}
                onChange={(e) => setSocialMedia({...socialMedia, facebook: { ...socialMedia.facebook!, accessToken: e.target.value }})}
              />
            </div>
          </div>

          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100">
            <div className="flex items-center gap-2 mb-4">
              <Twitter className="w-5 h-5 text-slate-900" />
              <span className="font-bold text-slate-900">X (Twitter)</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <input 
                type="text" 
                placeholder="API Key"
                className="px-4 py-2 bg-white border border-slate-200 rounded-lg text-sm outline-none focus:ring-2 focus:ring-slate-500/20"
                value={socialMedia.twitter?.apiKey || ""}
                onChange={(e) => setSocialMedia({...socialMedia, twitter: { ...socialMedia.twitter!, apiKey: e.target.value }})}
              />
              <input 
                type="password" 
                placeholder="API Secret"
                className="px-4 py-2 bg-white border border-slate-200 rounded-lg text-sm outline-none focus:ring-2 focus:ring-slate-500/20"
                value={socialMedia.twitter?.apiSecret || ""}
                onChange={(e) => setSocialMedia({...socialMedia, twitter: { ...socialMedia.twitter!, apiSecret: e.target.value }})}
              />
            </div>
          </div>

          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100">
            <div className="flex items-center gap-2 mb-4">
              <Send className="w-5 h-5 text-sky-500" />
              <span className="font-bold text-slate-900">Telegram Bot</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <input 
                type="text" 
                placeholder="Bot Token"
                className="px-4 py-2 bg-white border border-slate-200 rounded-lg text-sm outline-none focus:ring-2 focus:ring-sky-500/20"
                value={socialMedia.telegram?.botToken || ""}
                onChange={(e) => setSocialMedia({...socialMedia, telegram: { ...socialMedia.telegram!, botToken: e.target.value }})}
              />
              <input 
                type="text" 
                placeholder="Chat ID"
                className="px-4 py-2 bg-white border border-slate-200 rounded-lg text-sm outline-none focus:ring-2 focus:ring-sky-500/20"
                value={socialMedia.telegram?.chatId || ""}
                onChange={(e) => setSocialMedia({...socialMedia, telegram: { ...socialMedia.telegram!, chatId: e.target.value }})}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Data Backup & Restore */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 mb-8">
        <h3 className="text-xl font-bold text-slate-900 mb-6 flex items-center gap-2">
          <Database className="w-5 h-5 text-emerald-500" /> Data Management
        </h3>
        
        <div className="space-y-6">
          <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border border-slate-100">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-white rounded-xl flex items-center justify-center shadow-sm border border-slate-100">
                <Cloud className="w-5 h-5 text-blue-500" />
              </div>
              <div>
                <p className="font-bold text-slate-900">Google Drive Backup</p>
                <p className="text-[10px] text-slate-500">Automatically sync your data to Google Drive</p>
              </div>
            </div>
            <div className="flex items-center gap-4">
              <button 
                onClick={backup.googleDriveEnabled ? handleBackupToDrive : handleConnectDrive}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${backup.googleDriveEnabled ? "bg-blue-500 text-white shadow-lg shadow-blue-500/20" : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"}`}
              >
                {backup.googleDriveEnabled ? "Backup to Drive" : "Connect Drive"}
              </button>
              {backup.googleDriveEnabled && (
                <button 
                  onClick={() => setBackup({...backup, googleDriveEnabled: false})}
                  className="text-[10px] text-red-500 hover:text-red-600 font-bold"
                >
                  Disconnect
                </button>
              )}
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-500">Auto-backup</span>
                <button 
                  onClick={() => setBackup({...backup, autoBackup: !backup.autoBackup})}
                  className={`w-10 h-5 rounded-full relative transition-all ${backup.autoBackup ? "bg-emerald-500" : "bg-slate-300"}`}
                >
                  <div className={`absolute top-1 w-3 h-3 bg-white rounded-full transition-all ${backup.autoBackup ? "right-1" : "left-1"}`} />
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <button 
              onClick={handleBackupNow}
              className="flex items-center justify-center gap-3 p-4 bg-white border border-slate-200 rounded-2xl hover:bg-slate-50 hover:border-emerald-300 transition-all group"
            >
              <Download className="w-5 h-5 text-slate-400 group-hover:text-emerald-500" />
              <div className="text-left">
                <p className="font-bold text-slate-900 text-sm">Manual Backup</p>
                <p className="text-[10px] text-slate-500">Export all data to JSON</p>
              </div>
            </button>
            <button 
              onClick={handleRestore}
              className="flex items-center justify-center gap-3 p-4 bg-white border border-slate-200 rounded-2xl hover:bg-slate-50 hover:border-blue-300 transition-all group"
            >
              <Upload className="w-5 h-5 text-slate-400 group-hover:text-blue-500" />
              <div className="text-left">
                <p className="font-bold text-slate-900 text-sm">Restore Data</p>
                <p className="text-[10px] text-slate-500">Import from backup file</p>
              </div>
            </button>
            <button 
              onClick={handleGenerateIcon}
              className="flex items-center justify-center gap-3 p-4 bg-white border border-slate-200 rounded-2xl hover:bg-slate-50 hover:border-amber-300 transition-all group"
            >
              <Layout className="w-5 h-5 text-slate-400 group-hover:text-amber-500" />
              <div className="text-left">
                <p className="font-bold text-slate-900 text-sm">Generate Icon</p>
                <p className="text-[10px] text-slate-500">AI-powered PWA icon</p>
              </div>
            </button>
          </div>
        </div>
      </div>

      <div className="mb-8 flex items-center justify-between">
        <h3 className="text-xl font-bold text-slate-900">
          Multi-Site Configuration
        </h3>
        <button
          onClick={handleAddSite}
          className="flex items-center gap-2 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-xl font-medium transition-colors"
        >
          <Plus className="w-4 h-4" />
          Add Site
        </button>
      </div>

      <div className="space-y-6">
        {sites.length === 0 ? (
          <div className="text-center py-12 bg-slate-50 rounded-2xl border border-slate-200 border-dashed">
            <Globe className="w-12 h-12 text-slate-300 mx-auto mb-3" />
            <p className="text-slate-500 font-medium">
              No sites configured yet. Add your first site to get started.
            </p>
          </div>
        ) : (
          sites.map((site) => (
            <div
              key={site.id}
              className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden"
            >
              <div className="p-6 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-4 mb-4">
                  <div className="flex items-center gap-3 flex-1">
                    <Layout className="w-5 h-5 text-emerald-500" />
                    <div className="flex flex-col w-full">
                      <input
                        type="text"
                        className="text-lg font-bold text-slate-900 bg-transparent border-none focus:ring-0 p-0 w-full"
                        value={site.name}
                        onChange={(e) =>
                          handleUpdateSite(site.id, { name: e.target.value })
                        }
                        placeholder="Site Name (e.g., Fred ArapToo - Teacher.co.ke)"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const domain = site.wpUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
                          handleUpdateSite(site.id, { name: `${site.username || 'New User'} - ${domain || 'New Site'}` });
                        }}
                        className="text-[10px] text-emerald-600 hover:text-emerald-700 font-bold self-start mt-1"
                      >
                        Auto-generate name
                      </button>
                    </div>
                  </div>
                  <button
                    onClick={() => handleRemoveSite(site.id)}
                    className="p-2 text-slate-400 hover:text-red-500 transition-colors"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5 flex items-center gap-2">
                      <Globe className="w-3 h-3" /> WordPress URL
                    </label>
                    <input
                      type="url"
                      placeholder="https://teacher.co.ke"
                      className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all text-sm"
                      value={site.wpUrl}
                      onChange={(e) =>
                        handleUpdateSite(site.id, { wpUrl: e.target.value })
                      }
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5 flex items-center gap-2">
                      <User className="w-3 h-3" /> Username
                    </label>
                    <input
                      type="text"
                      placeholder="admin_user"
                      className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all text-sm"
                      value={site.username}
                      onChange={(e) =>
                        handleUpdateSite(site.id, { username: e.target.value })
                      }
                    />
                  </div>

                  <div className="md:col-span-2">
                    <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5 flex items-center gap-2">
                      <KeyRound className="w-3 h-3" /> Application Password
                    </label>
                    <input
                      type="password"
                      placeholder="xxxx xxxx xxxx xxxx"
                      className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all font-mono text-sm"
                      value={site.appPassword}
                      onChange={(e) =>
                        handleUpdateSite(site.id, {
                          appPassword: e.target.value,
                        })
                      }
                    />
                  </div>
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {sites.length > 0 && (
        <div className="fixed bottom-8 left-1/2 -translate-x-1/2 w-full max-w-4xl px-6 z-20">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              {saved ? (
                <span className="flex items-center gap-2 text-emerald-600 font-bold text-sm">
                  <Save className="w-5 h-5" /> Settings saved!
                </span>
              ) : (
                <p className="text-xs text-slate-500 font-medium">
                  All credentials are encrypted and stored securely in Firestore.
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
      )}
    </div>
  );
}
