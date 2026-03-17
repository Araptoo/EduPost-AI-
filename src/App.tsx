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
  BarChart3
} from "lucide-react";
import { 
  onAuthStateChanged, 
  signInWithPopup, 
  signOut, 
  User 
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
  getDoc
} from "firebase/firestore";
import { auth, db, googleProvider } from "./lib/firebase";
import Dashboard from "./components/Dashboard";
import CalendarView from "./components/CalendarView";
import Settings from "./components/Settings";
import ArticleEditor from "./components/ArticleEditor";
import CompetitorGapAnalysis from "./components/CompetitorGapAnalysis";
import TeamCollaboration from "./components/TeamCollaboration";
import PerformanceAnalytics from "./components/PerformanceAnalytics";
import { ArticleDraft, WPSettings, TeamMember } from "./types";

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

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  }
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  // In a real app, you might show a toast or throw to an Error Boundary
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [activeTab, setActiveTab] = useState<
    "dashboard" | "settings" | "editor" | "calendar" | "competitors" | "team" | "analytics"
  >("dashboard");
  const [drafts, setDrafts] = useState<ArticleDraft[]>([]);
  const [settings, setSettings] = useState<WPSettings>({
    sites: [],
  });
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [editingDraft, setEditingDraft] = useState<ArticleDraft | null>(null);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);

  // Auth Listener
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setIsAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  // Data Sync
  useEffect(() => {
    if (!user) {
      setDrafts([]);
      setSettings({ sites: [] });
      return;
    }

    // Sync Drafts
    const draftsQuery = query(
      collection(db, "drafts"),
      where("userId", "==", user.uid)
    );

    const unsubscribeDrafts = onSnapshot(draftsQuery, async (snapshot) => {
      const draftsData: ArticleDraft[] = [];
      
      for (const draftDoc of snapshot.docs) {
        const draft = draftDoc.data() as ArticleDraft;
        draftsData.push(draft);
      }
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "drafts");
    });

    // Better Data Sync: Listen to all versions owned by user
    const versionsQuery = query(
      collectionGroup(db, "versions"),
      where("userId", "==", user.uid)
    );

    const unsubscribeAll = onSnapshot(draftsQuery, (dSnap) => {
      const dMap = new Map<string, ArticleDraft>();
      dSnap.docs.forEach(doc => {
        const data = doc.data() as ArticleDraft;
        dMap.set(doc.id, { ...data, versions: data.versions || [] });
      });

      const unsubscribeVersions = onSnapshot(versionsQuery, (vSnap) => {
        const updatedDrafts = Array.from(dMap.values()).map(draft => {
          const draftVersions = vSnap.docs
            .map(vDoc => vDoc.data() as any)
            .filter(v => v.draftId === draft.id)
            .sort((a, b) => b.createdAt - a.createdAt);
          
          return { ...draft, versions: draftVersions };
        });
        setDrafts(updatedDrafts);
      }, (error) => {
        handleFirestoreError(error, OperationType.GET, "versions_group");
      });

      return () => unsubscribeVersions();
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "drafts_sync");
    });

    // Sync Settings
    const settingsDoc = doc(db, "settings", user.uid);
    const unsubscribeSettings = onSnapshot(settingsDoc, (doc) => {
      if (doc.exists()) {
        const data = doc.data() as WPSettings;
        setSettings({ ...data, sites: data.sites || [] });
      }
    });

    return () => {
      unsubscribeAll();
      unsubscribeSettings();
    };
  }, [user]);

  const handleLogin = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      console.error("Login failed", error);
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
      setActiveTab("dashboard");
      setEditingDraft(null);
    } catch (error) {
      console.error("Logout failed", error);
    }
  };

  const saveDrafts = async (newDrafts: ArticleDraft[]) => {
    if (!user) return;
    
    // In a real app, we'd only save the specific changed draft
    // For simplicity with the existing onSave prop, we'll find the diff
    // But it's better to update the specific component to handle its own Firestore save
  };

  const saveSettings = async (newSettings: WPSettings) => {
    if (!user) return;
    try {
      await setDoc(doc(db, "settings", user.uid), {
        ...newSettings,
        userId: user.uid
      });
    } catch (error) {
      console.error("Failed to save settings", error);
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

        <nav className="flex-1 px-4 space-y-2 mt-4">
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
          <button
            onClick={() => setActiveTab("settings")}
            title="Settings"
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${activeTab === "settings" ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-slate-800 text-slate-300"} ${isSidebarCollapsed ? "justify-center" : ""}`}
          >
            <SettingsIcon className="w-5 h-5 shrink-0" />
            {!isSidebarCollapsed && <span className="font-medium">Settings</span>}
          </button>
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
                <p className="text-xs font-bold truncate">{user.displayName || "User"}</p>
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
            setDrafts={saveDrafts}
            onEdit={handleEditDraft}
          />
        )}
        {activeTab === "calendar" && (
          <CalendarView drafts={drafts} onEdit={handleEditDraft} />
        )}
        {activeTab === "settings" && (
          <Settings settings={settings} onSave={saveSettings} />
        )}
        {activeTab === "competitors" && (
          <CompetitorGapAnalysis siteUrl={settings.sites[0]?.wpUrl || ""} />
        )}
        {activeTab === "team" && (
          <TeamCollaboration members={teamMembers} onAddMember={(m) => setTeamMembers([...teamMembers, m])} />
        )}
        {activeTab === "analytics" && (
          <PerformanceAnalytics siteId={settings.sites[0]?.id || ""} />
        )}
        {activeTab === "editor" && editingDraft && (
          <ArticleEditor
            draft={editingDraft}
            allDrafts={drafts}
            settings={settings}
            onSave={async (updated) => {
              if (!user) return;
              try {
                // Update Draft
                await setDoc(doc(db, "drafts", updated.id), {
                  id: updated.id,
                  userId: user.uid,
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
                  await setDoc(doc(db, "drafts", updated.id, "versions", activeV.id), {
                    ...activeV,
                    draftId: updated.id,
                    userId: user.uid
                  });
                }
                
                setEditingDraft(updated);
              } catch (error) {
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
  </ErrorBoundary>
);
}
