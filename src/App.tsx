import React, { useState, useEffect, useRef } from "react";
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
  BookOpen,
  HelpCircle,
  Sparkles,
  AlertCircle,
  ShieldCheck,
  TrendingUp
} from "lucide-react";
import { 
  onAuthStateChanged, 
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
import {
  auth,
  clearAllGoogleOAuthTokens,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
  signInWithGooglePopupSafe,
  storage,
} from "./lib/firebase";
import { ref, uploadString, getDownloadURL } from "firebase/storage";
import ErrorBoundary from "./components/CrashGuard";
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
import NotesToPosts from "./components/NotesToPosts";
import { resolvePublisherById, resolveWpAuthorId, savePublishers } from "./lib/publishers";
import ResourceGenerator from "./components/ResourceGenerator";
import StandaloneBranding from "./components/StandaloneBranding";
import SiteMaintenanceHub from "./components/SiteMaintenanceHub";
import SearchRankRefresh from "./components/SearchRankRefresh";
import LoadingScreen from "./components/LoadingScreen";
import Help from "./components/Help";
import { ArticleDraft, WPSettings, TeamMember, AppUser, ArticleVersion, WPSite, Persona, BulkPrefillPayload } from "./types";
import { logActivity } from "./lib/activity";
import localforage from "localforage";
import { optimizeBase64Image, slugifySeoFileName } from "./lib/imageUtils";
import { generateAutoImageMetadata } from "./lib/gemini";
import { saveDraftsLocally, loadDraftsLocally } from "./lib/storage";
import { resolveEffectiveSchemaType } from "./lib/seoUtils";
import { ThemeMode, loadThemeMode, applyThemeMode, subscribeSystemThemeChange } from "./lib/theme";
import ThemeSelector from "./components/ThemeSelector";
import PWAInstallButton from "./components/PWAInstallButton";
import OfflineIndicator from "./components/OfflineIndicator";
import { SecurityPinProvider } from "./context/SecurityPinContext";
import { syncBackgroundJobsToDrafts } from "./lib/backgroundBulkSync";
import { syncNotesJobsToDrafts } from "./lib/notesSync";
import {
  formatBytes,
  formatSpeed,
  useBackgroundUploads,
} from "./lib/backgroundUploadManager";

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

// Error handling logic moved to lib/firebase.ts

type AppTab =
  | "dashboard"
  | "settings"
  | "editor"
  | "calendar"
  | "competitors"
  | "team"
  | "analytics"
  | "activity"
  | "usage"
  | "personas"
  | "bulk"
  | "notes"
  | "branding"
  | "resources"
  | "seo-health"
  | "rank-refresh"
  | "help";

const TAB_LABELS: Record<AppTab, string> = {
  dashboard: "Dashboard",
  settings: "Settings",
  editor: "Article Editor",
  calendar: "Schedule",
  competitors: "Competitors",
  team: "Team",
  analytics: "Analytics",
  activity: "Activity",
  usage: "API Usage",
  personas: "Personas",
  bulk: "Bulk Generator",
  notes: "Notes to Posts",
  branding: "Image Branding",
  resources: "Resource Hub",
  "seo-health": "SEO & Site Health",
  "rank-refresh": "Rank & Refresh",
  help: "Help Center",
};

export default function App() {
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [appUser, setAppUser] = useState<AppUser | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [activeTab, setActiveTab] = useState<AppTab>("dashboard");
  const [returnTab, setReturnTab] = useState<AppTab>("dashboard");
  const [lastOpenedDraftId, setLastOpenedDraftId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<ArticleDraft[]>([]);
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [settings, setSettings] = useState<WPSettings>({
    sites: [],
  });
  const [teamMembers, setTeamMembers] = useState<AppUser[]>([]);
  const [superAdminSettings, setSuperAdminSettings] = useState<WPSettings | null>(null);
  const [editingDraft, setEditingDraft] = useState<ArticleDraft | null>(null);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 1100 : false
  );
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => loadThemeMode());
  const [pendingBulkPrefill, setPendingBulkPrefill] = useState<BulkPrefillPayload | null>(null);
  const [quotaWarning, setQuotaWarning] = useState<string | null>(null);
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    "general" | "ai" | "branding" | "sites" | "social" | "data" | "competitors" | "usage" | undefined
  >(undefined);
  const [showExitConfirmation, setShowExitConfirmation] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [loginError, setLoginError] = useState("");
  const draftsRef = useRef<ArticleDraft[]>([]);
  const settingsRef = useRef<WPSettings>(settings);
  const isSyncingBgRef = useRef(false);
  const isCheckingScheduleRef = useRef(false);
  const [activeBgJobsCount, setActiveBgJobsCount] = useState(0);
  const [activeNotesJobsCount, setActiveNotesJobsCount] = useState(0);
  const uploadBatch = useBackgroundUploads(user?.uid);

  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  const mainScrollRef = useRef<HTMLDivElement>(null);
  const tabScrollPositionsRef = useRef<Record<string, { top: number; left: number }>>({});
  const navHistoryRef = useRef<{ tab: AppTab; scrollTop: number; scrollLeft: number }[]>([]);
  const [navHistoryLength, setNavHistoryLength] = useState(0);
  const activeTabRef = useRef<AppTab>(activeTab);
  const returnTabRef = useRef<AppTab>(returnTab);
  const editingDraftRef = useRef<ArticleDraft | null>(editingDraft);
  const ignoreNextPopStateRef = useRef(false);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    returnTabRef.current = returnTab;
  }, [returnTab]);

  useEffect(() => {
    editingDraftRef.current = editingDraft;
  }, [editingDraft]);

  const restoreScrollPosition = (top: number, left = 0) => {
    const apply = () => {
      const el = mainScrollRef.current;
      if (!el) return;
      el.scrollTo({ top: Math.max(0, top), left: Math.max(0, left), behavior: "auto" });
    };
    requestAnimationFrame(() => {
      apply();
      requestAnimationFrame(apply);
    });
    setTimeout(apply, 60);
  };

  useEffect(() => {
    draftsRef.current = drafts;
  }, [drafts]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    applyThemeMode(themeMode);
    if (themeMode !== "system") return;
    return subscribeSystemThemeChange(() => {
      applyThemeMode("system");
    });
  }, [themeMode]);

  const handleThemeChange = (mode: ThemeMode) => {
    setThemeMode(mode);
    applyThemeMode(mode);
  };

  const navigateToTab = (
    nextTab: AppTab,
    options?: { skipPushState?: boolean; skipHistoryPush?: boolean; restoreTop?: number; restoreLeft?: number }
  ) => {
    const currentTab = activeTabRef.current;
    const currentTop = mainScrollRef.current?.scrollTop || 0;
    const currentLeft = mainScrollRef.current?.scrollLeft || 0;

    if (currentTab !== "editor") {
      tabScrollPositionsRef.current[currentTab] = { top: currentTop, left: currentLeft };
    }

    if (nextTab === currentTab) {
      mainScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    if (!options?.skipHistoryPush) {
      const last = navHistoryRef.current[navHistoryRef.current.length - 1];
      if (!last || last.tab !== currentTab) {
        navHistoryRef.current = [
          ...navHistoryRef.current.slice(-29),
          { tab: currentTab, scrollTop: currentTop, scrollLeft: currentLeft },
        ];
        setNavHistoryLength(navHistoryRef.current.length);
      }
    }

    if (!options?.skipPushState) {
      try {
        window.history.pushState({ app: "eduauto", tab: nextTab }, "", window.location.pathname);
      } catch {
        // ignore sandboxed history errors
      }
    }

    if (nextTab !== "editor") {
      returnTabRef.current = nextTab;
      setReturnTab(nextTab);
    }

    activeTabRef.current = nextTab;
    setActiveTab(nextTab);

    if (typeof options?.restoreTop === "number") {
      restoreScrollPosition(options.restoreTop, options.restoreLeft || 0);
    } else if (nextTab !== "editor") {
      const saved = tabScrollPositionsRef.current[nextTab];
      restoreScrollPosition(saved?.top || 0, saved?.left || 0);
    } else {
      restoreScrollPosition(0, 0);
    }
  };

  const handleCloseEditor = (fromPopState = false) => {
    let targetEntry: { tab: AppTab; scrollTop: number; scrollLeft: number } | undefined;
    while (navHistoryRef.current.length > 0) {
      const popped = navHistoryRef.current.pop();
      if (popped && popped.tab !== "editor") {
        targetEntry = popped;
        break;
      }
    }
    setNavHistoryLength(navHistoryRef.current.length);

    const fallbackTab = returnTabRef.current && returnTabRef.current !== "editor" ? returnTabRef.current : "dashboard";
    const saved = tabScrollPositionsRef.current[fallbackTab];
    const targetTab = targetEntry?.tab || fallbackTab;
    const targetTop = targetEntry ? targetEntry.scrollTop : (saved?.top || 0);
    const targetLeft = targetEntry ? targetEntry.scrollLeft : (saved?.left || 0);

    editingDraftRef.current = null;
    setEditingDraft(null);
    returnTabRef.current = targetTab;
    setReturnTab(targetTab);
    activeTabRef.current = targetTab;
    setActiveTab(targetTab);
    restoreScrollPosition(targetTop, targetLeft);

    if (!fromPopState && window.history.state?.tab === "editor") {
      try {
        ignoreNextPopStateRef.current = true;
        window.history.back();
      } catch {
        ignoreNextPopStateRef.current = false;
      }
    }
  };

  const handleGoBack = (fromPopState = false) => {
    if (activeTabRef.current === "editor") {
      handleCloseEditor(fromPopState);
      return;
    }
    const prev = navHistoryRef.current.pop();
    setNavHistoryLength(navHistoryRef.current.length);
    if (!prev) return;

    const currentHistoryTab = window.history.state?.tab;
    const prevCurrentTab = activeTabRef.current;

    if (prev.tab === "editor" && !editingDraftRef.current) {
      const nonEditor = returnTabRef.current && returnTabRef.current !== "editor" ? returnTabRef.current : "dashboard";
      const saved = tabScrollPositionsRef.current[nonEditor];
      navigateToTab(nonEditor, {
        skipHistoryPush: true,
        skipPushState: true,
        restoreTop: saved?.top || 0,
        restoreLeft: saved?.left || 0,
      });
    } else {
      navigateToTab(prev.tab, {
        skipHistoryPush: true,
        skipPushState: true,
        restoreTop: prev.scrollTop,
        restoreLeft: prev.scrollLeft,
      });
    }

    if (!fromPopState && currentHistoryTab === prevCurrentTab) {
      try {
        ignoreNextPopStateRef.current = true;
        window.history.back();
      } catch {
        ignoreNextPopStateRef.current = false;
      }
    }
  };

  // Accidental Page Exit Prevention & Browser Back Navigation
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (editingDraftRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };

    const handlePopState = () => {
      if (ignoreNextPopStateRef.current) {
        ignoreNextPopStateRef.current = false;
        return;
      }
      if (activeTabRef.current === "editor" && editingDraftRef.current) {
        try {
          window.history.pushState({ app: "eduauto", tab: "editor" }, "", window.location.pathname);
        } catch {}
        setShowExitConfirmation(true);
        return;
      }
      if (navHistoryRef.current.length > 0) {
        handleGoBack(true);
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("popstate", handlePopState);

    // Initial history state to enable popstate interception
    if (window.history.state === null) {
      try {
        window.history.pushState({ app: "eduauto", tab: activeTabRef.current }, "", window.location.pathname);
      } catch {}
    }

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("popstate", handlePopState);
    };
  }, []);

  const SUPER_ADMIN_EMAIL = "fredaraptoo@gmail.com";

  // Auth Listener
  useEffect(() => {
    let unsubscribeUser: (() => void) | null = null;
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      if (unsubscribeUser) {
        unsubscribeUser();
        unsubscribeUser = null;
      }
      setUser(currentUser);
      if (currentUser) {
        const isQuotaExceeded = localStorage.getItem("eduauto_firestore_quota_exceeded") === "true";
        if (isQuotaExceeded) {
          const fallbackUser: AppUser = {
            id: currentUser.uid,
            email: currentUser.email || "",
            role: currentUser.email === SUPER_ADMIN_EMAIL ? "superadmin" : "writer",
            name: currentUser.displayName || "User",
            allowedSiteIds: [],
            createdAt: Date.now()
          };
          setAppUser(fallbackUser);
          setIsAuthReady(true);
          return;
        }

        // Sync App User Role with onSnapshot for real-time updates
        const userDoc = doc(db, "users", currentUser.uid);
        unsubscribeUser = onSnapshot(userDoc, async (uSnap) => {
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
              setAppUser(newUser);
            }
          }
          setIsAuthReady(true);
        }, (error) => {
          handleFirestoreError(error, OperationType.GET, "user_sync");
          const fallbackUser: AppUser = {
            id: currentUser.uid,
            email: currentUser.email || "",
            role: currentUser.email === SUPER_ADMIN_EMAIL ? "superadmin" : "writer",
            name: currentUser.displayName || "User",
            allowedSiteIds: [],
            createdAt: Date.now()
          };
          setAppUser(fallbackUser);
          setIsAuthReady(true);
        });
      } else {
        setAppUser(null);
        setIsAuthReady(true);
      }
    });
    return () => {
      if (unsubscribeUser) {
        unsubscribeUser();
        unsubscribeUser = null;
      }
      unsubscribe();
    };
  }, []);

  const appUserAllowedSitesKey = (appUser?.allowedSiteIds || []).join(",");

  // Data Sync
  useEffect(() => {
    if (!user || !appUser) {
      setDrafts([]);
      setSettings({ sites: [] });
      return;
    }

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
        if (Array.isArray(parsed.publishers) && parsed.publishers.length > 0) {
          savePublishers(parsed.publishers);
        }
        setSettings(prev => ({ ...parsed, sites: parsed.sites || prev.sites }));
      } catch (e) {
        console.error("Failed to parse local settings", e);
      }
    }

    const isQuotaExceeded = localStorage.getItem("eduauto_firestore_quota_exceeded") === "true";
    if (isQuotaExceeded) {
      setQuotaWarning("Firebase quota exceeded. Operating in resilient local storage mode.");
      return;
    }

    const isSuperAdmin = appUser.role === "superadmin";

    getDoc(doc(db, "settings", user.uid))
      .then((snap) => {
        if (!snap.exists()) return;
        const remote = snap.data() as WPSettings;
        if (Array.isArray(remote.publishers) && remote.publishers.length > 0) {
          savePublishers(remote.publishers);
        }
        setSettings((prev) => ({
          ...remote,
          ...prev,
          communitySocialLinks: prev.communitySocialLinks || remote.communitySocialLinks,
          sites: prev.sites,
        }));
      })
      .catch(() => {});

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
      setQuotaWarning("Firebase quota / limits reached. Operating in resilient local storage mode.");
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
      setQuotaWarning("Firebase quota / limits reached. Operating in resilient local storage mode.");
    });

    // Sync Personas
    const personasQuery = query(collection(db, "personas"));
    const unsubscribePersonas = onSnapshot(personasQuery, (snap) => {
      const data = snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Persona));
      setPersonas(data);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "personas_sync");
      setQuotaWarning("Firebase quota / limits reached. Operating in resilient local storage mode.");
    });

    // Sync Drafts (Cloud Sync)
    const draftsQuery = query(collection(db, "drafts"), where("userId", "==", user.uid));
    const unsubscribeDrafts = onSnapshot(draftsQuery, (snap) => {
      const cloudDrafts = snap.docs.map(doc => doc.data() as ArticleDraft);
      if (cloudDrafts.length > 0 || (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites)) {
        setDrafts(cloudDrafts);
        // Also update local storage for offline access
        saveDraftsLocally(user.uid, cloudDrafts);
      }
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "drafts_sync");
      setQuotaWarning("Firebase quota / limits reached. Operating in resilient local storage mode.");
    });

    return () => {
      unsubscribeSites();
      unsubscribeTeam();
      unsubscribePersonas();
      unsubscribeDrafts();
    };
  }, [user?.uid, appUser?.role, appUserAllowedSitesKey]);

  // Periodically sync server-side background bulk jobs into Drafts & Gap Reports
  useEffect(() => {
    if (!user || !appUser) return;

    const runBgSync = async () => {
      if (isSyncingBgRef.current) return;
      isSyncingBgRef.current = true;
      try {
        const result = await syncBackgroundJobsToDrafts({
          userId: user.uid,
          isSuperAdmin: appUser.role === "superadmin",
          currentDrafts: draftsRef.current,
          onMergeDrafts: (newDrafts) => {
            if (newDrafts.length === 0) return;
            setDrafts((prev) => {
              const existingIds = new Set(prev.map((d) => d.id));
              const merged = [...prev, ...newDrafts.filter((d) => !existingIds.has(d.id))];
              saveDraftsLocally(user.uid, merged);
              return merged;
            });
          },
        });
        const activeCount = (result.jobs || []).filter(
          (j) => j.status === "pending" || j.status === "processing"
        ).length;
        setActiveBgJobsCount(activeCount);

        const notesResult = await syncNotesJobsToDrafts({
          userId: user.uid,
          isSuperAdmin: appUser.role === "superadmin",
          currentDrafts: draftsRef.current,
          onMergeDrafts: (changedDrafts) => {
            if (changedDrafts.length === 0) return;
            setDrafts((prev) => {
              const map = new Map<string, ArticleDraft>(prev.map((d) => [d.id, d]));
              for (const d of changedDrafts) map.set(d.id, d);
              const merged = Array.from(map.values());
              saveDraftsLocally(user.uid, merged);
              return merged;
            });
          },
        });
        const activeNotesCount = (notesResult.jobs || []).filter(
          (j) => j.status === "pending" || j.status === "processing"
        ).length;
        setActiveNotesJobsCount(activeNotesCount);
      } catch (err) {
        console.warn("Background bulk sync tick failed:", err);
      } finally {
        isSyncingBgRef.current = false;
      }
    };

    const initialTimer = setTimeout(runBgSync, 2500);
    const interval = setInterval(runBgSync, 15000);
    return () => {
      clearTimeout(initialTimer);
      clearInterval(interval);
    };
  }, [user, appUser]);

  // API Server Health Check on mount
  useEffect(() => {
    const checkHealthWithRetry = (retryCount = 0) => {
      fetch("/api/health")
        .then(res => {
          if (!res.ok) {
            throw new Error(`Server returned status ${res.status}`);
          }
          const contentType = res.headers.get("content-type");
          if (!contentType || !contentType.includes("application/json")) {
            throw new Error(`Expected JSON but got "${contentType}"`);
          }
          return res.json();
        })
        .then(data => console.log("API Server Health:", data))
        .catch(err => {
          if (retryCount < 10) {
            console.warn(`API Server Health check failed (attempt ${retryCount + 1}), retrying in 3s... (This is normal during dev server restarts or container boots)`);
            setTimeout(() => checkHealthWithRetry(retryCount + 1), 3000);
          } else {
            console.error("API Server Health Check Failed after 10 attempts:", err);
          }
        });
    };
    checkHealthWithRetry();
  }, []);

  // Check Scheduled Posts
  useEffect(() => {
    if (!user) return;

    const checkScheduled = async () => {
      if (isCheckingScheduleRef.current) return;
      const currentDrafts = draftsRef.current;
      const currentSettings = settingsRef.current;
      if (currentDrafts.length === 0 || currentSettings.sites.length === 0) return;

      isCheckingScheduleRef.current = true;
      try {
        const now = Date.now();
        const duePosts = currentDrafts.filter(d => {
          const activeVersion = d.versions?.find(v => v.id === d.activeVersionId) || d.versions?.[0];
          if (!activeVersion) return false;
          return activeVersion?.status === "scheduled" && activeVersion?.scheduledAt && activeVersion?.scheduledAt <= now;
        });

        for (const draft of duePosts) {
          try {
            const activeVersion = draft.versions?.find(v => v.id === draft.activeVersionId) || draft.versions?.[0];
            if (!activeVersion) continue;

            const targetSite = currentSettings.sites.find(s => s.id === activeVersion.targetSiteId);
            if (!targetSite) continue;

            console.log(`Auto-publishing scheduled post: ${draft.id}`);

            let res: Response | undefined;
            let publishSuccess = false;
            let publishAttempt = 0;
            const maxPublishRetries = 5;

            const publisherProfile = resolvePublisherById(
              activeVersion.publisherId || currentSettings.defaultPublisherId,
              currentSettings.publishers
            );
            const authorId = resolveWpAuthorId(publisherProfile, targetSite, activeVersion.siteName);

            while (publishAttempt < maxPublishRetries) {
              try {
                res = await fetch("/api/publish", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    wpUrl: targetSite.wpUrl,
                    username: targetSite.username,
                    password: targetSite.appPassword,
                    title: activeVersion.title,
                    seoTitle: activeVersion.seoTitle,
                    slug: activeVersion.urlSlug,
                    content: activeVersion.content,
                    excerpt: activeVersion.excerpt,
                    status: "publish",
                    tags: activeVersion.tags,
                    categories: activeVersion.categories,
                    wpPostId: activeVersion.wpPostId,
                    featuredImageUrl: activeVersion.featuredImageUrl,
                    faqs: activeVersion.faqs,
                    focusKeyword: activeVersion.focusKeyword || activeVersion.seoKeywords?.[0] || undefined,
                    seoKeywords: activeVersion.seoKeywords || undefined,
                    schemaType: resolveEffectiveSchemaType(activeVersion),
                    indexNowKey: targetSite.indexNowKey || undefined,
                    autoIndexNow: targetSite.autoIndexNow ?? Boolean(targetSite.indexNowKey),
                    sitemapUrl: targetSite.sitemapUrl || undefined,
                    authorId,
                    socialMedia: currentSettings.socialMedia,
                    socialMediaSnippets: activeVersion.socialMediaSnippets,
                  }),
                });
                publishSuccess = true;
                break;
              } catch (netErr: any) {
                publishAttempt++;
                if (publishAttempt >= maxPublishRetries) {
                  console.warn(`Unreachable network error during auto-publish for draft ${draft.id} after ${maxPublishRetries} attempts. Will retry later.`, netErr);
                  break;
                }
                console.warn(`Auto-publish network error for draft ${draft.id} (attempt ${publishAttempt}/${maxPublishRetries}), retrying in 3s...`);
                await new Promise(resolve => setTimeout(resolve, 3000));
              }
            }

            if (!publishSuccess || !res) {
              continue;
            }

            const contentType = res.headers.get("content-type");
            const isHtml = contentType && contentType.includes("text/html");
            if (isHtml) {
              const text = await res.text();
              if (text.includes("Starting Server...") || text.includes("<title>Starting Server...")) {
                console.warn("API Server is currently starting up or restarting. Skipping schedule check and will retry on next tick.");
                continue;
              }
              throw new Error(`WordPress server returned HTML instead of JSON. Response text: ${text.substring(0, 150)}`);
            }

            if (res.ok) {
              if (!contentType || !contentType.includes("application/json")) {
                const text = await res.text();
                throw new Error(`WordPress server returned OK but content-type is "${contentType}" instead of JSON. Response text: ${text.substring(0, 200)}`);
              }

              const data = await res.json();
              let updatedDraftToPersist: ArticleDraft | null = null;

              setDrafts(prev => {
                const next = prev.map(d => {
                  if (d.id === draft.id) {
                    const updatedVersions = d.versions?.map(v => {
                      if (v.id === activeVersion.id) {
                        return {
                          ...v,
                          status: "published" as const,
                          publishedUrl: data.postUrl,
                          wpPostId: data.wpPostId != null ? String(data.wpPostId) : v.wpPostId,
                          scheduledAt: null
                        };
                      }
                      return v;
                    });
                    const nextDraft: ArticleDraft = {
                      ...d,
                      status: "published" as const,
                      publishedUrl: data.postUrl || d.publishedUrl,
                      wpPostId: data.wpPostId != null ? String(data.wpPostId) : d.wpPostId,
                      versions: updatedVersions
                    };
                    updatedDraftToPersist = nextDraft;
                    return nextDraft;
                  }
                  return d;
                });
                saveDraftsLocally(user.uid, next);
                return next;
              });

              if (updatedDraftToPersist) {
                try {
                  await setDoc(doc(db, "drafts", draft.id), sanitizeForFirestore(updatedDraftToPersist));
                } catch (fsErr) {
                  handleFirestoreError(fsErr, OperationType.WRITE, `drafts/${draft.id}`);
                }
              }

              await logActivity("auto_publish", `Auto-published scheduled post: ${activeVersion.title}`);
            } else {
              const errContentType = res.headers.get("content-type");
              let errMsg = `Server returned status ${res.status}`;
              if (errContentType && errContentType.includes("application/json")) {
                const errData = await res.json();
                errMsg = errData.error || errMsg;
              } else {
                const text = await res.text();
                errMsg = `${errMsg}. Response text: ${text.substring(0, 150)}`;
              }
              throw new Error(errMsg);
            }
          } catch (error) {
            console.warn(`Failed to auto-publish draft ${draft.id}:`, error);
          }
        }
      } finally {
        isCheckingScheduleRef.current = false;
      }
    };

    const interval = setInterval(checkScheduled, 60000);
    const initialTimer = setTimeout(checkScheduled, 5000);

    return () => {
      clearInterval(interval);
      clearTimeout(initialTimer);
    };
  }, [user]);

  const handleLogin = async () => {
    if (isLoggingIn) return;
    setIsLoggingIn(true);
    setLoginError("");
    try {
      await signInWithGooglePopupSafe(googleProvider);
      logActivity("login", "User logged in via Google").catch(() => {});
    } catch (error: any) {
      const code = error?.code || "";
      console.warn("Google sign-in did not complete:", code || error?.message || error);

      if (code === "auth/network-request-failed") {
        setLoginError(
          "Network error while contacting Google Authentication. Check your internet connection, disable ad-blockers or Brave Shields for this site, and try again."
        );
      } else if (code === "auth/popup-blocked") {
        setLoginError(
          "Sign-in popup was blocked by your browser. Please allow popups for this site and try again."
        );
      } else if (code === "auth/popup-in-progress") {
        setLoginError(
          "A Google sign-in window is already open. Please finish or close it first."
        );
      } else if (code === "auth/popup-timeout-race") {
        setLoginError(
          "Sign-in took too long to finish after the popup closed. Please check your connection and try again."
        );
      } else if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        setLoginError("Sign-in popup was closed before finishing. Click below to try again.");
      } else if (code === "auth/unauthorized-domain") {
        setLoginError(
          "This domain is not authorized in Firebase Authentication. Add it under Authorized Domains in the Firebase Console."
        );
      } else {
        setLoginError(error?.message || "Failed to sign in with Google. Please try again.");
      }
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      await logActivity("logout", "User logged out");
      clearAllGoogleOAuthTokens();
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
      const mergedSites =
        Array.isArray(newSettings.sites) && newSettings.sites.length > 0
          ? newSettings.sites
          : (settingsRef.current.sites || []);
      const settingsToSave: WPSettings = {
        ...newSettings,
        sites: mergedSites,
        userId: user.uid,
      };
      if (Array.isArray(settingsToSave.publishers) && settingsToSave.publishers.length > 0) {
        savePublishers(settingsToSave.publishers);
      }
      localStorage.setItem(`settings_${user.uid}`, JSON.stringify(settingsToSave));
      setSettings(prev => ({
        ...settingsToSave,
        sites: mergedSites.length > 0 ? mergedSites : prev.sites,
      }));
      setDoc(
        doc(db, "settings", user.uid),
        sanitizeForFirestore(settingsToSave),
        { merge: true }
      ).catch((err) => {
        console.warn("Could not sync settings doc to Firestore:", err);
      });
      await logActivity("settings_update", "Updated WordPress settings");
    } catch (error) {
      console.error("Failed to save settings locally", error);
    }
  };

  const handleEditDraft = (draft: ArticleDraft) => {
    const currentTab = activeTabRef.current;
    const currentTop = mainScrollRef.current?.scrollTop || 0;
    const currentLeft = mainScrollRef.current?.scrollLeft || 0;

    if (currentTab !== "editor") {
      tabScrollPositionsRef.current[currentTab] = { top: currentTop, left: currentLeft };
      returnTabRef.current = currentTab;
      setReturnTab(currentTab);
      navHistoryRef.current = [
        ...navHistoryRef.current.slice(-29),
        { tab: currentTab, scrollTop: currentTop, scrollLeft: currentLeft },
      ];
      setNavHistoryLength(navHistoryRef.current.length);
    }

    setLastOpenedDraftId(draft.id);
    editingDraftRef.current = draft;
    setEditingDraft(draft);
    try {
      window.history.pushState({ app: "eduauto", tab: "editor", draftId: draft.id }, "", window.location.pathname);
    } catch {}
    activeTabRef.current = "editor";
    setActiveTab("editor");
    restoreScrollPosition(0, 0);
  };

  if (!isAuthReady) {
    return <LoadingScreen />;
  }

  if (!user) {
    return (
      <div className="min-h-screen w-screen flex flex-col items-center justify-center bg-background p-6 relative">
        <div className="absolute top-4 right-4 flex items-center gap-2">
          <div className="bg-primary rounded-xl p-1 shadow-md">
            <ThemeSelector mode={themeMode} onChange={handleThemeChange} variant="compact" />
          </div>
        </div>
        <div className="max-w-md w-full bg-card rounded-3xl shadow-2xl border border-border p-10 text-center">
          <div className="w-20 h-20 bg-emerald-500 rounded-2xl flex items-center justify-center mx-auto mb-8 shadow-lg shadow-emerald-500/20 rotate-3">
            <PenTool className="w-10 h-10 text-white -rotate-3" />
          </div>
          <h1 className="text-3xl font-bold text-foreground mb-2">EduAuto Post</h1>
          <p className="text-muted-foreground mb-6">
            AI-powered content pipeline for teacher.co.ke. Sign in to manage your drafts and publish articles.
          </p>
          {loginError && (
            <div className="mb-5 p-3.5 rounded-xl bg-destructive/10 border border-destructive/20 text-left flex items-start gap-2.5 text-xs text-destructive font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{loginError}</span>
            </div>
          )}
          <button
            type="button"
            onClick={handleLogin}
            disabled={isLoggingIn}
            className="w-full flex items-center justify-center gap-3 bg-primary hover:bg-primary-hover text-white py-4 rounded-2xl font-bold transition-all shadow-xl shadow-slate-900/10 group disabled:opacity-60"
          >
            {isLoggingIn ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              <LogIn className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
            )}
            {isLoggingIn ? "Signing in..." : "Sign in with Google"}
          </button>
          <p className="text-[10px] text-muted-foreground mt-8 uppercase tracking-widest font-bold">
            Secure Authentication via Google
          </p>
        </div>
        <OfflineIndicator />
      </div>
    );
  }

  const isSuperAdmin = appUser?.role === "superadmin";

  return (
    <ErrorBoundary>
      <SecurityPinProvider userId={user.uid}>
      <OfflineIndicator />
      <div className="flex h-screen bg-background text-foreground font-sans overflow-hidden flex-col md:flex-row">
      
      {quotaWarning && (
        <div className="absolute top-0 inset-x-0 z-50 bg-amber-500 text-slate-950 px-4 py-2 text-xs font-bold flex items-center justify-between gap-3 shadow-md">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{quotaWarning}</span>
          </div>
          <button type="button" onClick={() => setQuotaWarning(null)} className="p-1 rounded hover:bg-black/10">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      
      {/* Mobile Header */}
      <div className="md:hidden bg-primary text-white p-4 flex justify-between items-center z-30 shadow-lg border-b border-white/5">
        <div className="flex items-center gap-2.5 min-w-0">
          {navHistoryLength > 0 && activeTab !== "editor" ? (
            <button
              type="button"
              onClick={() => handleGoBack()}
              title={`Back to ${TAB_LABELS[navHistoryRef.current[navHistoryRef.current.length - 1]?.tab || "dashboard"]}`}
              className="w-9 h-9 bg-white/15 hover:bg-white/25 rounded-xl flex items-center justify-center backdrop-blur-sm border border-white/15 shrink-0 transition-colors"
            >
              <ChevronLeft className="w-5 h-5 text-white" />
            </button>
          ) : (
            <div className="w-10 h-10 bg-white/10 rounded-xl flex items-center justify-center backdrop-blur-sm border border-white/10 shrink-0">
              <LayoutDashboard className="w-6 h-6 text-white" />
            </div>
          )}
          <div className="min-w-0">
            <h1 className="text-lg font-black tracking-tight leading-tight truncate">
              EduAuto
            </h1>
            {activeTab !== "dashboard" && (
              <p className="text-[10px] font-bold text-white/70 uppercase tracking-wider truncate">
                {TAB_LABELS[activeTab]}
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton variant="header" />
          <ThemeSelector mode={themeMode} onChange={handleThemeChange} variant="compact" />
          <button onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)} className="p-2 hover:bg-white/10 rounded-xl transition-colors">
            {isMobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
          </button>
        </div>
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
        className={`fixed inset-y-0 left-0 transform ${isMobileMenuOpen ? "translate-x-0" : "-translate-x-full"} md:relative md:translate-x-0 md:shrink-0 ${isSidebarCollapsed ? "md:w-[72px]" : "md:w-60 xl:w-64"} w-64 bg-primary text-primary-foreground flex flex-col transition-all duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] z-50 shadow-2xl border-r border-white/5`}
      >
        <button
          onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
          aria-label={isSidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="hidden md:flex absolute -right-3 top-10 w-6 h-6 bg-white rounded-full items-center justify-center text-primary shadow-[0_4px_10px_rgba(0,0,0,0.2)] hover:scale-110 transition-transform z-30 border border-border"
        >
          {isSidebarCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
        </button>

        <div className={`px-5 py-5 ${isSidebarCollapsed ? "md:px-3 md:items-center" : ""} flex justify-between items-center border-b border-white/5`}>
          <div className={`flex items-center gap-3 ${isSidebarCollapsed ? "md:hidden" : ""}`}>
            <div className="w-10 h-10 bg-white/10 rounded-xl flex items-center justify-center backdrop-blur-sm border border-white/10 shadow-inner">
              <LayoutDashboard className="w-6 h-6 text-white" />
            </div>
            <div>
              <h1 className="font-black text-xl tracking-tight leading-none text-white">EduAuto</h1>
              <span className="text-[10px] font-bold text-white/40 uppercase tracking-widest mt-1 block">Publisher Pro</span>
            </div>
          </div>
          {isSidebarCollapsed && (
            <div className="hidden md:flex w-10 h-10 bg-white/10 rounded-xl items-center justify-center mx-auto border border-white/10 shadow-inner">
              <LayoutDashboard className="w-6 h-6 text-white" />
            </div>
          )}
          <button onClick={() => setIsMobileMenuOpen(false)} className="md:hidden p-2 hover:bg-white/10 rounded-xl text-white/40">
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 px-2.5 py-3 space-y-1 overflow-y-auto scrollbar-hide">
          {[
            { id: "dashboard", icon: LayoutDashboard, label: "Dashboard" },
            { id: "editor", icon: PenTool, label: "Article Editor" },
            { id: "bulk", icon: Upload, label: "Bulk Generator" },
            { id: "notes", icon: BookOpen, label: "Notes to Posts" },
            { id: "branding", icon: Sparkles, label: "Image Branding" },
            { id: "resources", icon: Download, label: "Resource Hub" },
            { id: "calendar", icon: Calendar, label: "Schedule" },
            { id: "personas", icon: UserIcon, label: "Personas" },
            { id: "team", icon: Users, label: "Team" },
            { id: "analytics", icon: BarChart3, label: "Analytics" },
            { id: "rank-refresh", icon: TrendingUp, label: "Rank & Refresh" },
            { id: "seo-health", icon: ShieldCheck, label: "SEO & Site Health" },
            { id: "competitors", icon: Target, label: "Competitors" },
            { id: "activity", icon: History, label: "Activity" },
            { id: "usage", icon: Activity, label: "API Usage" },
            { id: "settings", icon: SettingsIcon, label: "Settings" },
            { id: "help", icon: HelpCircle, label: "Help Center" },
          ].map((item) => (
            <button
              key={item.id}
              onClick={() => { navigateToTab(item.id as AppTab); setIsMobileMenuOpen(false); }}
              title={item.label}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl transition-all group relative ${
                activeTab === item.id 
                  ? "bg-white/10 text-white shadow-md border border-white/10 font-semibold" 
                  : "hover:bg-white/5 text-white/70 hover:text-white"
              } ${isSidebarCollapsed ? "md:justify-center" : ""}`}
            >
              <item.icon className={`w-4 h-4 shrink-0 transition-transform group-hover:scale-110 ${activeTab === item.id ? "text-white" : "text-white/60"}`} />
              <span className={`text-xs tracking-normal truncate flex-1 text-left ${isSidebarCollapsed ? "md:hidden" : ""}`}>{item.label}</span>
              {item.id === "bulk" && activeBgJobsCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-emerald-400 text-slate-950 text-[10px] font-black tabular-nums">
                  {activeBgJobsCount}
                </span>
              )}
              {item.id === "notes" && activeNotesJobsCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-emerald-400 text-slate-950 text-[10px] font-black tabular-nums">
                  {activeNotesJobsCount}
                </span>
              )}
              {item.id === "resources" && uploadBatch.activeCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-sky-400 text-slate-950 text-[10px] font-black tabular-nums">
                  {uploadBatch.overallPct}%
                </span>
              )}
              {activeTab === item.id && (
                <div className="absolute left-0 w-1 h-5 bg-white rounded-r-full shadow-[0_0_8px_rgba(255,255,255,0.6)]" />
              )}
            </button>
          ))}
        </nav>

        <div className="p-4 border-t border-white/10 bg-white/5 backdrop-blur-sm space-y-3">
          <div className="space-y-2">
            <ThemeSelector mode={themeMode} onChange={handleThemeChange} variant="sidebar" collapsed={isSidebarCollapsed && !isMobileMenuOpen} />
            <PWAInstallButton variant="sidebar" collapsed={isSidebarCollapsed && !isMobileMenuOpen} />
          </div>
          <div className={`flex items-center gap-4 pt-1 ${isSidebarCollapsed ? "md:justify-center" : ""}`}>
            {user.photoURL ? (
              <img src={user.photoURL} alt={user.displayName || ""} className="w-10 h-10 rounded-xl border border-white/10 shrink-0 object-cover shadow-lg" referrerPolicy="no-referrer" />
            ) : (
              <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-white/20 to-white/5 border border-white/10 flex items-center justify-center text-white font-bold text-sm shadow-inner shrink-0">
                {user.displayName?.charAt(0) || "U"}
              </div>
            )}
            <div className={`flex-1 min-w-0 ${isSidebarCollapsed ? "md:hidden" : ""}`}>
              <div className="flex items-center gap-2">
                <p className="text-sm font-bold text-white truncate">{user.displayName || "User"}</p>
                {isSuperAdmin && <span className="text-[8px] bg-white/20 text-white px-1 rounded uppercase font-bold tracking-tighter">Admin</span>}
              </div>
              <button 
                onClick={handleLogout}
                className="text-[10px] text-white/60 hover:text-destructive transition-colors flex items-center gap-1 mt-0.5"
              >
                <LogOut className="w-2.5 h-2.5" /> Sign Out
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div ref={mainScrollRef} className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden relative bg-background">
        {uploadBatch.activeCount > 0 && activeTab !== "resources" && (
          <div className="sticky top-0 z-20 bg-card/95 backdrop-blur border-b border-info/25 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-info shrink-0" />
              <span className="font-bold text-foreground truncate">
                Uploading {uploadBatch.completedCount + 1}/{uploadBatch.items.length} resource files ({uploadBatch.overallPct}%)
              </span>
              <span className="text-muted-foreground hidden sm:inline tabular-nums">
                &bull; {formatBytes(uploadBatch.remainingBytes)} remaining
                {uploadBatch.combinedSpeedBps > 0 ? ` · ${formatSpeed(uploadBatch.combinedSpeedBps)}` : ""}
              </span>
            </div>
            <button
              type="button"
              onClick={() => navigateToTab("resources")}
              className="px-2.5 py-1 rounded-lg bg-info/15 text-info hover:bg-info/25 font-bold shrink-0"
            >
              View Progress
            </button>
          </div>
        )}
        {(() => {
          const visibleBackgroundTab = activeTab === "editor" ? returnTab : activeTab;
          return (
            <div className={activeTab === "editor" ? "hidden" : "min-h-full"}>
        {visibleBackgroundTab === "dashboard" && (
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
            onSaveSettings={saveSettings}
            lastEditedDraftId={lastOpenedDraftId}
          />
        )}
        {visibleBackgroundTab === "calendar" && (
          <CalendarView drafts={drafts} onEdit={handleEditDraft} />
        )}
        {visibleBackgroundTab === "settings" && (
          <Settings
            settings={settings}
            onSave={saveSettings}
            isSuperAdmin={isSuperAdmin}
            themeMode={themeMode}
            onThemeChange={handleThemeChange}
            initialTab={settingsInitialTab}
          />
        )}
        {visibleBackgroundTab === "competitors" && (
          <CompetitorGapAnalysis 
            siteUrl={settings.sites[0]?.wpUrl || ""} 
            sites={settings.sites}
            optimization={settings.apiOptimizationSettings}
            savedCompetitors={settings.competitors}
            drafts={drafts}
            onSendToBulk={(payload) => {
              setPendingBulkPrefill(payload);
              navigateToTab("bulk");
            }}
            onOpenDraft={handleEditDraft}
          />
        )}
        {visibleBackgroundTab === "team" && (
          <TeamCollaboration 
            members={teamMembers.map(m => ({
              id: m.id,
              name: m.name,
              email: m.email,
              role: m.role as any,
              allowedSiteIds: m.allowedSiteIds || []
            }))} 
            currentUserId={user.uid}
            onAddMember={async (m) => {
              if (!isSuperAdmin) return { ok: false, message: "Only superadmins can manage team members." };
              try {
                // Find existing user by email
                const userQuery = query(collection(db, "users"), where("email", "==", m.email));
                const uSnap = await getDocs(userQuery);
                
                if (!uSnap.empty) {
                  const userDoc = uSnap.docs[0];
                  const existingData = userDoc.data() as AppUser;
                  try {
                    await setDoc(doc(db, "users", userDoc.id), {
                      id: userDoc.id,
                      email: existingData.email || m.email,
                      name: m.name || existingData.name || "User",
                      role: m.role,
                      allowedSiteIds: m.allowedSiteIds || []
                    }, { merge: true });
                    await logActivity("team_update", `Updated member: ${m.email} with role ${m.role}`);
                    return { ok: true };
                  } catch (error: any) {
                    handleFirestoreError(error, OperationType.WRITE, `users/${userDoc.id}`);
                    return { ok: false, message: error?.message || "Permission denied updating member." };
                  }
                } else {
                  return { ok: false, message: "User must sign in with Google at least once before being assigned permissions." };
                }
              } catch (error: any) {
                handleFirestoreError(error, OperationType.GET, "users");
                console.error("Failed to update team member", error);
                return { ok: false, message: error?.message || "Failed to look up team member." };
              }
            }} 
            onUpdateMember={async (m) => {
              if (!isSuperAdmin) return { ok: false, message: "Only superadmins can edit team members." };
              try {
                await setDoc(doc(db, "users", m.id), {
                  id: m.id,
                  email: m.email,
                  role: m.role,
                  allowedSiteIds: m.allowedSiteIds || [],
                  name: m.name
                }, { merge: true });
                await logActivity("team_update", `Updated member: ${m.email} with role ${m.role}`);
                return { ok: true };
              } catch (error: any) {
                handleFirestoreError(error, OperationType.WRITE, `users/${m.id}`);
                console.error("Failed to update team member", error);
                return { ok: false, message: error?.message || "Failed to update team member." };
              }
            }}
            onDeleteMember={async (memberId) => {
              if (!isSuperAdmin) return { ok: false, message: "Only superadmins can remove team members." };
              if (memberId === user.uid) {
                return { ok: false, message: "You cannot delete your own account." };
              }
              try {
                await deleteDoc(doc(db, "users", memberId));
                await logActivity("team_delete", `Removed team member: ${memberId}`);
                return { ok: true };
              } catch (error: any) {
                handleFirestoreError(error, OperationType.DELETE, `users/${memberId}`);
                console.error("Failed to delete team member", error);
                return { ok: false, message: error?.message || "Failed to delete team member." };
              }
            }}
            isSuperAdmin={isSuperAdmin}
            sites={settings.sites}
          />
        )}
        {visibleBackgroundTab === "analytics" && (
          <PerformanceAnalytics 
            siteId={settings.sites[0]?.id || ""} 
            siteName={settings.sites[0]?.name}
            siteUrl={settings.sites[0]?.wpUrl}
            sites={settings.sites}
            drafts={drafts}
            publishedCount={drafts.filter(d => d.status === "published").length}
            optimization={settings.apiOptimizationSettings}
            onOpenDraft={handleEditDraft}
          />
        )}
        {visibleBackgroundTab === "seo-health" && (
          <SiteMaintenanceHub
            settings={settings}
            drafts={drafts}
            isSuperAdmin={isSuperAdmin}
            onOpenDraft={handleEditDraft}
            onSendToBulk={(payload) => {
              setPendingBulkPrefill(payload);
              navigateToTab("bulk");
            }}
            onSaveDraft={async (draftToSave) => {
              if (!user) return;
              setDrafts((prev) => {
                const exists = prev.some((d) => d.id === draftToSave.id);
                const nextDrafts = exists
                  ? prev.map((d) => (d.id === draftToSave.id ? draftToSave : d))
                  : [...prev, draftToSave];
                saveDraftsLocally(user.uid, nextDrafts);
                return nextDrafts;
              });
              try {
                await setDoc(
                  doc(db, "drafts", draftToSave.id),
                  sanitizeForFirestore({ ...draftToSave, userId: user.uid })
                );
              } catch (err) {
                console.error("Failed to sync refreshed draft to Firestore", err);
              }
            }}
          />
        )}
        {visibleBackgroundTab === "rank-refresh" && (
          <SearchRankRefresh
            sites={settings.sites}
            userId={user.uid}
            optimization={settings.apiOptimizationSettings}
          />
        )}
        {visibleBackgroundTab === "activity" && isSuperAdmin && (
          <ActivityLogView isSuperAdmin={isSuperAdmin} />
        )}
        {visibleBackgroundTab === "usage" && isSuperAdmin && (
          <ApiUsageView isSuperAdmin={isSuperAdmin} />
        )}
        {visibleBackgroundTab === "personas" && (
          <PersonaManagement isSuperAdmin={isSuperAdmin} />
        )}
        {visibleBackgroundTab === "bulk" && (
          <BulkGenerator 
            isSuperAdmin={isSuperAdmin} 
            personas={personas} 
            optimization={settings.apiOptimizationSettings}
            drafts={drafts}
            setDrafts={setDrafts}
            settings={settings}
            onSaveSettings={saveSettings}
            prefillPayload={pendingBulkPrefill}
            onConsumePrefill={() => setPendingBulkPrefill(null)}
            onOpenDraft={handleEditDraft}
          />
        )}
        {visibleBackgroundTab === "notes" && (
          <NotesToPosts
            isSuperAdmin={isSuperAdmin}
            optimization={settings.apiOptimizationSettings}
            personas={personas}
            drafts={drafts}
            setDrafts={setDrafts}
            settings={settings}
            onOpenDraft={handleEditDraft}
          />
        )}
        {visibleBackgroundTab === "branding" && (
          <StandaloneBranding settings={settings} onSaveSettings={saveSettings} />
        )}
        {visibleBackgroundTab === "resources" && (
          <ResourceGenerator 
            settings={settings}
            drafts={drafts}
            setDrafts={setDrafts}
            onComplete={(draft) => {
              handleEditDraft(draft);
            }}
            onEdit={handleEditDraft}
            lastEditedDraftId={lastOpenedDraftId}
            onOpenSocialSettings={() => {
              setSettingsInitialTab("social");
              navigateToTab("settings");
            }}
          />
        )}
        {visibleBackgroundTab === "help" && (
          <Help />
        )}
            </div>
          );
        })()}
        {activeTab === "editor" && !editingDraft && (
          <div className="p-8 max-w-xl mx-auto mt-10 bg-card border border-border rounded-3xl shadow-sm text-center space-y-4">
            <PenTool className="w-10 h-10 text-primary mx-auto" />
            <h2 className="text-xl font-bold text-foreground">No Draft Selected</h2>
            <p className="text-sm text-muted-foreground">
              Select a post from Dashboard, Resource Hub, Notes to Posts, or Bulk Generator to edit it.
            </p>
            <button
              type="button"
              onClick={() => handleCloseEditor()}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-primary text-white rounded-xl text-sm font-bold hover:bg-primary-hover transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
              Back to {TAB_LABELS[returnTab] || "Previous Page"}
            </button>
          </div>
        )}
        {activeTab === "editor" && editingDraft && (
          <ArticleEditor
            draft={editingDraft}
            allDrafts={drafts}
            settings={settings}
            onSaveSettings={saveSettings}
            isSuperAdmin={isSuperAdmin}
            allowedSiteIds={appUser?.allowedSiteIds || []}
            personas={personas}
            backLabel={TAB_LABELS[returnTab] || "Back"}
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
                      const opt = await optimizeBase64Image(img.url, settings.imageOptimization, true);
                      const imgMeta = await generateAutoImageMetadata(
                        {
                          base64: opt.base64,
                          mimeType: opt.mimeType,
                          fileName: img.name,
                          articleTitle: activeV?.title || "Kenyan Education Update",
                          articleTopic: activeV?.title || img.name,
                          seoKeywords: activeV?.seoKeywords,
                        },
                        settings.apiOptimizationSettings
                      );
                      const seoFileName = slugifySeoFileName(imgMeta.seoFileName || img.name || activeV?.title || "editorial-image", opt.mimeType);
                      if (targetSite) {
                        const res = await fetch("/api/wp-upload", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            wpUrl: targetSite.wpUrl,
                            username: targetSite.username,
                            password: targetSite.appPassword,
                            fileData: opt.base64,
                            fileName: seoFileName,
                            mimeType: opt.mimeType,
                            title: img.alt || imgMeta.alt,
                            alt_text: img.alt || imgMeta.alt,
                            caption: img.caption || imgMeta.caption,
                            description: img.description || imgMeta.description,
                            tags: img.tags?.length ? img.tags : imgMeta.tags,
                          })
                        });
                        const data = await res.json();
                        if (!res.ok) throw new Error(data.error || "Failed to upload to WordPress");
                        processedImages[i] = {
                          ...img,
                          url: data.url,
                          name: seoFileName,
                          alt: img.alt || imgMeta.alt,
                          caption: img.caption || imgMeta.caption,
                          description: img.description || imgMeta.description,
                          tags: img.tags?.length ? img.tags : imgMeta.tags,
                          seoFileName,
                          optimized: opt.wasOptimized,
                          originalSizeKB: opt.originalSizeKB,
                          optimizedSizeKB: opt.optimizedSizeKB,
                          mimeType: opt.mimeType,
                        };
                      } else {
                        // Fallback to Firebase if no WP site configured
                        const storageRef = ref(storage, `images/${user.uid}/${updated.id}/${img.id}_${seoFileName}`);
                        const uploadPromise = uploadString(storageRef, opt.base64, 'data_url');
                        let timeoutId: NodeJS.Timeout;
                        const timeoutPromise = new Promise<never>((_, reject) => {
                          timeoutId = setTimeout(() => reject(new Error("Upload timed out")), 120000);
                        });
                        await Promise.race([uploadPromise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
                        const downloadURL = await getDownloadURL(storageRef);
                        processedImages[i] = {
                          ...img,
                          url: downloadURL,
                          name: seoFileName,
                          alt: img.alt || imgMeta.alt,
                          caption: img.caption || imgMeta.caption,
                          description: img.description || imgMeta.description,
                          tags: img.tags?.length ? img.tags : imgMeta.tags,
                          seoFileName,
                          optimized: opt.wasOptimized,
                          originalSizeKB: opt.originalSizeKB,
                          optimizedSizeKB: opt.optimizedSizeKB,
                          mimeType: opt.mimeType,
                        };
                      }
                    } catch (err) {
                      console.error("Failed to upload legacy base64 image:", err);
                    }
                  }
                }
                // Check for base64 image suggestions and upload them
                const processedSuggestions = [...(updated.imageSuggestions || [])];
                for (let i = 0; i < processedSuggestions.length; i++) {
                  const suggestion = processedSuggestions[i];
                  if (suggestion.url && suggestion.url.startsWith('data:image')) {
                    try {
                      const imageId = crypto.randomUUID();
                      const opt = await optimizeBase64Image(suggestion.url, settings.imageOptimization, true);
                      const imgMeta = await generateAutoImageMetadata(
                        {
                          base64: opt.base64,
                          mimeType: opt.mimeType,
                          articleTitle: activeV?.title || "Kenyan Education Update",
                          articleTopic: suggestion.description || activeV?.title || "Kenyan Education Update",
                          seoKeywords: activeV?.seoKeywords,
                        },
                        settings.apiOptimizationSettings
                      );
                      const seoFileName = slugifySeoFileName(imgMeta.seoFileName || `ai-${imageId.slice(0, 6)}`, opt.mimeType);
                      if (targetSite) {
                        const res = await fetch("/api/wp-upload", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            wpUrl: targetSite.wpUrl,
                            username: targetSite.username,
                            password: targetSite.appPassword,
                            fileData: opt.base64,
                            fileName: seoFileName,
                            mimeType: opt.mimeType,
                            title: imgMeta.alt,
                            alt_text: imgMeta.alt,
                            caption: imgMeta.caption,
                            description: imgMeta.description,
                            tags: imgMeta.tags,
                          })
                        });
                        const data = await res.json();
                        if (!res.ok) throw new Error(data.error || "Failed to upload to WordPress");
                        processedSuggestions[i] = { ...suggestion, url: data.url };
                      } else {
                        // Fallback to Firebase
                        const storageRef = ref(storage, `images/${user.uid}/${updated.id}/${seoFileName}`);
                        const uploadPromise = uploadString(storageRef, opt.base64, 'data_url');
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

                const draftToSave: ArticleDraft = {
                  ...updated,
                  wpPostId: updated.wpPostId != null ? String(updated.wpPostId) : updated.wpPostId,
                  uploadedImages: processedImages,
                  imageSuggestions: processedSuggestions,
                };

                // Optimistically update local state so UI reflects changes (like publish URLs)
                setEditingDraft(draftToSave);
                
                setDrafts(prev => {
                  const exists = prev.some(d => d.id === draftToSave.id);
                  const nextDrafts = exists
                    ? prev.map(d => d.id === draftToSave.id ? draftToSave : d)
                    : [...prev, draftToSave];
                  saveDraftsLocally(user.uid, nextDrafts);
                  return nextDrafts;
                });

                // Sync to Firestore
                try {
                  const draftRef = doc(db, "drafts", draftToSave.id);
                  await setDoc(draftRef, sanitizeForFirestore({
                    ...draftToSave,
                    userId: user.uid
                  }));
                } catch (error) {
                  console.error("Failed to sync draft to Firestore", error);
                  handleFirestoreError(error, OperationType.WRITE, `drafts/${draftToSave.id}`);
                }
                
                await logActivity("draft_save", `Saved draft: ${draftToSave.id}`);
              } catch (error) {
                console.error("Failed to process draft save", error);
              }
            }}
            onClose={() => handleCloseEditor()}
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
                handleCloseEditor();
              }}
              className="flex-1 px-6 py-3 bg-destructive hover:bg-destructive/90 text-white rounded-xl font-bold transition-all shadow-lg shadow-red-500/20"
            >
              Exit Anyway
            </button>
          </div>
        </div>
      </div>
    )}
    </SecurityPinProvider>
    </ErrorBoundary>
  );
}
