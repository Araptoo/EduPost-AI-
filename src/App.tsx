import React, { useState, useEffect, Component } from "react";
import {
  Settings as SettingsIcon,
  LayoutDashboard,
  PenTool,
  ChevronLeft,
  ChevronRight,
  Menu,
  LogIn,
  LogOut,
  User as UserIcon,
  Loader2,
  X,
  Calendar,
  Target,
  Users,
  BarChart3,
  History,
  Activity,
  Download,
  Upload,
  HelpCircle,
  Sparkles
} from "lucide-react";
import { 
  onAuthStateChanged, 
  signInWithPopup, 
  signOut, 
  User as FirebaseUser 
} from "firebase/auth";
import { 
  collection, 
  query, 
  where, 
  onSnapshot, 
  doc, 
  setDoc, 
  deleteDoc,
  collectionGroup,
  getDoc,
  getDocs,
  orderBy,
  limit,
  documentId
} from "firebase/firestore";
import { auth, db, googleProvider, handleFirestoreError, OperationType, storage } from "./lib/firebase";
import { ref, uploadString, getDownloadURL } from "firebase/storage";
import { motion, AnimatePresence } from "framer-motion";
import Dashboard from "./components/Dashboard";
import CalendarView from "./components/CalendarView";
import Settings from "./components/Settings";
import ArticleEditor from "./components/ArticleEditor";
import CompetitorGapAnalysis from "./components/CompetitorGapAnalysis";
import TeamCollaboration from "./components/TeamCollaboration";
import PerformanceAnalytics from "./components/PerformanceAnalytics";
import ActivityLogView from "./components/ActivityLogView";
import ApiUsageView from "./components/ApiUsageView";
import PersonaManagement from "./components/PersonaManagement";
import BulkGenerator from "./components/BulkGenerator";
import ResourceGenerator from "./components/ResourceGenerator";
import StandaloneBranding from "./components/StandaloneBranding";
import LoadingScreen from "./components/LoadingScreen";
import Help from "./components/Help";
import { ArticleDraft, WPSettings, TeamMember, AppUser, ArticleVersion, WPSite, Persona } from "./types";
import { logActivity } from "./lib/activity";
import localforage from "localforage";
import { optimizeBase64Image } from "./lib/imageUtils";
import { saveDraftsLocally, loadDraftsLocally } from "./lib/storage";

// Helper to remove undefined values before saving to Firestore
const sanitizeForFirestore = (obj: any): any => {
  if (obj === undefined) return null;
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    return obj.map(item => sanitizeForFirestore(item));
  }
  const sanitized: any = {};
  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      sanitized[key] = sanitizeForFirestore(obj[key]);
    }
  }
  return sanitized;
};

class ErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      let errorMessage = "Something went wrong.";
      try {
        const parsed = JSON.parse(this.state.error?.message || "{}");
        if (parsed.error) {
          errorMessage = `Firestore Error: ${parsed.error} (${parsed.operationType} on ${parsed.path})`;
        }
      } catch (e) {
        errorMessage = this.state.error?.message || errorMessage;
      }

      return (
        <div className="h-screen w-screen flex flex-col items-center justify-center bg-background p-6 text-center">
          <div className="max-w-md w-full bg-card rounded-3xl shadow-2xl border border-border p-10">
            <div className="w-16 h-16 bg-destructive/10 rounded-2xl flex items-center justify-center mx-auto mb-6">
              <X className="w-8 h-8 text-destructive" />
            </div>
            <h2 className="text-2xl font-bold text-foreground mb-2">Application Error</h2>
            <p className="text-muted-foreground mb-6 text-sm leading-relaxed">
              {errorMessage}
            </p>
            <button
              onClick={() => window.location.reload()}
              className="w-full bg-primary hover:bg-primary-hover text-white py-3 rounded-xl font-bold transition-all"
            >
              Reload Application
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

// Error handling logic moved to lib/firebase.ts

export default function App() {
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [appUser, setAppUser] = useState<AppUser | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [quotaExceeded, setQuotaExceeded] = useState(false);
  const [activeTab, setActiveTab] = useState<
    "dashboard" | "settings" | "editor" | "calendar" | "competitors" | "team" | "analytics" | "activity" | "usage" | "personas" | "bulk" | "branding" | "resources" | "help"
  >("dashboard");

  // Subscribe to quota exceeded events from firebase client
  useEffect(() => {
    const handleQuotaExceeded = () => {
      setQuotaExceeded(true);
    };
    window.addEventListener("firestore-quota-exceeded", handleQuotaExceeded);
    return () => window.removeEventListener("firestore-quota-exceeded", handleQuotaExceeded);
  }, []);
  const [drafts, setDrafts] = useState<ArticleDraft[]>([]);
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [settings, setSettings] = useState<WPSettings>({
    sites: [],
  });
  const [teamMembers, setTeamMembers] = useState<AppUser[]>([]);
  const [superAdminSettings, setSuperAdminSettings] = useState<WPSettings | null>(null);
  const [editingDraft, setEditingDraft] = useState<ArticleDraft | null>(null);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [showExitConfirmation, setShowExitConfirmation] = useState(false);

  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  // Accidental Page Exit Prevention
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (editingDraft) {
        e.preventDefault();
        e.returnValue = "";
      }
    };

    const handlePopState = (e: PopStateEvent) => {
      if (editingDraft) {
        // Intercept back button when editing
        window.history.pushState(null, "", window.location.pathname);
        setShowExitConfirmation(true);
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("popstate", handlePopState);

    // Initial history state to enable popstate interception
    if (window.history.state === null) {
      window.history.pushState({ app: "eduauto" }, "", window.location.pathname);
    }

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("popstate", handlePopState);
    };
  }, [editingDraft]);

  useEffect(() => {
    const handleBeforeInstallPrompt = (e: any) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    };
  }, []);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setDeferredPrompt(null);
    }
  };

  const SUPER_ADMIN_EMAIL = "fredaraptoo@gmail.com";

  // Auth Listener
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      if (currentUser) {
        // Sync App User Role with onSnapshot for real-time updates
        const userDoc = doc(db, "users", currentUser.uid);
        const unsubscribeUser = onSnapshot(userDoc, async (uSnap) => {
          if (uSnap.exists()) {
            setAppUser(uSnap.data() as AppUser);
          } else {
            // Create default user if not exists
            const newUser: AppUser = {
              id: currentUser.uid,
              email: currentUser.email || "",
              role: currentUser.email === SUPER_ADMIN_EMAIL ? "superadmin" : "writer",
              name: currentUser.displayName || "User",
              allowedSiteIds: [],
              createdAt: Date.now()
            };
            try {
              await setDoc(userDoc, newUser);
              setAppUser(newUser);
            } catch (error) {
              handleFirestoreError(error, OperationType.WRITE, "users");
            }
          }
          setIsAuthReady(true);
        }, (error) => {
          handleFirestoreError(error, OperationType.GET, "user_sync");
          // Fallback user state so app remains fully functional in local offline/quota-exceeded fallback mode
          const fallbackUser: AppUser = {
            id: currentUser.uid,
            email: currentUser.email || "",
            role: currentUser.email === SUPER_ADMIN_EMAIL ? "superadmin" : "writer",
            name: currentUser.displayName || "User (Local Offline Mode)",
            allowedSiteIds: [],
            createdAt: Date.now()
          };
          setAppUser(fallbackUser);
          setIsAuthReady(true);
        });
        return () => unsubscribeUser();
      } else {
        setAppUser(null);
        setIsAuthReady(true);
      }
    });
    return () => unsubscribe();
  }, []);

  // Data Sync
  useEffect(() => {
    if (!user || !appUser) {
      setDrafts([]);
      setSettings({ sites: [] });
      return;
    }

    const isSuperAdmin = appUser.role === "superadmin";

    // Load Drafts from Local Storage (IndexedDB)
    const loadLocalDrafts = async () => {
      const storedDrafts = await loadDraftsLocally(user.uid);
      if (storedDrafts) {
        setDrafts(storedDrafts);
      }
    };
    loadLocalDrafts();

    // Sync Settings (Current User) from LocalStorage
    const localSettings = localStorage.getItem(`settings_${user.uid}`);
    if (localSettings) {
      try {
        const parsed = JSON.parse(localSettings);
        setSettings(prev => ({ ...parsed, sites: prev.sites }));
      } catch (e) {
        console.error("Failed to parse local settings", e);
      }
    }

    // Sync Sites (Shared Collection)
    const sitesQuery = isSuperAdmin
      ? query(collection(db, "sites"))
      : (appUser.allowedSiteIds && appUser.allowedSiteIds.length > 0)
        ? query(collection(db, "sites"), where("id", "in", appUser.allowedSiteIds))
        : query(collection(db, "sites"), where("id", "==", "none")); // Fallback for no sites
    
    const unsubscribeSites = onSnapshot(sitesQuery, (snap) => {
      const sites = snap.docs.map(doc => doc.data() as WPSite);
      setSettings(prev => ({ ...prev, sites }));
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "sites_sync");
    });

    // Sync Team Members (Superadmin sees all)
    const teamQuery = isSuperAdmin 
      ? query(collection(db, "users"))
      : query(collection(db, "users"), where(documentId(), "==", user.uid));
    
    const unsubscribeTeam = onSnapshot(teamQuery, (snap) => {
      const members = snap.docs.map(doc => doc.data() as AppUser);
      setTeamMembers(members);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "team_sync");
    });

    // Sync Personas
    const personasQuery = query(collection(db, "personas"));
    const unsubscribePersonas = onSnapshot(personasQuery, (snap) => {
      const data = snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Persona));
      setPersonas(data);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "personas_sync");
    });

    // Sync Drafts (Cloud Sync)
    const draftsQuery = query(collection(db, "drafts"), where("userId", "==", user.uid));
    const unsubscribeDrafts = onSnapshot(draftsQuery, (snap) => {
      const cloudDrafts = snap.docs.map(doc => doc.data() as ArticleDraft);
      if (cloudDrafts.length > 0) {
        setDrafts(cloudDrafts);
        // Also update local storage for offline access
        saveDraftsLocally(user.uid, cloudDrafts);
      }
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "drafts_sync");
    });

    return () => {
      unsubscribeSites();
      unsubscribeTeam();
      unsubscribePersonas();
      unsubscribeDrafts();
    };
  }, [user, appUser]);

  // Check Scheduled Posts
  useEffect(() => {
    // Health check for API server
    fetch("/api/health")
      .then(res => res.json())
      .then(data => console.log("API Server Health:", data))
      .catch(err => console.error("API Server Health Check Failed:", err));

    if (!user || drafts.length === 0) return;

    const checkScheduled = async () => {
      const now = Date.now();
      const duePosts = drafts.filter(d => {
        const activeVersion = d.versions?.find(v => v.id === d.activeVersionId) || d.versions?.[0];
        if (!activeVersion) return false;
        return activeVersion?.status === "scheduled" && activeVersion?.scheduledAt && activeVersion?.scheduledAt <= now;
      });

      for (const draft of duePosts) {
          try {
            const activeVersion = draft.versions?.find(v => v.id === draft.activeVersionId) || draft.versions?.[0];
            if (!activeVersion) continue;
            
            const targetSite = settings.sites.find(s => s.id === activeVersion.targetSiteId);
            
            if (!targetSite) continue;
  
            console.log(`Auto-publishing scheduled post: ${draft.id}`);
            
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
                  status: "publish",
                  tags: activeVersion.tags,
                  categories: activeVersion.categories,
                  wpPostId: activeVersion.wpPostId,
                  featuredImageUrl: activeVersion.featuredImageUrl,
                  socialMedia: settings.socialMedia,
                  socialMediaSnippets: activeVersion.socialMediaSnippets,
                }),
              });
            } catch (netErr: any) {
              console.error(`Network error during auto-publish for draft ${draft.id}:`, netErr);
              continue; // Skip this one and try the next later
            }
  
            if (res.ok) {
              const data = await res.json();
              
              // Update the active version and draft in localforage
              const updatedDrafts = drafts.map(d => {
                if (d.id === draft.id) {
                  const updatedVersions = d.versions?.map(v => {
                    if (v.id === activeVersion.id) {
                      return {
                        ...v,
                        status: "published" as const,
                        publishedUrl: data.postUrl,
                        wpPostId: data.wpPostId,
                        scheduledAt: null
                      };
                    }
                    return v;
                  });
                  return {
                    ...d,
                    status: "published" as const,
                    versions: updatedVersions
                  };
                }
                return d;
              });
              
              setDrafts(updatedDrafts);
              saveDraftsLocally(user.uid, updatedDrafts);
              
              await logActivity("auto_publish", `Auto-published scheduled post: ${activeVersion.title}`);
            }
          } catch (error) {
            console.error(`Failed to auto-publish draft ${draft.id}:`, error);
          }
      }
    };

    const interval = setInterval(checkScheduled, 60000); // Check every minute
    checkScheduled(); // Initial check
    
    return () => clearInterval(interval);
  }, [user, drafts, settings]);

  const handleLogin = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
      await logActivity("login", "User logged in via Google");
    } catch (error) {
      console.error("Login failed", error);
    }
  };

  const handleLogout = async () => {
    try {
      await logActivity("logout", "User logged out");
      await signOut(auth);
      setActiveTab("dashboard");
      setEditingDraft(null);
    } catch (error) {
      console.error("Logout failed", error);
    }
  };

  const saveSettings = async (newSettings: WPSettings) => {
    if (!user) return;
    try {
      const settingsToSave = { ...newSettings, userId: user.uid };
      localStorage.setItem(`settings_${user.uid}`, JSON.stringify(settingsToSave));
      setSettings(prev => ({ ...settingsToSave, sites: prev.sites }));
      await logActivity("settings_update", "Updated WordPress settings");
    } catch (error) {
      console.error("Failed to save settings locally", error);
    }
  };

  const handleEditDraft = (draft: ArticleDraft) => {
    setEditingDraft(draft);
    setActiveTab("editor");
  };

  if (!isAuthReady) {
    return <LoadingScreen />;
  }

  if (!user) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-background p-6">
        <div className="max-w-md w-full bg-card rounded-3xl shadow-2xl border border-border p-10 text-center">
          <div className="w-20 h-20 bg-emerald-500 rounded-2xl flex items-center justify-center mx-auto mb-8 shadow-lg shadow-emerald-500/20 rotate-3">
            <PenTool className="w-10 h-10 text-white -rotate-3" />
          </div>
          <h1 className="text-3xl font-bold text-foreground mb-2">EduAuto Post</h1>
          <p className="text-muted-foreground mb-8">
            AI-powered content pipeline for teacher.co.ke. Sign in to manage your drafts and publish articles.
          </p>
          <button
            onClick={handleLogin}
            className="w-full flex items-center justify-center gap-3 bg-primary hover:bg-primary-hover text-white py-4 rounded-2xl font-bold transition-all shadow-xl shadow-slate-900/10 group"
          >
            <LogIn className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
            Sign in with Google
          </button>
          <p className="text-[10px] text-primary-foreground/70 mt-8 uppercase tracking-widest font-bold">
            Secure Authentication via Google
          </p>
        </div>
      </div>
    );
  }

  const isSuperAdmin = appUser?.role === "superadmin";

  return (
    <ErrorBoundary>
      <div className="flex h-screen bg-background text-foreground font-sans overflow-hidden flex-col md:flex-row">
      
      {/* Mobile Header */}
      <div className="md:hidden bg-primary text-white p-4 flex justify-between items-center z-30 shadow-lg border-b border-white/5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-white/10 rounded-xl flex items-center justify-center backdrop-blur-sm border border-white/10">
            <LayoutDashboard className="w-6 h-6 text-white" />
          </div>
          <h1 className="text-lg font-black tracking-tight">
            EduAuto
          </h1>
        </div>
        <button onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)} className="p-2 hover:bg-white/10 rounded-xl transition-colors">
          {isMobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
        </button>
      </div>

      {/* Mobile Menu Overlay */}
      {isMobileMenuOpen && (
        <div 
          className="fixed inset-0 bg-black/60 z-40 md:hidden backdrop-blur-md transition-all duration-300"
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside 
        className={`fixed inset-y-0 left-0 transform ${isMobileMenuOpen ? "translate-x-0" : "-translate-x-full"} md:relative md:translate-x-0 ${isSidebarCollapsed ? "md:w-20" : "md:w-72"} w-72 bg-primary text-primary-foreground flex flex-col transition-all duration-500 ease-[cubic-bezier(0.4,0,0.2,1)] z-50 shadow-2xl border-r border-white/5`}
      >
        <button
          onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
          className="hidden md:flex absolute -right-3 top-12 w-6 h-6 bg-white rounded-full items-center justify-center text-primary shadow-[0_4px_10px_rgba(0,0,0,0.2)] hover:scale-110 transition-transform z-30 border border-border"
        >
          {isSidebarCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
        </button>

        <div className={`p-8 ${isSidebarCollapsed ? "md:items-center" : ""} flex justify-between items-center border-b border-white/5`}>
          {!isSidebarCollapsed && (
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-white/10 rounded-xl flex items-center justify-center backdrop-blur-sm border border-white/10 shadow-inner">
                <LayoutDashboard className="w-6 h-6 text-white" />
              </div>
              <div>
                <h1 className="font-black text-xl tracking-tight leading-none text-white">EduAuto</h1>
                <span className="text-[10px] font-bold text-white/40 uppercase tracking-widest mt-1 block">Publisher Pro</span>
              </div>
            </div>
          )}
          {isSidebarCollapsed && (
            <div className="w-10 h-10 bg-white/10 rounded-xl flex items-center justify-center mx-auto border border-white/10 shadow-inner">
              <LayoutDashboard className="w-6 h-6 text-white" />
            </div>
          )}
          <button onClick={() => setIsMobileMenuOpen(false)} className="md:hidden p-2 hover:bg-white/10 rounded-xl text-white/40">
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 px-4 py-8 space-y-1.5 overflow-y-auto scrollbar-hide">
          {[
            { id: "dashboard", icon: LayoutDashboard, label: "Dashboard" },
            { id: "editor", icon: PenTool, label: "Article Editor" },
            { id: "bulk", icon: Upload, label: "Bulk Generator" },
            { id: "branding", icon: Sparkles, label: "Image Branding" },
            { id: "resources", icon: Download, label: "Resource Hub" },
            { id: "calendar", icon: Calendar, label: "Schedule" },
            { id: "personas", icon: UserIcon, label: "Personas" },
            { id: "team", icon: Users, label: "Team" },
            { id: "analytics", icon: BarChart3, label: "Analytics" },
            { id: "competitors", icon: Target, label: "Competitors" },
            { id: "activity", icon: History, label: "Activity" },
            { id: "usage", icon: Activity, label: "API Usage" },
            { id: "settings", icon: SettingsIcon, label: "Settings" },
            { id: "help", icon: HelpCircle, label: "Help Center" },
          ].map((item) => (
            <button
              key={item.id}
              onClick={() => { setActiveTab(item.id as any); setIsMobileMenuOpen(false); }}
              title={item.label}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all group relative ${
                activeTab === item.id 
                  ? "bg-white/10 text-white shadow-lg border border-white/10" 
                  : "hover:bg-white/5 text-white/50 hover:text-white"
              } ${isSidebarCollapsed ? "md:justify-center" : ""}`}
            >
              <item.icon className={`w-5 h-5 shrink-0 transition-transform group-hover:scale-110 ${activeTab === item.id ? "text-white" : "text-white/30"}`} />
              {!isSidebarCollapsed && <span className="text-sm font-semibold tracking-wide">{item.label}</span>}
              {activeTab === item.id && (
                <div className="absolute left-0 w-1 h-6 bg-white rounded-r-full shadow-[0_0_10px_rgba(255,255,255,0.5)]" />
              )}
            </button>
          ))}
        </nav>

        <div className="p-6 border-t border-white/5 bg-white/5 backdrop-blur-sm">
          <div className={`flex items-center gap-4 ${isSidebarCollapsed ? "justify-center" : ""}`}>
            {user.photoURL ? (
              <img src={user.photoURL} alt={user.displayName || ""} className="w-10 h-10 rounded-xl border border-white/10 shrink-0 object-cover shadow-lg" referrerPolicy="no-referrer" />
            ) : (
              <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-white/20 to-white/5 border border-white/10 flex items-center justify-center text-white font-bold text-sm shadow-inner shrink-0">
                {user.displayName?.charAt(0) || "U"}
              </div>
            )}
            {!isSidebarCollapsed && (
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-bold text-white truncate">{user.displayName || "User"}</p>
                  {isSuperAdmin && <span className="text-[8px] bg-white/20 text-white px-1 rounded uppercase font-bold tracking-tighter">Admin</span>}
                </div>
                <button 
                  onClick={handleLogout}
                  className="text-[10px] text-white/40 hover:text-destructive transition-colors flex items-center gap-1 mt-0.5"
                >
                  <LogOut className="w-2.5 h-2.5" /> Sign Out
                </button>
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className={`flex-1 relative bg-background flex flex-col ${activeTab === "editor" ? "overflow-hidden" : "overflow-auto"}`}>
        <AnimatePresence>
          {quotaExceeded && (
            <motion.div 
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="bg-amber-500/10 border-b border-amber-500/20 text-amber-950 dark:text-amber-200 overflow-hidden shrink-0"
            >
              <div className="p-5">
                <div className="max-w-7xl mx-auto flex flex-col md:flex-row gap-4 items-start md:items-center justify-between">
                  <div className="flex gap-3 items-start">
                    <div className="bg-amber-500 text-white rounded-xl p-2 flex-shrink-0 flex items-center justify-center">
                      <span className="text-base">⚠️</span>
                    </div>
                    <div>
                      <h4 className="font-bold text-sm">Firebase Firestore Quota Exceeded</h4>
                      <p className="text-xs text-amber-850 dark:text-amber-300/80 mt-1 max-w-3xl leading-relaxed">
                        The daily Spark/Free tier limits for this database has been reached. We've automatically initiated <strong>Offline-First Local Storage Mode</strong>. All edits, interlinks, designs, and content drafts continue saving securely right inside your browser's IndexedDB.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2.5">
                    <a 
                      href="https://console.firebase.google.com/project/gen-lang-client-0048117781/firestore/databases/ai-studio-80fc449e-8e7b-4c21-943d-bfdf5651f960/data?openUpgradeDialog=true"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs py-2 px-4 rounded-xl transition-all flex items-center gap-1.5"
                    >
                      Configure Firebase Billing
                    </a>
                    <button
                      onClick={() => {
                        const jsonString = `data:text/json;charset=utf-8,${encodeURIComponent(JSON.stringify(drafts, null, 2))}`;
                        const downloadAnchor = document.createElement('a');
                        downloadAnchor.setAttribute("href", jsonString);
                        downloadAnchor.setAttribute("download", `eduauto-drafts-backup-${new Date().toISOString().split('T')[0]}.json`);
                        document.body.appendChild(downloadAnchor);
                        downloadAnchor.click();
                        downloadAnchor.remove();
                      }}
                      className="bg-muted hover:bg-muted-hover text-foreground border border-border font-bold text-xs py-2 px-4 rounded-xl transition-all"
                    >
                      Download Backup (.json)
                    </button>
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        {activeTab === "dashboard" && (
          <Dashboard
            drafts={drafts}
            setDrafts={setDrafts}
            onEdit={handleEditDraft}
            competitors={settings.competitors}
            isSuperAdmin={isSuperAdmin}
            optimization={settings.apiOptimizationSettings}
            personas={personas}
            sites={settings.sites}
            settings={settings}
          />
        )}
        {activeTab === "calendar" && (
          <CalendarView drafts={drafts} onEdit={handleEditDraft} />
        )}
        {activeTab === "settings" && (
          <Settings settings={settings} onSave={saveSettings} isSuperAdmin={isSuperAdmin} />
        )}
        {activeTab === "competitors" && (
          <CompetitorGapAnalysis 
            siteUrl={settings.sites[0]?.wpUrl || ""} 
            optimization={settings.apiOptimizationSettings}
          />
        )}
        {activeTab === "team" && (
          <TeamCollaboration 
            members={teamMembers.map(m => ({
              id: m.id,
              name: m.name,
              email: m.email,
              role: m.role as any,
              allowedSiteIds: m.allowedSiteIds || []
            }))} 
            onAddMember={async (m) => {
              if (!isSuperAdmin) return;
              try {
                // Find existing user by email
                const userQuery = query(collection(db, "users"), where("email", "==", m.email));
                const uSnap = await getDocs(userQuery);
                
                if (!uSnap.empty) {
                  const userDoc = uSnap.docs[0];
                  try {
                    await setDoc(doc(db, "users", userDoc.id), {
                      role: m.role,
                      allowedSiteIds: m.allowedSiteIds
                    }, { merge: true });
                    await logActivity("team_update", `Updated member: ${m.email} with role ${m.role}`);
                  } catch (error) {
                    handleFirestoreError(error, OperationType.WRITE, `users/${userDoc.id}`);
                  }
                } else {
                  alert("User must have logged in at least once to be managed.");
                }
              } catch (error) {
                handleFirestoreError(error, OperationType.GET, "users");
                console.error("Failed to update team member", error);
              }
            }} 
            onUpdateMember={async (m) => {
              if (!isSuperAdmin) return;
              try {
                await setDoc(doc(db, "users", m.id), {
                  role: m.role,
                  allowedSiteIds: m.allowedSiteIds,
                  name: m.name
                }, { merge: true });
                await logActivity("team_update", `Updated member: ${m.email} with role ${m.role}`);
              } catch (error) {
                handleFirestoreError(error, OperationType.WRITE, `users/${m.id}`);
                console.error("Failed to update team member", error);
              }
            }}
            onDeleteMember={async (memberId) => {
              if (!isSuperAdmin) return;
              if (memberId === user.uid) {
                alert("You cannot delete yourself.");
                return;
              }
              if (window.confirm("Are you sure you want to remove this team member?")) {
                try {
                  await deleteDoc(doc(db, "users", memberId));
                  await logActivity("team_delete", `Removed team member: ${memberId}`);
                } catch (error) {
                  handleFirestoreError(error, OperationType.DELETE, `users/${memberId}`);
                  console.error("Failed to delete team member", error);
                }
              }
            }}
            isSuperAdmin={isSuperAdmin}
            sites={settings.sites}
          />
        )}
        {activeTab === "analytics" && (
          <PerformanceAnalytics 
            siteId={settings.sites[0]?.id || ""} 
            optimization={settings.apiOptimizationSettings}
          />
        )}
        {activeTab === "activity" && isSuperAdmin && (
          <ActivityLogView isSuperAdmin={isSuperAdmin} />
        )}
        {activeTab === "usage" && isSuperAdmin && (
          <ApiUsageView isSuperAdmin={isSuperAdmin} />
        )}
        {activeTab === "personas" && (
          <PersonaManagement isSuperAdmin={isSuperAdmin} />
        )}
        {activeTab === "bulk" && (
          <BulkGenerator 
            isSuperAdmin={isSuperAdmin} 
            personas={personas} 
            optimization={settings.apiOptimizationSettings}
            drafts={drafts}
            setDrafts={setDrafts}
          />
        )}
        {activeTab === "branding" && (
          <StandaloneBranding settings={settings} onSaveSettings={saveSettings} />
        )}
        {activeTab === "resources" && (
          <ResourceGenerator 
            settings={settings}
            drafts={drafts}
            setDrafts={setDrafts}
            onComplete={(draft) => {
              handleEditDraft(draft);
            }}
            onEdit={handleEditDraft}
          />
        )}
        {activeTab === "help" && (
          <Help />
        )}
        {activeTab === "editor" && editingDraft && (
          <ArticleEditor
            draft={editingDraft}
            allDrafts={drafts}
            settings={settings}
            isSuperAdmin={isSuperAdmin}
            allowedSiteIds={appUser?.allowedSiteIds || []}
            onSave={async (updated) => {
              if (!user) return;
              try {
                // Check for base64 images and upload them
                const activeV = updated.versions.find(v => v.id === updated.activeVersionId);
                const siteIdToUse = activeV?.targetSiteId || settings.sites?.[0]?.id;
                const targetSite = settings.sites?.find(s => s.id === siteIdToUse);

                const processedImages = [...(updated.uploadedImages || [])];
                for (let i = 0; i < processedImages.length; i++) {
                  const img = processedImages[i];
                  if (img.url.startsWith('data:image')) {
                    try {
                      if (targetSite) {
                        const { base64: optimizedBase64, mimeType } = await optimizeBase64Image(img.url, settings.imageOptimization);
                        
                        const res = await fetch("/api/wp-upload", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            wpUrl: targetSite.wpUrl,
                            username: targetSite.username,
                            password: targetSite.appPassword,
                            fileData: optimizedBase64,
                            fileName: img.name || `image_${Date.now()}.${mimeType.split('/')[1] || 'png'}`,
                            mimeType: mimeType,
                            alt_text: activeV?.title || "Untitled Image",
                            caption: activeV?.title || "Untitled Image",
                            description: activeV?.title || "Untitled Image"
                          })
                        });
                        const data = await res.json();
                        if (!res.ok) throw new Error(data.error || "Failed to upload to WordPress");
                        processedImages[i] = { ...img, url: data.url };
                      } else {
                        // Fallback to Firebase if no WP site configured
                        const storageRef = ref(storage, `images/${user.uid}/${updated.id}/${img.id}_${img.name}`);
                        const uploadPromise = uploadString(storageRef, img.url, 'data_url');
                        let timeoutId: NodeJS.Timeout;
                        const timeoutPromise = new Promise<never>((_, reject) => {
                          timeoutId = setTimeout(() => reject(new Error("Upload timed out")), 120000);
                        });
                        await Promise.race([uploadPromise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
                        const downloadURL = await getDownloadURL(storageRef);
                        processedImages[i] = { ...img, url: downloadURL };
                      }
                    } catch (err) {
                      console.error("Failed to upload legacy base64 image:", err);
                    }
                  }
                }
                updated.uploadedImages = processedImages;

                // Check for base64 image suggestions and upload them
                const processedSuggestions = [...(updated.imageSuggestions || [])];
                for (let i = 0; i < processedSuggestions.length; i++) {
                  const suggestion = processedSuggestions[i];
                  if (suggestion.url && suggestion.url.startsWith('data:image')) {
                    try {
                      const imageId = crypto.randomUUID();
                      if (targetSite) {
                        const { base64: optimizedBase64, mimeType } = await optimizeBase64Image(suggestion.url, settings.imageOptimization);
                        
                        const res = await fetch("/api/wp-upload", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            wpUrl: targetSite.wpUrl,
                            username: targetSite.username,
                            password: targetSite.appPassword,
                            fileData: optimizedBase64,
                            fileName: `ai_${imageId}.${mimeType.split('/')[1] || 'png'}`,
                            mimeType: mimeType,
                            alt_text: activeV?.title || "Untitled Image",
                            caption: activeV?.title || "Untitled Image",
                            description: activeV?.title || "Untitled Image"
                          })
                        });
                        const data = await res.json();
                        if (!res.ok) throw new Error(data.error || "Failed to upload to WordPress");
                        processedSuggestions[i] = { ...suggestion, url: data.url };
                      } else {
                        // Fallback to Firebase
                        const storageRef = ref(storage, `images/${user.uid}/${updated.id}/ai_${imageId}.png`);
                        const uploadPromise = uploadString(storageRef, suggestion.url, 'data_url');
                        let timeoutId: NodeJS.Timeout;
                        const timeoutPromise = new Promise<never>((_, reject) => {
                          timeoutId = setTimeout(() => reject(new Error("Upload timed out")), 120000);
                        });
                        await Promise.race([uploadPromise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
                        const downloadURL = await getDownloadURL(storageRef);
                        processedSuggestions[i] = { ...suggestion, url: downloadURL };
                      }
                    } catch (err) {
                      console.error("Failed to upload legacy base64 image suggestion:", err);
                    }
                  }
                }
                updated.imageSuggestions = processedSuggestions;

                // Update Draft
                
                // Optimistically update local state so UI reflects changes (like publish URLs)
                setEditingDraft(updated);
                
                const newDrafts = drafts.map(d => d.id === updated.id ? updated : d);
                if (!drafts.find(d => d.id === updated.id)) {
                  newDrafts.push(updated);
                }
                setDrafts(newDrafts);

                saveDraftsLocally(user.uid, newDrafts);

                // Sync to Firestore
                try {
                  const draftRef = doc(db, "drafts", updated.id);
                  await setDoc(draftRef, sanitizeForFirestore({
                    ...updated,
                    userId: user.uid
                  }));
                } catch (error) {
                  console.error("Failed to sync draft to Firestore", error);
                  handleFirestoreError(error, OperationType.WRITE, `drafts/${updated.id}`);
                }
                
                await logActivity("draft_save", `Saved draft: ${updated.id}`);
              } catch (error) {
                console.error("Failed to process draft save", error);
              }
            }}
            onClose={() => {
              setEditingDraft(null);
              setActiveTab("dashboard");
            }}
          />
        )}
      </div>
    </div>

    {/* Exit Confirmation Modal */}
    {showExitConfirmation && (
      <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-primary/60 backdrop-blur-sm">
        <div className="bg-card rounded-3xl shadow-2xl border border-border p-8 max-w-md w-full animate-in fade-in zoom-in duration-200">
          <div className="w-16 h-16 bg-warning/10 rounded-2xl flex items-center justify-center mx-auto mb-6">
            <X className="w-8 h-8 text-warning" />
          </div>
          <h2 className="text-2xl font-bold text-foreground text-center mb-2">Unsaved Changes</h2>
          <p className="text-muted-foreground text-center mb-8 text-sm leading-relaxed">
            You are currently editing a draft. Leaving now will cause you to lose any unsaved changes. Are you sure you want to exit the editor?
          </p>
          <div className="flex flex-col sm:flex-row gap-3">
            <button
              onClick={() => setShowExitConfirmation(false)}
              className="flex-1 px-6 py-3 bg-muted hover:bg-muted-hover text-muted-foreground rounded-xl font-bold transition-all"
            >
              Stay & Edit
            </button>
            <button
              onClick={() => {
                setShowExitConfirmation(false);
                setEditingDraft(null);
                setActiveTab("dashboard");
              }}
              className="flex-1 px-6 py-3 bg-destructive hover:bg-destructive/90 text-white rounded-xl font-bold transition-all shadow-lg shadow-red-500/20"
            >
              Exit Anyway
            </button>
          </div>
        </div>
      </div>
    )}
    </ErrorBoundary>
  );
}
