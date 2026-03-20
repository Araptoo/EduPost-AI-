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
  HelpCircle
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
  limit
} from "firebase/firestore";
import { auth, db, googleProvider, handleFirestoreError, OperationType } from "./lib/firebase";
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
import Help from "./components/Help";
import { ArticleDraft, WPSettings, TeamMember, AppUser, ArticleVersion, WPSite, Persona } from "./types";
import { logActivity } from "./lib/activity";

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
        <div className="h-screen w-screen flex flex-col items-center justify-center bg-slate-50 p-6 text-center">
          <div className="max-w-md w-full bg-white rounded-3xl shadow-2xl border border-slate-200 p-10">
            <div className="w-16 h-16 bg-red-100 rounded-2xl flex items-center justify-center mx-auto mb-6">
              <X className="w-8 h-8 text-red-500" />
            </div>
            <h2 className="text-2xl font-bold text-slate-900 mb-2">Application Error</h2>
            <p className="text-slate-500 mb-6 text-sm leading-relaxed">
              {errorMessage}
            </p>
            <button
              onClick={() => window.location.reload()}
              className="w-full bg-slate-900 hover:bg-slate-800 text-white py-3 rounded-xl font-bold transition-all"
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
  const [activeTab, setActiveTab] = useState<
    "dashboard" | "settings" | "editor" | "calendar" | "competitors" | "team" | "analytics" | "activity" | "usage" | "personas" | "bulk" | "help"
  >("dashboard");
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

    // Sync Drafts
    const draftsQuery = isSuperAdmin 
      ? query(collection(db, "drafts"))
      : query(collection(db, "drafts"), where("userId", "==", user.uid));

    const unsubscribeDrafts = onSnapshot(draftsQuery, (snapshot) => {
      const draftsData = snapshot.docs.map(doc => ({ ...doc.data(), versions: [] } as ArticleDraft));
      setDrafts(prev => {
        // Merge with existing versions if any
        return draftsData.map(d => {
          const existing = prev.find(p => p.id === d.id);
          return { ...d, versions: existing?.versions || [] };
        });
      });
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "drafts_sync");
    });

    // Sync Versions
    const versionsQuery = isSuperAdmin
      ? query(collectionGroup(db, "versions"))
      : query(collectionGroup(db, "versions"), where("userId", "==", user.uid));

    const unsubscribeVersions = onSnapshot(versionsQuery, (vSnap) => {
      const allVersions = vSnap.docs.map(vDoc => vDoc.data() as ArticleVersion);
      setDrafts(prev => {
        return prev.map(draft => {
          const draftVersions = allVersions
            .filter(v => v.draftId === draft.id)
            .sort((a, b) => b.createdAt - a.createdAt);
          return { ...draft, versions: draftVersions };
        });
      });
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "versions_group");
    });

    // Sync Settings (Current User)
    const settingsDoc = doc(db, "settings", user.uid);
    const unsubscribeSettings = onSnapshot(settingsDoc, (doc) => {
      if (doc.exists()) {
        const data = doc.data() as WPSettings;
        setSettings(prev => ({ ...data, sites: prev.sites })); // Keep current sites
      }
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "settings_sync");
    });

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
      : query(collection(db, "users"), where("id", "==", user.uid));
    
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

    return () => {
      unsubscribeDrafts();
      unsubscribeVersions();
      unsubscribeSettings();
      unsubscribeSites();
      unsubscribeTeam();
      unsubscribePersonas();
    };
  }, [user, appUser]);

  // Check Scheduled Posts
  useEffect(() => {
    if (!user || drafts.length === 0) return;

    const checkScheduled = async () => {
      const now = Date.now();
      const duePosts = drafts.filter(d => d.status === "scheduled" && d.scheduledAt && d.scheduledAt <= now);

      for (const draft of duePosts) {
          try {
            const activeVersion = draft.versions.find(v => v.id === draft.activeVersionId) || draft.versions[0];
            const targetSite = settings.sites.find(s => s.id === draft.targetSiteId);
            
            if (!activeVersion || !targetSite) continue;
  
            console.log(`Auto-publishing scheduled post: ${draft.id}`);
            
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
                status: "publish",
                tags: activeVersion.tags,
                categories: activeVersion.categories,
                wpPostId: draft.wpPostId,
                featuredImageUrl: draft.featuredImageUrl,
                socialMedia: settings.socialMedia,
                socialMediaSnippets: draft.socialMediaSnippets,
              }),
            });
  
            if (res.ok) {
              const data = await res.json();
              await setDoc(doc(db, "drafts", draft.id), {
                ...draft,
                status: "published",
                publishedUrl: data.postUrl,
                wpPostId: data.wpPostId,
                scheduledAt: null
              }, { merge: true });
              
              await logActivity("auto_publish", `Auto-published scheduled post: ${activeVersion.title}`);
            }
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, `drafts/${draft.id}`);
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
      await setDoc(doc(db, "settings", user.uid), {
        ...newSettings,
        userId: user.uid
      });
      await logActivity("settings_update", "Updated WordPress settings");
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `settings/${user.uid}`);
    }
  };

  const handleEditDraft = (draft: ArticleDraft) => {
    setEditingDraft(draft);
    setActiveTab("editor");
  };

  if (!isAuthReady) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-slate-50">
        <Loader2 className="w-8 h-8 text-emerald-500 animate-spin" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md w-full bg-white rounded-3xl shadow-2xl border border-slate-200 p-10 text-center">
          <div className="w-20 h-20 bg-emerald-500 rounded-2xl flex items-center justify-center mx-auto mb-8 shadow-lg shadow-emerald-500/20 rotate-3">
            <PenTool className="w-10 h-10 text-white -rotate-3" />
          </div>
          <h1 className="text-3xl font-bold text-slate-900 mb-2">EduAuto Post</h1>
          <p className="text-slate-500 mb-8">
            AI-powered content pipeline for teacher.co.ke. Sign in to manage your drafts and publish articles.
          </p>
          <button
            onClick={handleLogin}
            className="w-full flex items-center justify-center gap-3 bg-slate-900 hover:bg-slate-800 text-white py-4 rounded-2xl font-bold transition-all shadow-xl shadow-slate-900/10 group"
          >
            <LogIn className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
            Sign in with Google
          </button>
          <p className="text-[10px] text-slate-400 mt-8 uppercase tracking-widest font-bold">
            Secure Authentication via Google
          </p>
        </div>
      </div>
    );
  }

  const isSuperAdmin = appUser?.role === "superadmin";

  return (
    <ErrorBoundary>
      <div className="flex h-screen bg-slate-50 text-slate-900 font-sans overflow-hidden">
      {/* Sidebar */}
      <div 
        className={`${isSidebarCollapsed ? "w-20" : "w-64"} bg-slate-900 text-slate-100 flex flex-col transition-all duration-300 relative z-20 shadow-2xl`}
      >
        <button
          onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
          className="absolute -right-3 top-10 w-6 h-6 bg-emerald-500 rounded-full flex items-center justify-center text-white shadow-lg hover:bg-emerald-400 transition-colors z-30"
        >
          {isSidebarCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
        </button>

        <div className={`p-6 ${isSidebarCollapsed ? "items-center" : ""}`}>
          <div className="flex items-center gap-2">
            <PenTool className="w-6 h-6 text-emerald-400 shrink-0" />
            {!isSidebarCollapsed && (
              <h1 className="text-xl font-bold whitespace-nowrap overflow-hidden">
                EduAuto Post
              </h1>
            )}
          </div>
          {!isSidebarCollapsed && (
            <p className="text-xs text-slate-400 mt-1">
              teacher.co.ke AI Assistant
            </p>
          )}
        </div>

        <nav className="flex-1 px-4 space-y-2 mt-4 overflow-y-auto custom-scrollbar">
          <button
            onClick={() => setActiveTab("dashboard")}
            title="Dashboard"
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${activeTab === "dashboard" ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-slate-800 text-slate-300"} ${isSidebarCollapsed ? "justify-center" : ""}`}
          >
            <LayoutDashboard className="w-5 h-5 shrink-0" />
            {!isSidebarCollapsed && <span className="font-medium">Dashboard</span>}
          </button>
          <button
            onClick={() => setActiveTab("calendar")}
            title="Calendar"
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${activeTab === "calendar" ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-slate-800 text-slate-300"} ${isSidebarCollapsed ? "justify-center" : ""}`}
          >
            <Calendar className="w-5 h-5 shrink-0" />
            {!isSidebarCollapsed && <span className="font-medium">Calendar</span>}
          </button>
          <button
            onClick={() => setActiveTab("competitors")}
            title="Competitors"
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${activeTab === "competitors" ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-slate-800 text-slate-300"} ${isSidebarCollapsed ? "justify-center" : ""}`}
          >
            <Target className="w-5 h-5 shrink-0" />
            {!isSidebarCollapsed && <span className="font-medium">Competitors</span>}
          </button>
          <button
            onClick={() => setActiveTab("team")}
            title="Team"
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${activeTab === "team" ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-slate-800 text-slate-300"} ${isSidebarCollapsed ? "justify-center" : ""}`}
          >
            <Users className="w-5 h-5 shrink-0" />
            {!isSidebarCollapsed && <span className="font-medium">Team</span>}
          </button>
          <button
            onClick={() => setActiveTab("analytics")}
            title="Analytics"
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${activeTab === "analytics" ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-slate-800 text-slate-300"} ${isSidebarCollapsed ? "justify-center" : ""}`}
          >
            <BarChart3 className="w-5 h-5 shrink-0" />
            {!isSidebarCollapsed && <span className="font-medium">Analytics</span>}
          </button>

          <div className="h-px bg-slate-800 my-4 mx-2" />
          <p className={`text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-2 px-4 ${isSidebarCollapsed ? "hidden" : ""}`}>Content Engine</p>
          
          <button
            onClick={() => setActiveTab("personas")}
            title="Personas"
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${activeTab === "personas" ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-slate-800 text-slate-300"} ${isSidebarCollapsed ? "justify-center" : ""}`}
          >
            <UserIcon className="w-5 h-5 shrink-0" />
            {!isSidebarCollapsed && <span className="font-medium">Personas</span>}
          </button>

          <button
            onClick={() => setActiveTab("bulk")}
            title="Bulk Generator"
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${activeTab === "bulk" ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-slate-800 text-slate-300"} ${isSidebarCollapsed ? "justify-center" : ""}`}
          >
            <Upload className="w-5 h-5 shrink-0" />
            {!isSidebarCollapsed && <span className="font-medium">Bulk Generator</span>}
          </button>

          {isSuperAdmin && (
            <>
              <div className="h-px bg-slate-800 my-4 mx-2" />
              <p className={`text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-2 px-4 ${isSidebarCollapsed ? "hidden" : ""}`}>Superadmin</p>
              <button
                onClick={() => setActiveTab("activity")}
                title="Activity Log"
                className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${activeTab === "activity" ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-slate-800 text-slate-300"} ${isSidebarCollapsed ? "justify-center" : ""}`}
              >
                <History className="w-5 h-5 shrink-0" />
                {!isSidebarCollapsed && <span className="font-medium">Activity Log</span>}
              </button>
              <button
                onClick={() => setActiveTab("usage")}
                title="API Usage"
                className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${activeTab === "usage" ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-slate-800 text-slate-300"} ${isSidebarCollapsed ? "justify-center" : ""}`}
              >
                <Activity className="w-5 h-5 shrink-0" />
                {!isSidebarCollapsed && <span className="font-medium">API Usage</span>}
              </button>
            </>
          )}

          <button
            onClick={() => setActiveTab("help")}
            title="Help"
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${activeTab === "help" ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-slate-800 text-slate-300"} ${isSidebarCollapsed ? "justify-center" : ""}`}
          >
            <HelpCircle className="w-5 h-5 shrink-0" />
            {!isSidebarCollapsed && <span className="font-medium">Help</span>}
          </button>

          <button
            onClick={() => setActiveTab("settings")}
            title="Settings"
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${activeTab === "settings" ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-slate-800 text-slate-300"} ${isSidebarCollapsed ? "justify-center" : ""}`}
          >
            <SettingsIcon className="w-5 h-5 shrink-0" />
            {!isSidebarCollapsed && <span className="font-medium">Settings</span>}
          </button>

          {deferredPrompt && (
            <button
              onClick={handleInstallClick}
              title="Install App"
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30 ${isSidebarCollapsed ? "justify-center" : ""}`}
            >
              <Download className="w-5 h-5 shrink-0" />
              {!isSidebarCollapsed && <span className="font-medium">Install App</span>}
            </button>
          )}
        </nav>

        <div className="p-4 border-t border-slate-800">
          <div className={`flex items-center gap-3 ${isSidebarCollapsed ? "justify-center" : ""}`}>
            {user.photoURL ? (
              <img src={user.photoURL} alt={user.displayName || ""} className="w-8 h-8 rounded-full border border-slate-700" />
            ) : (
              <div className="w-8 h-8 rounded-full bg-emerald-500 flex items-center justify-center font-bold text-xs">
                {user.displayName?.charAt(0) || "U"}
              </div>
            )}
            {!isSidebarCollapsed && (
              <div className="overflow-hidden flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="text-xs font-bold truncate">{user.displayName || "User"}</p>
                  {isSuperAdmin && <span className="text-[8px] bg-emerald-500/20 text-emerald-400 px-1 rounded uppercase font-bold">SA</span>}
                </div>
                <button 
                  onClick={handleLogout}
                  className="text-[10px] text-slate-500 hover:text-red-400 transition-colors flex items-center gap-1"
                >
                  <LogOut className="w-2.5 h-2.5" /> Sign Out
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-auto relative bg-slate-50">
        {activeTab === "dashboard" && (
          <Dashboard
            drafts={drafts}
            setDrafts={async () => {}} // Handled by ArticleEditor onSave
            onEdit={handleEditDraft}
            competitors={settings.competitors}
            isSuperAdmin={isSuperAdmin}
            optimization={settings.apiOptimizationSettings}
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
                // Update Draft
                await setDoc(doc(db, "drafts", updated.id), {
                  id: updated.id,
                  userId: updated.userId || user.uid, // Keep original userId if exists
                  activeVersionId: updated.activeVersionId,
                  status: updated.status,
                  createdAt: updated.createdAt,
                  publishedUrl: updated.publishedUrl || null,
                  targetSiteId: updated.targetSiteId || null,
                  wpPostId: updated.wpPostId || null,
                  featuredImageUrl: updated.featuredImageUrl || null
                });

                // Update Versions (only the active one for simplicity in this turn)
                const activeV = updated.versions.find(v => v.id === updated.activeVersionId);
                if (activeV) {
                  try {
                    await setDoc(doc(db, "drafts", updated.id, "versions", activeV.id), {
                      ...activeV,
                      draftId: updated.id,
                      userId: activeV.userId || user.uid
                    });
                  } catch (error) {
                    handleFirestoreError(error, OperationType.WRITE, `drafts/${updated.id}/versions/${activeV.id}`);
                  }
                }
                
                await logActivity("draft_save", `Saved draft: ${updated.id}`);
                setEditingDraft(updated);
              } catch (error) {
                handleFirestoreError(error, OperationType.WRITE, `drafts/${updated.id}`);
                console.error("Failed to save draft", error);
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
      <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
        <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 p-8 max-w-md w-full animate-in fade-in zoom-in duration-200">
          <div className="w-16 h-16 bg-amber-100 rounded-2xl flex items-center justify-center mx-auto mb-6">
            <X className="w-8 h-8 text-amber-500" />
          </div>
          <h2 className="text-2xl font-bold text-slate-900 text-center mb-2">Unsaved Changes</h2>
          <p className="text-slate-500 text-center mb-8 text-sm leading-relaxed">
            You are currently editing a draft. Leaving now will cause you to lose any unsaved changes. Are you sure you want to exit the editor?
          </p>
          <div className="flex flex-col sm:flex-row gap-3">
            <button
              onClick={() => setShowExitConfirmation(false)}
              className="flex-1 px-6 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold transition-all"
            >
              Stay & Edit
            </button>
            <button
              onClick={() => {
                setShowExitConfirmation(false);
                setEditingDraft(null);
                setActiveTab("dashboard");
              }}
              className="flex-1 px-6 py-3 bg-red-500 hover:bg-red-600 text-white rounded-xl font-bold transition-all shadow-lg shadow-red-500/20"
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
