import { useState, useEffect, useRef } from "react";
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
  Bell,
  X,
  Loader2,
  AlertCircle,
  CheckCircle2,
  UserCheck,
  Lock,
  SunMoon,
  Smartphone,
  ShieldAlert
} from "lucide-react";
import { GoogleAuthProvider } from "firebase/auth";
import { WPSettings, WPSite, SocialMediaConfig, BackupSettings, BrandAssets, Competitor, ApiOptimizationSettings, ImageOptimizationSettings, AiProvider, PublisherProfile, CommunitySocialLinks, CustomSocialLink } from "../types";
import UsageBillingView from "./UsageBillingView";
import PublisherManagerModal from "./PublisherManagerModal";
import { DEFAULT_PUBLISHER_ID, loadPublishers } from "../lib/publishers";
import { formatWpSiteOptionLabel } from "../lib/editorialConfig";
import { getFilledSocialLinkItems } from "../lib/socialLinks";
import {
  auth,
  db,
  getGoogleDriveToken,
  handleFirestoreError,
  OperationType,
  sanitizeForFirestore,
  setGoogleDriveToken,
  signInWithGooglePopupSafe,
} from "../lib/firebase";
import { collection, query, where, getDocs, doc, setDoc, collectionGroup } from "firebase/firestore";
import { handleExportDatabase } from "../lib/dbExport";
import { loadDraftsLocally, saveDraftsLocally } from "../lib/storage";
import { readFileAsDataURL } from "../lib/imageUtils";
import { ThemeMode, loadThemeMode, applyThemeMode } from "../lib/theme";
import ThemeSelector from "./ThemeSelector";
import PWAInstallButton from "./PWAInstallButton";
import { useSecurityPin } from "../context/SecurityPinContext";
import { setupOrChangePinApi, updatePinPolicyApi, removePinApi } from "../lib/securityPin";

type SettingsTabId = "general" | "ai" | "branding" | "sites" | "social" | "data" | "competitors" | "usage";

export default function Settings({
  settings,
  onSave,
  isSuperAdmin = false,
  themeMode,
  onThemeChange,
  initialTab,
}: {
  settings: WPSettings;
  onSave: (s: WPSettings) => void;
  isSuperAdmin?: boolean;
  themeMode?: ThemeMode;
  onThemeChange?: (mode: ThemeMode) => void;
  initialTab?: SettingsTabId;
}) {
  const { pinStatus, setPinStatus, requirePinConfirmation } = useSecurityPin();
  const [fallbackTheme, setFallbackTheme] = useState<ThemeMode>(() => loadThemeMode());
  const effectiveThemeMode = themeMode ?? fallbackTheme;
  const handleThemeSelect = (mode: ThemeMode) => {
    if (onThemeChange) {
      onThemeChange(mode);
    } else {
      setFallbackTheme(mode);
      applyThemeMode(mode);
    }
  };
  const [sites, setSites] = useState<WPSite[]>(settings.sites || []);
  const [removedSiteIds, setRemovedSiteIds] = useState<string[]>([]);
  const [isConnectingDrive, setIsConnectingDrive] = useState(false);
  const sitesDirtyRef = useRef(false);
  const [brandVoice, setBrandVoice] = useState<string>(settings.brandVoice || "");
  const [apiOptimization, setApiOptimization] = useState<"quality" | "balanced" | "cost">(settings.apiOptimization || "balanced");
  const [optSettings, setOptSettings] = useState<ApiOptimizationSettings>({
    level: settings.apiOptimization || "balanced",
    dailyTokenBudget: 0,
    autoFlashForUtilities: true,
    enableCaching: true,
    maxArticleTokens: 4000,
    maxUtilityTokens: 600,
    contextLimit: 2200,
    enableSearchGrounding: false,
    preferFreeDailyLimit: true,
    freeDailyTokenLimit: 250000,
    freeDailyRequestLimit: 250,
    creditBalanceUsd: 0,
    creditLimitUsd: 0,
    conserveCredits: true,
    aiProviders: [
      {
        id: "gemini-default",
        name: "Google Gemini (Built-in)",
        type: "gemini",
        isEnabled: true,
        priority: 10,
        models: ["gemini-4-hydrogen", "gemini-3.1-flash-lite"],
        isFree: true
      }
    ],
    activeProviderId: "gemini-default",
    fallbackToNextProvider: true,
    ...(settings.apiOptimizationSettings || {}),
  });

  const [newProvider, setNewProvider] = useState<Partial<AiProvider>>({
    name: "",
    type: "openai",
    apiKey: "",
    isEnabled: true,
    priority: 5,
    models: ["gpt-4o", "gpt-4o-mini"]
  });

  const handleAddProvider = () => {
    if (newProvider.name && newProvider.type) {
      const provider: AiProvider = {
        id: crypto.randomUUID(),
        name: newProvider.name,
        type: newProvider.type as any,
        apiKey: newProvider.apiKey,
        isEnabled: true,
        priority: newProvider.priority || 5,
        models: newProvider.models || [],
        isFree: false
      };
      setOptSettings({
        ...optSettings,
        aiProviders: [...(optSettings.aiProviders || []), provider]
      });
      setNewProvider({ name: "", type: "openai", apiKey: "", isEnabled: true, priority: 5, models: ["gpt-4o", "gpt-4o-mini"] });
    }
  };

  const handleRemoveProvider = async (id: string) => {
    if (id === "gemini-default") {
      setStatusBanner({ type: "error", text: "Built-in Gemini provider cannot be removed." });
      return;
    }
    const target = (optSettings.aiProviders || []).find(p => p.id === id);
    const confirmed = await requirePinConfirmation({
      actionLabel: `Remove AI provider "${target?.name || id}"`,
      category: "settings",
    });
    if (!confirmed) return;
    setOptSettings({
      ...optSettings,
      aiProviders: (optSettings.aiProviders || []).filter(p => p.id !== id)
    });
  };

  const handleUpdateProvider = (id: string, updates: Partial<AiProvider>) => {
    setOptSettings({
      ...optSettings,
      aiProviders: (optSettings.aiProviders || []).map(p => p.id === id ? { ...p, ...updates } : p)
    });
  };
  const [socialMedia, setSocialMedia] = useState<SocialMediaConfig>(settings.socialMedia || {});
  const [communitySocialLinks, setCommunitySocialLinks] = useState<CommunitySocialLinks>(
    settings.communitySocialLinks || {}
  );
  const communityDirtyRef = useRef(false);
  const [expandedSiteSocialId, setExpandedSiteSocialId] = useState<string | null>(null);
  const [backup, setBackup] = useState<BackupSettings>(settings.backup || { autoBackup: false, googleDriveEnabled: false });
  const [brandAssets, setBrandAssets] = useState<BrandAssets>(settings.brandAssets || { primaryColor: "#10b981", fontFamily: "sans-serif", borderStyle: "none" });
  const [competitors, setCompetitors] = useState<Competitor[]>(settings.competitors || []);
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab || "general");
  const [saved, setSaved] = useState(false);
  const [selectedBrandSiteId, setSelectedBrandSiteId] = useState<string>("global");

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  const [categories, setCategories] = useState<string[]>(settings.categories || ['Assessments', 'Notes', 'Schemes of Work', 'Lesson Plans', 'Revision Materials']);
  const [newCategory, setNewCategory] = useState("");
  const [publishers, setPublishers] = useState<PublisherProfile[]>(() => loadPublishers(settings.publishers));
  const [defaultPublisherId, setDefaultPublisherId] = useState<string>(settings.defaultPublisherId || DEFAULT_PUBLISHER_ID);
  const [isPublisherModalOpen, setIsPublisherModalOpen] = useState(false);

  // Sync async Firestore sites when user hasn't modified local sites list
  useEffect(() => {
    if (!sitesDirtyRef.current && Array.isArray(settings.sites)) {
      setSites(settings.sites);
    }
  }, [settings.sites]);

  // Sync async community social links when loaded externally
  useEffect(() => {
    if (!communityDirtyRef.current && settings.communitySocialLinks) {
      setCommunitySocialLinks(settings.communitySocialLinks);
    }
  }, [settings.communitySocialLinks]);

  // Sync publishers if updated externally
  useEffect(() => {
    if (Array.isArray(settings.publishers) && settings.publishers.length > 0) {
      setPublishers(loadPublishers(settings.publishers));
    }
    if (settings.defaultPublisherId) {
      setDefaultPublisherId(settings.defaultPublisherId);
    }
  }, [settings.publishers, settings.defaultPublisherId]);
  const [isExportingDb, setIsExportingDb] = useState(false);
  const [exportDbStatus, setExportDbStatus] = useState("");
  const [statusBanner, setStatusBanner] = useState<{ type: "success" | "error" | "info"; text: string } | null>(null);
  const [pendingRestoreData, setPendingRestoreData] = useState<any | null>(null);
  const [isGeneratingIcon, setIsGeneratingIcon] = useState(false);

  // Security PIN management UI state
  const [pinFormMode, setPinFormMode] = useState<"idle" | "setup" | "change" | "remove" | "policy">("idle");
  const [pinCurrentInput, setPinCurrentInput] = useState("");
  const [pinNewInput, setPinNewInput] = useState("");
  const [pinConfirmInput, setPinConfirmInput] = useState("");
  const [pendingPolicyUpdates, setPendingPolicyUpdates] = useState<{
    enabled?: boolean;
    requireForDelete?: boolean;
    requireForCriticalSettings?: boolean;
    label?: string;
  } | null>(null);
  const [pinSubmitting, setPinSubmitting] = useState(false);
  const [pinFeedback, setPinFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const resetPinForm = () => {
    setPinFormMode("idle");
    setPinCurrentInput("");
    setPinNewInput("");
    setPinConfirmInput("");
    setPendingPolicyUpdates(null);
  };

  const handleSavePinSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    setPinFeedback(null);

    const cleanNew = pinNewInput.trim();
    if (cleanNew.length < 4 || cleanNew.length > 32) {
      setPinFeedback({ type: "error", text: "Security PIN / Password must be 4 to 32 characters." });
      return;
    }
    if (cleanNew !== pinConfirmInput.trim()) {
      setPinFeedback({ type: "error", text: "New PIN / Password and confirmation do not match." });
      return;
    }
    if (pinFormMode === "change" && !pinCurrentInput.trim()) {
      setPinFeedback({ type: "error", text: "Enter your current PIN / Password to change it." });
      return;
    }

    setPinSubmitting(true);
    try {
      const res = await setupOrChangePinApi({
        userId: uid,
        pin: cleanNew,
        currentPin: pinFormMode === "change" ? pinCurrentInput.trim() : undefined,
        requireForDelete: pinStatus.requireForDelete,
        requireForCriticalSettings: pinStatus.requireForCriticalSettings,
      });
      if (!res.ok || !res.status) {
        setPinFeedback({ type: "error", text: res.error || "Failed to save PIN." });
        return;
      }
      setPinStatus(res.status);
      setPinFeedback({
        type: "success",
        text: pinFormMode === "change" ? "Security PIN updated." : "Security PIN configured and active.",
      });
      resetPinForm();
    } finally {
      setPinSubmitting(false);
    }
  };

  const handleApplyPinPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    const uid = auth.currentUser?.uid;
    if (!uid || !pendingPolicyUpdates) return;
    setPinFeedback(null);
    setPinSubmitting(true);
    try {
      const res = await updatePinPolicyApi({
        userId: uid,
        currentPin: pinCurrentInput,
        enabled: pendingPolicyUpdates.enabled,
        requireForDelete: pendingPolicyUpdates.requireForDelete,
        requireForCriticalSettings: pendingPolicyUpdates.requireForCriticalSettings,
      });
      if (!res.ok || !res.status) {
        setPinFeedback({ type: "error", text: res.error || "Incorrect PIN." });
        return;
      }
      setPinStatus(res.status);
      setPinFeedback({ type: "success", text: "Security PIN policy updated." });
      resetPinForm();
    } finally {
      setPinSubmitting(false);
    }
  };

  const handleRemovePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    setPinFeedback(null);
    setPinSubmitting(true);
    try {
      const res = await removePinApi(uid, pinCurrentInput);
      if (!res.ok || !res.status) {
        setPinFeedback({ type: "error", text: res.error || "Incorrect PIN." });
        return;
      }
      setPinStatus(res.status);
      setPinFeedback({ type: "success", text: "Security PIN removed." });
      resetPinForm();
    } finally {
      setPinSubmitting(false);
    }
  };

  const handleAddCategory = () => {
    if (newCategory.trim() && !categories.includes(newCategory.trim())) {
      setCategories([...categories, newCategory.trim()]);
      setNewCategory("");
    }
  };

  const handleRemoveCategory = (cat: string) => {
    setCategories(categories.filter(c => c !== cat));
  };

  const currentBrandAssets = selectedBrandSiteId === "global" 
    ? brandAssets 
    : (sites.find(s => s.id === selectedBrandSiteId)?.brandAssets || { primaryColor: "#10b981", fontFamily: "sans-serif", borderStyle: "none" });

  const handleUpdateBrandAssets = (updates: Partial<BrandAssets>) => {
    if (selectedBrandSiteId === "global") {
      setBrandAssets({ ...brandAssets, ...updates });
    } else {
      sitesDirtyRef.current = true;
      setSites(sites.map(s => s.id === selectedBrandSiteId ? { ...s, brandAssets: { ...(s.brandAssets || { primaryColor: "#10b981", fontFamily: "sans-serif", borderStyle: "none" }), ...updates } } : s));
    }
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 1024 * 1024) { // 1MB limit
      setStatusBanner({ type: "error", text: "Logo file size must be less than 1MB." });
      e.target.value = "";
      return;
    }

    try {
      const base64 = await readFileAsDataURL(file);
      handleUpdateBrandAssets({ logoUrl: base64 });
      setStatusBanner({ type: "success", text: "Logo uploaded. Remember to click Save All Configurations." });
    } catch (err: any) {
      console.warn("Logo read failed:", err);
      setStatusBanner({ type: "error", text: err?.message || "Failed to read logo file." });
    } finally {
      e.target.value = "";
    }
  };

  const [siteTests, setSiteTests] = useState<Record<string, { testing: boolean; ok?: boolean; message?: string }>>({});

  const handleTestSite = async (site: WPSite) => {
    setSiteTests((prev) => ({ ...prev, [site.id]: { testing: true } }));
    try {
      const res = await fetch("/api/wp-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          wpUrl: site.wpUrl,
          username: site.username,
          password: site.appPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setSiteTests((prev) => ({
          ...prev,
          [site.id]: { testing: false, ok: false, message: data.error || "Connection failed" },
        }));
        return;
      }
      const { name, roles, capabilities } = data.user;
      const missing: string[] = [];
      if (!capabilities.editPosts) missing.push("create posts");
      if (!capabilities.publishPosts) missing.push("publish posts");
      if (!capabilities.uploadFiles) missing.push("upload media");
      if (!capabilities.manageCategories) missing.push("create categories");
      const capSummary = missing.length === 0
        ? "All permissions OK (posts, media, categories)."
        : `Missing capabilities: ${missing.join(", ")}.`;
      setSiteTests((prev) => ({
        ...prev,
        [site.id]: {
          testing: false,
          ok: capabilities.editPosts && capabilities.uploadFiles,
          message: `Connected as "${name}" (role: ${roles.join(", ") || "none"}). ${capSummary}`,
        },
      }));
    } catch (err: any) {
      setSiteTests((prev) => ({
        ...prev,
        [site.id]: { testing: false, ok: false, message: err?.message || "Network error testing connection" },
      }));
    }
  };

  const handleAddSite = () => {
    sitesDirtyRef.current = true;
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

  const handleRemoveSite = async (id: string) => {
    const target = sites.find((s) => s.id === id);
    const confirmed = await requirePinConfirmation({
      actionLabel: `Remove WordPress site "${target?.name || target?.wpUrl || id}"`,
      category: "settings",
    });
    if (!confirmed) return;
    sitesDirtyRef.current = true;
    setRemovedSiteIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setSites(sites.filter((s) => s.id !== id));
  };

  const handleUpdateSite = (id: string, updates: Partial<WPSite>) => {
    sitesDirtyRef.current = true;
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

  const [imageOpt, setImageOpt] = useState<ImageOptimizationSettings>(settings.imageOptimization || {
    enabled: false,
    maxWidth: 1200,
    maxSizeKB: 100,
    format: "webp"
  });

  const handleSave = async () => {
    const sitesChanged = JSON.stringify(sites) !== JSON.stringify(settings.sites || []);
    const providersChanged =
      JSON.stringify(optSettings.aiProviders || []) !== JSON.stringify(settings.apiOptimizationSettings?.aiProviders || []) ||
      optSettings.activeProviderId !== settings.apiOptimizationSettings?.activeProviderId;
    const socialChanged = JSON.stringify(socialMedia) !== JSON.stringify(settings.socialMedia || {});
    const publishersChanged =
      JSON.stringify(publishers) !== JSON.stringify(loadPublishers(settings.publishers)) ||
      defaultPublisherId !== (settings.defaultPublisherId || DEFAULT_PUBLISHER_ID);

    if (sitesChanged || providersChanged || socialChanged || publishersChanged) {
      const confirmed = await requirePinConfirmation({
        actionLabel: "Save changes to WordPress sites, AI keys, publishers, or social integrations",
        category: "settings",
      });
      if (!confirmed) {
        setStatusBanner({ type: "error", text: "Security PIN confirmation cancelled. Critical changes were not saved." });
        return;
      }
    }

    try {
      onSave({ 
        sites, 
        brandVoice, 
        apiOptimization, 
        apiOptimizationSettings: optSettings,
        imageOptimization: imageOpt,
        socialMedia, 
        communitySocialLinks,
        backup,
        brandAssets,
        competitors,
        categories,
        publishers,
        defaultPublisherId,
      });
      communityDirtyRef.current = false;

      // Keep server-side quota & credit availability ledger synced with user settings
      fetch("/api/ai/credit-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          creditBalanceUsd: optSettings.creditBalanceUsd ?? 0,
          creditLimitUsd: optSettings.creditLimitUsd ?? optSettings.creditBalanceUsd ?? 0,
          freeDailyTokenLimit: optSettings.freeDailyTokenLimit ?? 250000,
          freeDailyRequestLimit: optSettings.freeDailyRequestLimit ?? 250,
          preferFreeDailyLimit: optSettings.preferFreeDailyLimit ?? true,
        }),
      }).catch(() => {});

      if (isSuperAdmin && (sitesDirtyRef.current || removedSiteIds.length > 0)) {
        const { setDoc, doc, deleteDoc, getDocs, collection } = await import("firebase/firestore");
        let existingSitesSnap;
        try {
          existingSitesSnap = await getDocs(collection(db, "sites"));
        } catch (error) {
          handleFirestoreError(error, OperationType.GET, "sites");
          throw error;
        }
        
        const existingIds = new Set(existingSitesSnap.docs.map(d => d.id));
        const currentIds = new Set(sites.map(s => s.id));
        
        // Only delete sites that were explicitly removed by the user in this session
        for (const id of removedSiteIds) {
          if (existingIds.has(id) && !currentIds.has(id)) {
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
            await setDoc(doc(db, "sites", site.id), sanitizeForFirestore(site));
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, `sites/${site.id}`);
            throw error;
          }
        }
        setRemovedSiteIds([]);
        sitesDirtyRef.current = false;
      }

      setSaved(true);
      setStatusBanner({ type: "success", text: "Settings saved successfully." });
      setTimeout(() => setSaved(false), 3000);
    } catch (error: any) {
      console.error("Failed to save settings", error);
      setStatusBanner({ type: "error", text: error?.message || "Failed to save settings. Please check your permissions." });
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


  const handleExportDatabaseWrapper = async () => {
    await handleExportDatabase(isSuperAdmin, setIsExportingDb, setExportDbStatus);
  };

  const handleConnectDrive = async () => {
    if (isConnectingDrive) return;
    setIsConnectingDrive(true);
    try {
      const provider = new GoogleAuthProvider();
      provider.addScope("https://www.googleapis.com/auth/drive.file");
      const result = await signInWithGooglePopupSafe(provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const accessToken = credential?.accessToken;

      if (accessToken) {
        setBackup({ ...backup, googleDriveEnabled: true });
        setGoogleDriveToken(accessToken);
        setStatusBanner({ type: "success", text: "Google Drive connected successfully!" });
      }
    } catch (err: any) {
      console.warn("Google Drive Auth Error:", err);
      setStatusBanner({ type: "error", text: "Failed to connect Google Drive: " + (err?.message || "Sign-in cancelled") });
    } finally {
      setIsConnectingDrive(false);
    }
  };

  const handleBackupToDrive = async () => {
    const token = getGoogleDriveToken();
    if (!token) {
      setBackup({ ...backup, googleDriveEnabled: false });
      setStatusBanner({ type: "error", text: "Please connect Google Drive first." });
      return;
    }

    try {
      let drafts = [];
      try {
        const storedDrafts = await loadDraftsLocally(auth.currentUser?.uid || "");
        if (storedDrafts) {
          drafts = storedDrafts;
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
        setStatusBanner({ type: "success", text: "Backup uploaded to Google Drive successfully!" });
      } else {
        throw new Error(result.error || "Failed to upload backup");
      }
    } catch (err: any) {
      console.error("Drive Backup Error:", err);
      setStatusBanner({ type: "error", text: "Error backing up to Drive: " + err.message });
    }
  };

  const executeCollectionRestore = async (data: any) => {
    const confirmed = await requirePinConfirmation({
      actionLabel: "Overwrite database collections from backup restore",
      category: "settings",
    });
    if (!confirmed) {
      setStatusBanner({ type: "error", text: "Security PIN confirmation required for full database restore." });
      return;
    }
    setPendingRestoreData(null);
    const isSuper = isSuperAdmin || auth.currentUser?.email === "fredaraptoo@gmail.com";
    try {
      setExportDbStatus("Restoring database collections...");
      const collections = data.collections;

      if (collections.personas && Array.isArray(collections.personas)) {
        setExportDbStatus("Restoring personas...");
        for (const p of collections.personas) {
          if (isSuper && p.id) {
            await setDoc(doc(db, "personas", p.id), sanitizeForFirestore(p));
          }
        }
      }

      if (collections.sites && Array.isArray(collections.sites)) {
        setExportDbStatus("Restoring WordPress sites...");
        for (const s of collections.sites) {
          if (isSuper && s.id) {
            await setDoc(doc(db, "sites", s.id), sanitizeForFirestore(s));
          }
        }
      }

      if (collections.drafts && Array.isArray(collections.drafts)) {
        setExportDbStatus("Restoring article drafts...");
        for (const draft of collections.drafts) {
          if (draft.id && (isSuper || draft.userId === auth.currentUser?.uid)) {
            await setDoc(doc(db, "drafts", draft.id), sanitizeForFirestore(draft));
          }
        }
      }

      if (collections.versions && Array.isArray(collections.versions)) {
        setExportDbStatus("Restoring draft versions...");
        for (const ver of collections.versions) {
          if (ver.id && ver.parentDraftId && (isSuper || ver.userId === auth.currentUser?.uid)) {
            await setDoc(doc(db, "drafts", ver.parentDraftId, "versions", ver.id), sanitizeForFirestore(ver));
          }
        }
      }

      if (collections.settings && Array.isArray(collections.settings)) {
        setExportDbStatus("Restoring user settings...");
        for (const s of collections.settings) {
          if (s.userId && (isSuper || s.userId === auth.currentUser?.uid)) {
            await setDoc(doc(db, "settings", s.userId), sanitizeForFirestore(s));
          }
        }
      }

      const myRestoredSettings = collections.settings?.find((s: any) => s.userId === auth.currentUser?.uid);
      if (myRestoredSettings) {
        setSites(myRestoredSettings.sites || []);
        setBrandVoice(myRestoredSettings.brandVoice || "");
        setApiOptimization(myRestoredSettings.apiOptimization || "balanced");
        setSocialMedia(myRestoredSettings.socialMedia || {});
        setBackup(myRestoredSettings.backup || { autoBackup: false, googleDriveEnabled: false });
        setBrandAssets(myRestoredSettings.brandAssets || { primaryColor: "#10b981", fontFamily: "sans-serif", borderStyle: "none" });
        setCompetitors(myRestoredSettings.competitors || []);
        setCategories(myRestoredSettings.categories || []);
      }

      setExportDbStatus("Full database restore completed successfully!");
      setTimeout(() => setExportDbStatus(""), 4000);
      setStatusBanner({ type: "success", text: "Database export restored successfully!" });
    } catch (err: any) {
      setExportDbStatus("");
      setStatusBanner({ type: "error", text: "Failed to restore database export: " + (err?.message || "Unknown error") });
    }
  };

  const handleRestore = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json";
    input.onchange = async (e: any) => {
      const file = e.target.files?.[0];
      if (!file) return;
      
      const reader = new FileReader();
      reader.onload = async (event: any) => {
        try {
          const data = JSON.parse(event.target.result);
          
          if (data.collections) {
            setPendingRestoreData(data);
            return;
          }

          if (!data.settings) throw new Error("Invalid backup file: settings field not found");
          
          setSites(data.settings.sites || []);
          setBrandVoice(data.settings.brandVoice || "");
          setApiOptimization(data.settings.apiOptimization || "balanced");
          setSocialMedia(data.settings.socialMedia || {});
          setBackup(data.settings.backup || { autoBackup: false, googleDriveEnabled: false });
          setBrandAssets(data.settings.brandAssets || { primaryColor: "#10b981", fontFamily: "sans-serif", borderStyle: "none" });
          
          if (data.drafts && Array.isArray(data.drafts) && auth.currentUser) {
            saveDraftsLocally(auth.currentUser.uid, data.drafts);
            
            for (const draft of data.drafts) {
              const draftRef = doc(db, "drafts", draft.id);
              const activeVersion = draft.versions?.find((v: any) => v.id === draft.activeVersionId) || draft.versions?.[0];
              await setDoc(draftRef, sanitizeForFirestore({
                ...draft,
                userId: auth.currentUser.uid,
                status: draft.status || activeVersion?.status || "draft",
              }));
            }
            setStatusBanner({ type: "success", text: "Settings and drafts restored successfully! Click Save All Configurations to apply." });
          } else {
            setStatusBanner({ type: "success", text: "Settings restored successfully! Click Save All Configurations to apply." });
          }
        } catch (err: any) {
          setStatusBanner({ type: "error", text: "Failed to restore data: " + err.message });
        }
      };
      reader.readAsText(file);
    };
    input.click();
  };

  const handleGenerateIcon = async () => {
    setIsGeneratingIcon(true);
    setStatusBanner({ type: "info", text: "Generating AI app icon... This might take a moment." });
    try {
      const { generateImage } = await import("../lib/gemini");
      const base64 = await generateImage(
        "A modern, professional app icon for an educational content management system called EduAuto. Stylized 'E' with a gear, emerald green and slate blue, minimalist flat design.",
        optSettings
      );
      
      const link = document.createElement("a");
      link.href = base64;
      link.download = "icon-512.png";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
      setStatusBanner({ type: "success", text: "Icon generated and downloaded! Upload it to /public as icon-512.png and icon-192.png." });
    } catch (err: any) {
      console.error("Icon Generation Error:", err);
      setStatusBanner({ type: "error", text: "Failed to generate icon: " + (err?.message || "Unknown error") });
    } finally {
      setIsGeneratingIcon(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto py-8 px-6 pb-32">
      <div className="mb-8">
        <h2 className="text-3xl font-bold text-foreground tracking-tight">
          Settings
        </h2>
        <p className="text-muted-foreground mt-2">
          Configure your sites, social media, and data safety.
        </p>
      </div>

      {statusBanner && (
        <div className={`mb-6 p-4 rounded-2xl border text-xs font-medium flex items-center justify-between gap-3 ${
          statusBanner.type === "error"
            ? "bg-destructive/10 border-destructive/20 text-destructive"
            : statusBanner.type === "info"
              ? "bg-info/10 border-info/20 text-info"
              : "bg-emerald-500/10 border-emerald-500/20 text-emerald-700 dark:text-emerald-300"
        }`}>
          <div className="flex items-center gap-2">
            {statusBanner.type === "error" ? (
              <AlertCircle className="w-4 h-4 shrink-0" />
            ) : statusBanner.type === "info" ? (
              <Loader2 className={`w-4 h-4 shrink-0 ${isGeneratingIcon ? "animate-spin" : ""}`} />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            )}
            <span>{statusBanner.text}</span>
          </div>
          <button type="button" onClick={() => setStatusBanner(null)} className="p-1 rounded hover:bg-black/5">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {pendingRestoreData && (
        <div className="mb-6 p-5 rounded-2xl border border-warning/40 bg-warning/10 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm font-bold text-foreground">Confirm Full Database Restore</p>
            <p className="text-xs text-muted-foreground">
              This backup contains full Firestore collections. Restoring will overwrite or create documents with matching IDs.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => executeCollectionRestore(pendingRestoreData)}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-colors"
            >
              Confirm Restore
            </button>
            <button
              type="button"
              onClick={() => setPendingRestoreData(null)}
              className="px-4 py-2 bg-card border border-border text-muted-foreground hover:text-foreground rounded-xl text-xs font-bold transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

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
          {/* Appearance & Eye Comfort */}
          <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-4">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-indigo-500/15 flex items-center justify-center">
                <SunMoon className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              </div>
              <div>
                <h3 className="font-bold text-foreground">Appearance &amp; Eye Comfort</h3>
                <p className="text-xs text-muted-foreground">
                  Choose Light, Dark, or Automatic theme for comfortable contrast in any lighting.
                </p>
              </div>
            </div>
            <ThemeSelector mode={effectiveThemeMode} onChange={handleThemeSelect} variant="card" />
          </div>

          {/* Installable PWA App */}
          <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-4">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/15 flex items-center justify-center">
                <Smartphone className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div>
                <h3 className="font-bold text-foreground">Download &amp; Install App</h3>
                <p className="text-xs text-muted-foreground">
                  Install EduAuto Post as an app on Android, iPhone, iPad, Windows, or Mac.
                </p>
              </div>
            </div>
            <PWAInstallButton variant="settings" />
          </div>

          <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
            <div className="flex items-center gap-2 mb-6">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/15 flex items-center justify-center">
                <Globe className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              </div>
              <h3 className="font-bold text-foreground">General Configuration</h3>
            </div>

            <div className="space-y-6">
              <div className="space-y-2">
                <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Default Brand Voice</label>
                <textarea
                  className="w-full px-4 py-3 bg-background border border-border rounded-xl focus:bg-card focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all text-sm"
                  rows={4}
                  value={brandVoice}
                  onChange={(e) => setBrandVoice(e.target.value)}
                  placeholder="Describe your brand voice (e.g., professional, witty, educational, authoritative)..."
                />
              </div>

              <div className="space-y-2">
                <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Categories</label>
                <div className="flex gap-2 mb-4">
                  <input
                    type="text"
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleAddCategory()}
                    placeholder="Add a new category..."
                    className="flex-1 px-4 py-2 bg-background border border-border rounded-xl focus:bg-card focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all text-sm"
                  />
                  <button
                    onClick={handleAddCategory}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold transition-colors flex items-center gap-2"
                  >
                    <Plus className="w-4 h-4" /> Add
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {categories.map((cat) => (
                    <div key={cat} className="flex items-center gap-1 bg-muted px-3 py-1.5 rounded-lg border border-border">
                      <span className="text-sm font-medium text-foreground">{cat}</span>
                      <button
                        onClick={() => handleRemoveCategory(cat)}
                        className="p-1 text-muted-foreground hover:text-destructive transition-colors rounded-full hover:bg-destructive/10"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="bg-card p-6 rounded-2xl border border-border shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center">
                  <UserCheck className="w-4 h-4 text-primary" />
                </div>
                <div>
                  <h3 className="font-bold text-foreground">Publishers &amp; WordPress Authors</h3>
                  <p className="text-xs text-muted-foreground">
                    Configure multi-publisher profiles, per-site WordPress Author IDs, and automatic Markdown footers.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsPublisherModalOpen(true)}
                className="flex items-center gap-2 px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-bold transition-all shrink-0"
              >
                <UserCheck className="w-4 h-4" />
                Manage Publishers ({publishers.length})
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
              <div className="space-y-1.5">
                <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">
                  Default Publisher / Author
                </label>
                <select
                  value={defaultPublisherId}
                  onChange={(e) => setDefaultPublisherId(e.target.value)}
                  className="w-full px-4 py-2.5 bg-background border border-border rounded-xl text-sm font-semibold text-foreground outline-none focus:ring-2 focus:ring-emerald-500/20"
                >
                  {publishers.map((pub) => (
                    <option key={pub.id} value={pub.id}>
                      {pub.display_name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="p-3 bg-background rounded-xl border border-border text-xs text-muted-foreground flex items-center">
                Footers are appended deterministically after generation, saving Gemini output tokens and guaranteeing 100% link accuracy.
              </div>
            </div>
          </div>

          <div className="bg-card p-6 rounded-2xl border border-border shadow-sm space-y-4">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-info/20 flex items-center justify-center">
                  <ImageIcon className="w-4 h-4 text-info" />
                </div>
                <h3 className="font-bold text-foreground">Image Optimization</h3>
              </div>
              <button 
                onClick={() => setImageOpt({...imageOpt, enabled: !imageOpt.enabled})}
                className={`w-10 h-5 rounded-full relative transition-all ${imageOpt.enabled ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
              >
                <div className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${imageOpt.enabled ? "right-1" : "left-1"}`} />
              </button>
            </div>
            
            {imageOpt.enabled && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Max Width (px)</label>
                  <input
                    type="number"
                    value={imageOpt.maxWidth}
                    onChange={(e) => setImageOpt({ ...imageOpt, maxWidth: parseInt(e.target.value) || 1200 })}
                    className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Max Size (KB)</label>
                  <input
                    type="number"
                    value={imageOpt.maxSizeKB}
                    onChange={(e) => setImageOpt({ ...imageOpt, maxSizeKB: parseInt(e.target.value) || 100 })}
                    className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Format</label>
                  <select
                    value={imageOpt.format}
                    onChange={(e) => setImageOpt({ ...imageOpt, format: e.target.value as any })}
                    className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  >
                    <option value="webp">WebP</option>
                    <option value="jpeg">JPEG</option>
                    <option value="png">PNG</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          <div className="bg-card p-6 rounded-2xl border border-border shadow-sm space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-info/20 flex items-center justify-center">
                  <Lock className="w-4 h-4 text-info" />
                </div>
                <div>
                  <h3 className="font-bold text-foreground">Security PIN &amp; Action Confirmation</h3>
                  <p className="text-xs text-muted-foreground">
                    Require a numeric Security PIN before deleting posts/reports or changing critical site &amp; API settings.
                  </p>
                </div>
              </div>
              <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-wider shrink-0 ${
                pinStatus.configured && pinStatus.enabled
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  : "bg-muted text-muted-foreground"
              }`}>
                {pinStatus.configured
                  ? pinStatus.enabled ? "PIN Active" : "PIN Paused"
                  : "Not Set"}
              </span>
            </div>

            {pinFeedback && (
              <div className={`p-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
                pinFeedback.type === "error"
                  ? "bg-destructive/10 border-destructive/20 text-destructive"
                  : "bg-emerald-500/10 border-emerald-500/20 text-emerald-700 dark:text-emerald-300"
              }`}>
                <span>{pinFeedback.text}</span>
                <button type="button" onClick={() => setPinFeedback(null)} className="p-0.5 hover:opacity-70">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {!pinStatus.configured ? (
              pinFormMode === "setup" ? (
                <form onSubmit={handleSavePinSetup} className="p-4 rounded-xl bg-background border border-border space-y-3">
                  <p className="text-xs font-bold text-foreground">Create a Security PIN (4–12 digits) or Password (4–32 chars)</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="password"
                      maxLength={32}
                      placeholder="New PIN or Password (4-32 chars)"
                      value={pinNewInput}
                      onChange={(e) => setPinNewInput(e.target.value)}
                      className="px-3 py-2 bg-card border border-border rounded-lg text-sm outline-none focus:ring-2 focus:ring-primary/30"
                      required
                    />
                    <input
                      type="password"
                      maxLength={32}
                      placeholder="Confirm PIN or Password"
                      value={pinConfirmInput}
                      onChange={(e) => setPinConfirmInput(e.target.value)}
                      className="px-3 py-2 bg-card border border-border rounded-lg text-sm outline-none focus:ring-2 focus:ring-primary/30"
                      required
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={pinSubmitting}
                      className="px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-bold transition-colors disabled:opacity-50"
                    >
                      {pinSubmitting ? "Saving..." : "Enable Security PIN"}
                    </button>
                    <button
                      type="button"
                      onClick={resetPinForm}
                      className="px-4 py-2 bg-muted text-muted-foreground hover:text-foreground rounded-xl text-xs font-bold transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => { setPinFeedback(null); setPinFormMode("setup"); }}
                  className="inline-flex items-center gap-2 px-4 py-2.5 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-bold transition-colors shadow-sm"
                >
                  <Lock className="w-4 h-4" />
                  Set Up Security PIN
                </button>
              )
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setPinFeedback(null);
                      setPinCurrentInput("");
                      setPinFormMode("policy");
                      setPendingPolicyUpdates({
                        enabled: !pinStatus.enabled,
                        label: pinStatus.enabled ? "Pause PIN confirmation" : "Activate PIN confirmation",
                      });
                    }}
                    className="p-3 rounded-xl border border-border bg-background flex items-center justify-between text-left hover:border-primary/40 transition-colors"
                  >
                    <div>
                      <p className="text-xs font-bold text-foreground">Protection Status</p>
                      <p className="text-[10px] text-muted-foreground">{pinStatus.enabled ? "Enabled" : "Paused"}</p>
                    </div>
                    <span className={`w-9 h-5 rounded-full relative transition-all ${pinStatus.enabled ? "bg-emerald-500" : "bg-muted-foreground/30"}`}>
                      <span className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${pinStatus.enabled ? "right-1" : "left-1"}`} />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setPinFeedback(null);
                      setPinCurrentInput("");
                      setPinFormMode("policy");
                      setPendingPolicyUpdates({
                        requireForDelete: !pinStatus.requireForDelete,
                        label: pinStatus.requireForDelete ? "Disable PIN on delete" : "Require PIN on delete",
                      });
                    }}
                    className="p-3 rounded-xl border border-border bg-background flex items-center justify-between text-left hover:border-primary/40 transition-colors"
                  >
                    <div>
                      <p className="text-xs font-bold text-foreground">Confirm Deletions</p>
                      <p className="text-[10px] text-muted-foreground">{pinStatus.requireForDelete ? "Required" : "Off"}</p>
                    </div>
                    <span className={`w-9 h-5 rounded-full relative transition-all ${pinStatus.requireForDelete ? "bg-emerald-500" : "bg-muted-foreground/30"}`}>
                      <span className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${pinStatus.requireForDelete ? "right-1" : "left-1"}`} />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setPinFeedback(null);
                      setPinCurrentInput("");
                      setPinFormMode("policy");
                      setPendingPolicyUpdates({
                        requireForCriticalSettings: !pinStatus.requireForCriticalSettings,
                        label: pinStatus.requireForCriticalSettings ? "Disable PIN on critical settings" : "Require PIN on critical settings",
                      });
                    }}
                    className="p-3 rounded-xl border border-border bg-background flex items-center justify-between text-left hover:border-primary/40 transition-colors"
                  >
                    <div>
                      <p className="text-xs font-bold text-foreground">Critical Settings</p>
                      <p className="text-[10px] text-muted-foreground">{pinStatus.requireForCriticalSettings ? "Required" : "Off"}</p>
                    </div>
                    <span className={`w-9 h-5 rounded-full relative transition-all ${pinStatus.requireForCriticalSettings ? "bg-emerald-500" : "bg-muted-foreground/30"}`}>
                      <span className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${pinStatus.requireForCriticalSettings ? "right-1" : "left-1"}`} />
                    </span>
                  </button>
                </div>

                {pinFormMode === "policy" && pendingPolicyUpdates && (
                  <form onSubmit={handleApplyPinPolicy} className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center gap-3">
                    <span className="text-xs font-bold text-foreground flex-1">
                      Enter current PIN to confirm: {pendingPolicyUpdates.label}
                    </span>
                    <div className="flex items-center gap-2">
                      <input
                        type="password"
                        maxLength={32}
                        placeholder="Current PIN / Password"
                        value={pinCurrentInput}
                        onChange={(e) => setPinCurrentInput(e.target.value)}
                        className="w-40 px-3 py-1.5 bg-card border border-border rounded-lg text-xs outline-none"
                        autoFocus
                        required
                      />
                      <button
                        type="submit"
                        disabled={pinSubmitting}
                        className="px-3 py-1.5 bg-primary text-white rounded-lg text-xs font-bold"
                      >
                        {pinSubmitting ? "..." : "Apply"}
                      </button>
                      <button
                        type="button"
                        onClick={resetPinForm}
                        className="px-3 py-1.5 bg-card border border-border text-muted-foreground rounded-lg text-xs font-bold"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {pinFormMode === "change" && (
                  <form onSubmit={handleSavePinSetup} className="p-4 rounded-xl bg-background border border-border space-y-3">
                    <p className="text-xs font-bold text-foreground">Change Security PIN / Password</p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        type="password"
                        maxLength={32}
                        placeholder="Current PIN / Password"
                        value={pinCurrentInput}
                        onChange={(e) => setPinCurrentInput(e.target.value)}
                        className="px-3 py-2 bg-card border border-border rounded-lg text-xs outline-none"
                        required
                      />
                      <input
                        type="password"
                        maxLength={32}
                        placeholder="New PIN / Password (4-32)"
                        value={pinNewInput}
                        onChange={(e) => setPinNewInput(e.target.value)}
                        className="px-3 py-2 bg-card border border-border rounded-lg text-xs outline-none"
                        required
                      />
                      <input
                        type="password"
                        maxLength={32}
                        placeholder="Confirm New PIN / Password"
                        value={pinConfirmInput}
                        onChange={(e) => setPinConfirmInput(e.target.value)}
                        className="px-3 py-2 bg-card border border-border rounded-lg text-xs outline-none"
                        required
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button type="submit" disabled={pinSubmitting} className="px-4 py-2 bg-primary text-white rounded-xl text-xs font-bold">
                        {pinSubmitting ? "Updating..." : "Update PIN"}
                      </button>
                      <button type="button" onClick={resetPinForm} className="px-4 py-2 bg-muted text-muted-foreground rounded-xl text-xs font-bold">
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {pinFormMode === "remove" && (
                  <form onSubmit={handleRemovePinSubmit} className="p-4 rounded-xl bg-destructive/10 border border-destructive/20 flex flex-col sm:flex-row sm:items-center gap-3">
                    <span className="text-xs font-bold text-destructive flex items-center gap-1.5 flex-1">
                      <ShieldAlert className="w-4 h-4 shrink-0" />
                      Enter current PIN / Password to permanently remove protection:
                    </span>
                    <div className="flex items-center gap-2">
                      <input
                        type="password"
                        maxLength={32}
                        placeholder="Current PIN / Password"
                        value={pinCurrentInput}
                        onChange={(e) => setPinCurrentInput(e.target.value)}
                        className="w-40 px-3 py-1.5 bg-card border border-border rounded-lg text-xs outline-none"
                        autoFocus
                        required
                      />
                      <button type="submit" disabled={pinSubmitting} className="px-3 py-1.5 bg-destructive text-white rounded-lg text-xs font-bold">
                        {pinSubmitting ? "..." : "Remove PIN"}
                      </button>
                      <button type="button" onClick={resetPinForm} className="px-3 py-1.5 bg-card border border-border text-muted-foreground rounded-lg text-xs font-bold">
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {pinFormMode === "idle" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => { setPinFeedback(null); setPinFormMode("change"); }}
                      className="px-3.5 py-2 bg-muted hover:bg-muted/80 text-foreground border border-border rounded-xl text-xs font-bold transition-colors"
                    >
                      Change PIN
                    </button>
                    <button
                      type="button"
                      onClick={() => { setPinFeedback(null); setPinFormMode("remove"); }}
                      className="px-3.5 py-2 bg-destructive/10 hover:bg-destructive/20 text-destructive border border-destructive/20 rounded-xl text-xs font-bold transition-colors"
                    >
                      Remove PIN
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="p-4 bg-info/10 rounded-xl border border-info/20 flex items-center justify-between gap-3">
              <p className="text-[11px] text-info font-medium">
                Your current role: <span className="font-bold uppercase">{isSuperAdmin ? "Super Admin" : "Editor"}</span>
              </p>
              <span className="text-[10px] text-muted-foreground">Only Super Admins can add/remove shared WordPress sites</span>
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
                <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Optimization Strategy</label>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <button
                    onClick={() => setOptSettings({ ...optSettings, level: "quality" })}
                    className={`p-4 rounded-2xl border-2 transition-all text-left ${optSettings.level === "quality" ? "border-emerald-500 bg-emerald-500/10" : "border-border hover:border-border"}`}
                  >
                    <div className="flex items-center gap-2 mb-2">
                      <ShieldCheck className={`w-5 h-5 ${optSettings.level === "quality" ? "text-emerald-500" : "text-muted-foreground"}`} />
                      <span className="font-bold text-sm">Quality First</span>
                    </div>
                    <p className="text-[10px] text-muted-foreground leading-relaxed">
                      Uses Gemini 4 Pro / Hydrogen for maximum accuracy.
                    </p>
                  </button>
                  
                  <button
                    onClick={() => setOptSettings({ ...optSettings, level: "balanced" })}
                    className={`p-4 rounded-2xl border-2 transition-all text-left ${optSettings.level === "balanced" ? "border-info bg-info/10" : "border-border hover:border-border"}`}
                  >
                    <div className="flex items-center gap-2 mb-2">
                      <Zap className={`w-5 h-5 ${optSettings.level === "balanced" ? "text-info" : "text-muted-foreground"}`} />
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
                      <Coins className={`w-5 h-5 ${optSettings.level === "cost" ? "text-warning" : "text-muted-foreground"}`} />
                      <span className="font-bold text-sm">Cost Saver</span>
                    </div>
                    <p className="text-[10px] text-muted-foreground leading-relaxed">
                      Uses Gemini 3.1 Flash Lite for everything.
                    </p>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-4">
                  <div className="flex items-center justify-between p-4 bg-emerald-500/5 rounded-xl border border-emerald-500/20">
                    <div>
                      <p className="font-bold text-foreground text-sm">Use Free Daily Limits First</p>
                      <p className="text-[10px] text-muted-foreground">Exhaust daily free allowance (Flash Lite &amp; free providers) before spending credit</p>
                    </div>
                    <button 
                      type="button"
                      onClick={() => setOptSettings({...optSettings, preferFreeDailyLimit: !(optSettings.preferFreeDailyLimit ?? true)})}
                      className={`w-10 h-5 rounded-full relative transition-all ${(optSettings.preferFreeDailyLimit ?? true) ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
                    >
                      <div className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${(optSettings.preferFreeDailyLimit ?? true) ? "right-1" : "left-1"}`} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between p-4 bg-background rounded-xl border border-border">
                    <div>
                      <p className="font-bold text-foreground text-sm">Conserve Credits &amp; Thinking Tokens</p>
                      <p className="text-[10px] text-muted-foreground">Strip HTML bloat, use ThinkingLevel.LOW, and use 0-token fallbacks where safe</p>
                    </div>
                    <button 
                      type="button"
                      onClick={() => setOptSettings({...optSettings, conserveCredits: !(optSettings.conserveCredits ?? true)})}
                      className={`w-10 h-5 rounded-full relative transition-all ${(optSettings.conserveCredits ?? true) ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
                    >
                      <div className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${(optSettings.conserveCredits ?? true) ? "right-1" : "left-1"}`} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between p-4 bg-background rounded-xl border border-border">
                    <div>
                      <p className="font-bold text-foreground text-sm">Auto-Flash for Utilities</p>
                      <p className="text-[10px] text-muted-foreground">Force Flash Lite for SEO, audits, tags, and research</p>
                    </div>
                    <button 
                      type="button"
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
                      type="button"
                      onClick={() => setOptSettings({...optSettings, enableSearchGrounding: !optSettings.enableSearchGrounding})}
                      className={`w-10 h-5 rounded-full relative transition-all ${optSettings.enableSearchGrounding ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
                    >
                      <div className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${optSettings.enableSearchGrounding ? "right-1" : "left-1"}`} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between p-4 bg-background rounded-xl border border-border">
                    <div>
                      <p className="font-bold text-foreground text-sm">Response Caching</p>
                      <p className="text-[10px] text-muted-foreground">Cache results for 24h to avoid duplicate calls</p>
                    </div>
                    <button 
                      type="button"
                      onClick={() => setOptSettings({...optSettings, enableCaching: !optSettings.enableCaching})}
                      className={`w-10 h-5 rounded-full relative transition-all ${optSettings.enableCaching ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
                    >
                      <div className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${optSettings.enableCaching ? "right-1" : "left-1"}`} />
                    </button>
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="space-y-2">
                    <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Free Daily Token Allowance</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={optSettings.freeDailyTokenLimit ?? 250000}
                        onChange={(e) => setOptSettings({ ...optSettings, freeDailyTokenLimit: Math.max(0, parseInt(e.target.value) || 0) })}
                        className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                      />
                      <span className="text-[10px] text-muted-foreground font-bold">FREE/DAY</span>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Available AI Credit Balance ($ USD)</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        value={optSettings.creditBalanceUsd ?? 0}
                        onChange={(e) => {
                          const val = Math.max(0, parseFloat(e.target.value) || 0);
                          setOptSettings({ ...optSettings, creditBalanceUsd: val, creditLimitUsd: Math.max(optSettings.creditLimitUsd || 0, val) });
                        }}
                        className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                        placeholder="0.00"
                      />
                      <span className="text-[10px] text-muted-foreground font-bold">USD</span>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Hard Daily Token Cap</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={optSettings.dailyTokenBudget}
                        onChange={(e) => setOptSettings({ ...optSettings, dailyTokenBudget: parseInt(e.target.value) || 0 })}
                        className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                        placeholder="0 for unlimited"
                      />
                      <span className="text-[10px] text-muted-foreground font-bold">TOKENS</span>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Utility Context Window Limit</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={optSettings.contextLimit}
                        onChange={(e) => setOptSettings({ ...optSettings, contextLimit: parseInt(e.target.value) || 2200 })}
                        className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                      />
                      <span className="text-[10px] text-muted-foreground font-bold">CHARS</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-border">
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Max Article Tokens</label>
                  <input
                    type="number"
                    value={optSettings.maxArticleTokens}
                    onChange={(e) => setOptSettings({ ...optSettings, maxArticleTokens: parseInt(e.target.value) || 4000 })}
                    className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                  />
                </div>
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Max Utility Tokens</label>
                  <input
                    type="number"
                    value={optSettings.maxUtilityTokens}
                    onChange={(e) => setOptSettings({ ...optSettings, maxUtilityTokens: parseInt(e.target.value) || 600 })}
                    className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
            <div className="flex items-center justify-between mb-6">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-indigo-500/15 flex items-center justify-center">
                  <KeyRound className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                </div>
                <h3 className="font-bold text-foreground">AI Providers & API Keys</h3>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground mr-2">Auto-fallback:</span>
                <button 
                  onClick={() => setOptSettings({...optSettings, fallbackToNextProvider: !optSettings.fallbackToNextProvider})}
                  className={`w-10 h-5 rounded-full relative transition-all ${optSettings.fallbackToNextProvider ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
                >
                  <div className={`absolute top-1 w-3 h-3 bg-card rounded-full transition-all ${optSettings.fallbackToNextProvider ? "right-1" : "left-1"}`} />
                </button>
              </div>
            </div>

            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
                {(optSettings.aiProviders || []).sort((a, b) => b.priority - a.priority).map((provider) => (
                  <div key={provider.id} className={`p-4 rounded-xl border ${optSettings.activeProviderId === provider.id ? 'border-indigo-500 bg-indigo-500/10' : 'border-border bg-background'}`}>
                    <div className="flex items-start justify-between mb-3">
                      <div className="flex items-center gap-2" onClick={() => setOptSettings({...optSettings, activeProviderId: provider.id})}>
                        <div className={`w-3 h-3 rounded-full ${provider.isEnabled ? 'bg-emerald-500' : 'bg-muted-foreground'}`} />
                        <span className="font-bold text-sm cursor-pointer hover:text-indigo-600 dark:hover:text-indigo-400">{provider.name}</span>
                        {provider.isFree && <span className="text-[10px] bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.5 rounded font-bold">FREE</span>}
                      </div>
                      <div className="flex items-center gap-2">
                        <button 
                          onClick={() => handleUpdateProvider(provider.id, { isEnabled: !provider.isEnabled })}
                          className={`text-xs font-bold ${provider.isEnabled ? 'text-emerald-600' : 'text-muted-foreground'}`}
                        >
                          {provider.isEnabled ? 'Enabled' : 'Disabled'}
                        </button>
                        {provider.id !== 'gemini-default' && (
                          <button onClick={() => handleRemoveProvider(provider.id)} className="text-destructive hover:bg-destructive/10 p-1 rounded transition-colors">
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                    
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold text-muted-foreground uppercase">Priority</span>
                        <input 
                          type="number" 
                          value={provider.priority} 
                          onChange={(e) => handleUpdateProvider(provider.id, { priority: parseInt(e.target.value) || 0 })}
                          className="w-16 bg-card border border-border rounded px-2 py-0.5 text-xs text-center"
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold text-muted-foreground uppercase">Models (Comma separated)</span>
                        <input 
                          type="text" 
                          value={provider.models.join(", ")} 
                          onChange={(e) => handleUpdateProvider(provider.id, { models: e.target.value.split(",").map(m => m.trim()).filter(Boolean) })}
                          className="w-32 bg-card border border-border rounded px-2 py-0.5 text-[10px]"
                        />
                      </div>
                      <div className="mt-2">
                        <label className="text-[10px] font-bold text-muted-foreground uppercase block mb-1">API Key</label>
                        <input 
                          type="password"
                          placeholder={provider.id === 'gemini-default' ? "Using environment key (optional override)..." : "Store API Key..."}
                          value={provider.apiKey || ""}
                          onChange={(e) => handleUpdateProvider(provider.id, { apiKey: e.target.value })}
                          className="w-full bg-card border border-border rounded px-3 py-1.5 text-xs focus:ring-1 focus:ring-indigo-500 outline-none"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="p-4 bg-muted/50 rounded-xl border border-dashed border-border">
                <h4 className="text-xs font-bold text-foreground mb-3 flex items-center gap-2">
                  <Plus className="w-3 h-3" /> Add Custom AI Provider
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-muted-foreground">Provider Name</label>
                    <input 
                      type="text" 
                      placeholder="e.g. My Anthropic"
                      value={newProvider.name}
                      onChange={(e) => setNewProvider({...newProvider, name: e.target.value})}
                      className="w-full bg-background border border-border rounded px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-indigo-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-muted-foreground">Type</label>
                    <select 
                      value={newProvider.type}
                      onChange={(e) => {
                        const type = e.target.value as any;
                        let models = ["gpt-4o", "gpt-4o-mini"];
                        if (type === 'gemini') models = ["gemini-4-hydrogen", "gemini-3.1-flash-lite"];
                        if (type === 'anthropic') models = ["claude-3-5-sonnet-latest", "claude-3-haiku-20240307"];
                        if (type === 'groq') models = ["llama-3.1-70b-versatile", "mixtral-8x7b-32768"];
                        setNewProvider({...newProvider, type, models});
                      }}
                      className="w-full bg-background border border-border rounded px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-indigo-500"
                    >
                      <option value="openai">OpenAI</option>
                      <option value="gemini">Google Gemini</option>
                      <option value="anthropic">Anthropic</option>
                      <option value="groq">Groq</option>
                      <option value="openrouter">OpenRouter</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-muted-foreground">API Key</label>
                    <input 
                      type="password" 
                      placeholder="API Key"
                      value={newProvider.apiKey}
                      onChange={(e) => setNewProvider({...newProvider, apiKey: e.target.value})}
                      className="w-full bg-background border border-border rounded px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-indigo-500"
                    />
                  </div>
                  <div className="flex items-end">
                    <button 
                      onClick={handleAddProvider}
                      className="w-full bg-indigo-600 hover:bg-indigo-700 text-white rounded py-2 text-xs font-bold transition-all flex items-center justify-center gap-2 shadow-sm"
                    >
                      <Plus className="w-3 h-3" /> Add Provider
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <p className="text-[10px] text-muted-foreground mt-4 leading-relaxed">
              <Sparkles className="w-3 h-3 inline mr-1 text-indigo-500" />
              <b>Free Limits Priority:</b> Education Hub will automatically try to use providers marked with higher priority first. If you reach a quota limit (429) or forbidden error (403), it will seamlessly fallback to the next enabled provider in the list if "Auto-fallback" is enabled.
            </p>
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
              <div className="w-8 h-8 rounded-lg bg-emerald-500/15 flex items-center justify-center">
                <ImageIcon className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              </div>
              <h3 className="font-bold text-foreground">Brand Assets</h3>
            </div>
            
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Select Brand Configuration</label>
                <select
                  value={selectedBrandSiteId}
                  onChange={(e) => setSelectedBrandSiteId(e.target.value)}
                  className="w-full bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                >
                  <option value="global">Global Default Brand</option>
                  {sites.map(site => (
                    <option key={site.id} value={site.id}>{formatWpSiteOptionLabel(site, sites)} Brand</option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Logo Upload</label>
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
                    <div className="w-16 h-16 rounded-xl border-2 border-dashed border-border bg-background flex items-center justify-center text-muted-foreground">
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
                    <p className="text-[10px] text-muted-foreground mt-2">Max 1MB. PNG, JPG, or SVG.</p>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Logo URL (Fallback)</label>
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
                  <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Primary Color</label>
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
                  <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Font Family</label>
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
                <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Border Style</label>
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

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Text Color</label>
                  <div className="flex gap-2">
                    <input
                      type="color"
                      value={currentBrandAssets.textColor || "#ffffff"}
                      onChange={(e) => handleUpdateBrandAssets({ textColor: e.target.value })}
                      className="w-10 h-10 rounded-lg border-none outline-none cursor-pointer"
                    />
                    <input
                      type="text"
                      value={currentBrandAssets.textColor || "#ffffff"}
                      onChange={(e) => handleUpdateBrandAssets({ textColor: e.target.value })}
                      className="flex-1 bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Textbox Color</label>
                  <div className="flex gap-2">
                    <input
                      type="color"
                      value={currentBrandAssets.boxColor || "#000000"}
                      onChange={(e) => handleUpdateBrandAssets({ boxColor: e.target.value })}
                      className="w-10 h-10 rounded-lg border-none outline-none cursor-pointer"
                    />
                    <input
                      type="text"
                      value={currentBrandAssets.boxColor || "#000000"}
                      onChange={(e) => handleUpdateBrandAssets({ boxColor: e.target.value })}
                      className="flex-1 bg-background border border-border rounded-xl px-4 py-2 text-sm outline-none"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Logo Size ({currentBrandAssets.logoSize || 15}%)</label>
                <input
                  type="range"
                  min="5"
                  max="50"
                  value={currentBrandAssets.logoSize || 15}
                  onChange={(e) => handleUpdateBrandAssets({ logoSize: parseInt(e.target.value) })}
                  className="w-full h-1.5 bg-muted rounded-lg appearance-none cursor-pointer accent-emerald-500"
                />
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
                <Globe className="w-12 h-12 text-muted-foreground mx-auto mb-3" />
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
                      <button onClick={() => handleRemoveSite(site.id)} className="p-2 text-muted-foreground hover:text-destructive transition-colors">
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
                    <div className="p-3.5 bg-background rounded-xl border border-border space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                          <Zap className="w-3.5 h-3.5 text-emerald-500" /> IndexNow, Sitemap &amp; Quality Gate
                        </span>
                        <label className="inline-flex items-center gap-2 text-xs font-semibold text-foreground cursor-pointer">
                          <input
                            type="checkbox"
                            checked={site.defaultQualityGate ?? false}
                            onChange={(e) => handleUpdateSite(site.id, { defaultQualityGate: e.target.checked })}
                            className="rounded border-border text-primary focus:ring-primary"
                          />
                          Enforce Quality Gate on Publish
                        </label>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-muted-foreground">IndexNow Key (32-char hex)</label>
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              placeholder="e.g. a1b2c3d4..."
                              className="flex-1 px-3 py-1.5 bg-card border border-border rounded-lg text-xs font-mono outline-none"
                              value={site.indexNowKey || ""}
                              onChange={(e) => handleUpdateSite(site.id, { indexNowKey: e.target.value.trim() })}
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const bytes = new Uint8Array(16);
                                crypto.getRandomValues(bytes);
                                const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
                                handleUpdateSite(site.id, { indexNowKey: hex, autoIndexNow: true });
                              }}
                              className="px-2.5 py-1.5 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 rounded-lg text-[11px] font-bold shrink-0"
                            >
                              Generate
                            </button>
                          </div>
                          {site.indexNowKey && (
                            <p className="text-[10px] text-muted-foreground">
                              Host <code className="px-1 bg-muted rounded">{site.indexNowKey}.txt</code> containing only this key at your site root.
                            </p>
                          )}
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-muted-foreground">XML Sitemap URL (optional)</label>
                          <input
                            type="url"
                            placeholder={`${(site.wpUrl || "https://example.com").replace(/\/+$/, "")}/wp-sitemap.xml`}
                            className="w-full px-3 py-1.5 bg-card border border-border rounded-lg text-xs outline-none"
                            value={site.sitemapUrl || ""}
                            onChange={(e) => handleUpdateSite(site.id, { sitemapUrl: e.target.value.trim() })}
                          />
                          <label className="inline-flex items-center gap-2 text-[11px] font-semibold text-foreground cursor-pointer pt-1">
                            <input
                              type="checkbox"
                              checked={site.autoIndexNow ?? Boolean(site.indexNowKey)}
                              onChange={(e) => handleUpdateSite(site.id, { autoIndexNow: e.target.checked })}
                              className="rounded border-border text-emerald-600 focus:ring-emerald-500"
                            />
                            Auto-ping IndexNow immediately on live WordPress publish
                          </label>
                        </div>
                      </div>
                    </div>

                    <div className="p-3.5 bg-background rounded-xl border border-border space-y-3">
                      <button
                        type="button"
                        onClick={() => setExpandedSiteSocialId(expandedSiteSocialId === site.id ? null : site.id)}
                        className="w-full flex items-center justify-between text-left"
                      >
                        <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                          <Share2 className="w-3.5 h-3.5 text-info" />
                          Optional Per-Site Social Link Overrides
                          {getFilledSocialLinkItems(site.communitySocialLinks).length > 0 && (
                            <span className="px-2 py-0.5 rounded bg-info/15 text-info text-[10px] font-bold">
                              {getFilledSocialLinkItems(site.communitySocialLinks).length} active override
                              {getFilledSocialLinkItems(site.communitySocialLinks).length === 1 ? "" : "s"}
                            </span>
                          )}
                        </span>
                        <span className="text-[11px] font-semibold text-primary">
                          {expandedSiteSocialId === site.id ? "Hide" : "Configure"}
                        </span>
                      </button>

                      {expandedSiteSocialId === site.id && (
                        <div className="pt-2 border-t border-border space-y-3">
                          <p className="text-[11px] text-muted-foreground">
                            Leave any field blank to inherit your Global Community Links (configured under Settings &rarr; Social). Fill a field only to override it for <strong>{site.name || "this site"}</strong>.
                          </p>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-muted-foreground">Facebook Group URL</label>
                              <input
                                type="url"
                                placeholder={communitySocialLinks.facebookGroupUrl || "https://www.facebook.com/groups/..."}
                                className="w-full px-3 py-1.5 bg-card border border-border rounded-lg text-xs outline-none"
                                value={site.communitySocialLinks?.facebookGroupUrl || ""}
                                onChange={(e) =>
                                  handleUpdateSite(site.id, {
                                    communitySocialLinks: {
                                      ...(site.communitySocialLinks || {}),
                                      facebookGroupUrl: e.target.value,
                                    },
                                  })
                                }
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-muted-foreground">Facebook Page URL</label>
                              <input
                                type="url"
                                placeholder={communitySocialLinks.facebookPageUrl || "https://www.facebook.com/..."}
                                className="w-full px-3 py-1.5 bg-card border border-border rounded-lg text-xs outline-none"
                                value={site.communitySocialLinks?.facebookPageUrl || ""}
                                onChange={(e) =>
                                  handleUpdateSite(site.id, {
                                    communitySocialLinks: {
                                      ...(site.communitySocialLinks || {}),
                                      facebookPageUrl: e.target.value,
                                    },
                                  })
                                }
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-muted-foreground">WhatsApp Channel URL</label>
                              <input
                                type="url"
                                placeholder={communitySocialLinks.whatsappUrl || "https://whatsapp.com/channel/..."}
                                className="w-full px-3 py-1.5 bg-card border border-border rounded-lg text-xs outline-none"
                                value={site.communitySocialLinks?.whatsappUrl || ""}
                                onChange={(e) =>
                                  handleUpdateSite(site.id, {
                                    communitySocialLinks: {
                                      ...(site.communitySocialLinks || {}),
                                      whatsappUrl: e.target.value,
                                    },
                                  })
                                }
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-muted-foreground">Telegram Channel/Group URL</label>
                              <input
                                type="url"
                                placeholder={communitySocialLinks.telegramUrl || "https://t.me/..."}
                                className="w-full px-3 py-1.5 bg-card border border-border rounded-lg text-xs outline-none"
                                value={site.communitySocialLinks?.telegramUrl || ""}
                                onChange={(e) =>
                                  handleUpdateSite(site.id, {
                                    communitySocialLinks: {
                                      ...(site.communitySocialLinks || {}),
                                      telegramUrl: e.target.value,
                                    },
                                  })
                                }
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-muted-foreground">YouTube Channel URL</label>
                              <input
                                type="url"
                                placeholder={communitySocialLinks.youtubeUrl || "https://www.youtube.com/@..."}
                                className="w-full px-3 py-1.5 bg-card border border-border rounded-lg text-xs outline-none"
                                value={site.communitySocialLinks?.youtubeUrl || ""}
                                onChange={(e) =>
                                  handleUpdateSite(site.id, {
                                    communitySocialLinks: {
                                      ...(site.communitySocialLinks || {}),
                                      youtubeUrl: e.target.value,
                                    },
                                  })
                                }
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-muted-foreground">X (Twitter) URL</label>
                              <input
                                type="url"
                                placeholder={communitySocialLinks.twitterUrl || "https://x.com/..."}
                                className="w-full px-3 py-1.5 bg-card border border-border rounded-lg text-xs outline-none"
                                value={site.communitySocialLinks?.twitterUrl || ""}
                                onChange={(e) =>
                                  handleUpdateSite(site.id, {
                                    communitySocialLinks: {
                                      ...(site.communitySocialLinks || {}),
                                      twitterUrl: e.target.value,
                                    },
                                  })
                                }
                              />
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                      <button
                        type="button"
                        onClick={() => handleTestSite(site)}
                        disabled={siteTests[site.id]?.testing || !site.wpUrl || !site.username || !site.appPassword}
                        className="inline-flex items-center gap-2 px-3 py-1.5 bg-muted hover:bg-muted/80 text-foreground border border-border rounded-lg text-xs font-bold transition-all disabled:opacity-50"
                      >
                        {siteTests[site.id]?.testing ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                        )}
                        Test Connection &amp; Role
                      </button>
                      {siteTests[site.id]?.message && (
                        <p className={`text-xs font-medium ${siteTests[site.id]?.ok ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}`}>
                          {siteTests[site.id]?.message}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {activeTab === "social" && (
        <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
          {/* Public Community & Social Links for Resource Hub & Compiled Pages */}
          <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-xl font-bold text-foreground flex items-center gap-2">
                  <Share2 className="w-5 h-5 text-emerald-500" /> Community &amp; Social Page Links
                </h3>
                <p className="text-xs text-muted-foreground mt-1 max-w-2xl">
                  Configure your live social groups and channels for Resource Hub pages and All-Subjects Master Hubs. Only filled links appear inside the styled Community CTA box—leaving a field empty hides it cleanly. Need site-specific links? Set per-site overrides inside <strong>Settings &rarr; Sites</strong>.
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-bold">
                {getFilledSocialLinkItems(communitySocialLinks).length} Active Link{getFilledSocialLinkItems(communitySocialLinks).length === 1 ? "" : "s"}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <Facebook className="w-3.5 h-3.5 text-blue-600" /> Facebook Group URL
                </label>
                <input
                  type="url"
                  placeholder="https://www.facebook.com/groups/yourgroup"
                  className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  value={communitySocialLinks.facebookGroupUrl || ""}
                  onChange={(e) => {
                    communityDirtyRef.current = true;
                    setCommunitySocialLinks({ ...communitySocialLinks, facebookGroupUrl: e.target.value });
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground">Facebook Group Button Label (optional)</label>
                <input
                  type="text"
                  placeholder="Join Our Facebook Group"
                  className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  value={communitySocialLinks.facebookGroupLabel || ""}
                  onChange={(e) => {
                    communityDirtyRef.current = true;
                    setCommunitySocialLinks({ ...communitySocialLinks, facebookGroupLabel: e.target.value });
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <Facebook className="w-3.5 h-3.5 text-blue-500" /> Facebook Page URL
                </label>
                <input
                  type="url"
                  placeholder="https://www.facebook.com/yourpage"
                  className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  value={communitySocialLinks.facebookPageUrl || ""}
                  onChange={(e) => {
                    communityDirtyRef.current = true;
                    setCommunitySocialLinks({ ...communitySocialLinks, facebookPageUrl: e.target.value });
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground">WhatsApp Channel / Group URL</label>
                <input
                  type="url"
                  placeholder="https://whatsapp.com/channel/..."
                  className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  value={communitySocialLinks.whatsappUrl || ""}
                  onChange={(e) => {
                    communityDirtyRef.current = true;
                    setCommunitySocialLinks({ ...communitySocialLinks, whatsappUrl: e.target.value });
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <Twitter className="w-3.5 h-3.5" /> X (Twitter) Profile URL
                </label>
                <input
                  type="url"
                  placeholder="https://x.com/yourhandle"
                  className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  value={communitySocialLinks.twitterUrl || ""}
                  onChange={(e) => {
                    communityDirtyRef.current = true;
                    setCommunitySocialLinks({ ...communitySocialLinks, twitterUrl: e.target.value });
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground">YouTube Channel URL</label>
                <input
                  type="url"
                  placeholder="https://www.youtube.com/@yourchannel"
                  className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  value={communitySocialLinks.youtubeUrl || ""}
                  onChange={(e) => {
                    communityDirtyRef.current = true;
                    setCommunitySocialLinks({ ...communitySocialLinks, youtubeUrl: e.target.value });
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <Send className="w-3.5 h-3.5 text-sky-500" /> Telegram Channel / Group URL
                </label>
                <input
                  type="url"
                  placeholder="https://t.me/yourchannel"
                  className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  value={communitySocialLinks.telegramUrl || ""}
                  onChange={(e) => {
                    communityDirtyRef.current = true;
                    setCommunitySocialLinks({ ...communitySocialLinks, telegramUrl: e.target.value });
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground">Instagram URL</label>
                <input
                  type="url"
                  placeholder="https://www.instagram.com/yourprofile"
                  className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  value={communitySocialLinks.instagramUrl || ""}
                  onChange={(e) => {
                    communityDirtyRef.current = true;
                    setCommunitySocialLinks({ ...communitySocialLinks, instagramUrl: e.target.value });
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground">TikTok URL</label>
                <input
                  type="url"
                  placeholder="https://www.tiktok.com/@yourhandle"
                  className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  value={communitySocialLinks.tiktokUrl || ""}
                  onChange={(e) => {
                    communityDirtyRef.current = true;
                    setCommunitySocialLinks({ ...communitySocialLinks, tiktokUrl: e.target.value });
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground">LinkedIn URL</label>
                <input
                  type="url"
                  placeholder="https://www.linkedin.com/company/yourpage"
                  className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-sm outline-none focus:ring-2 focus:ring-emerald-500/20"
                  value={communitySocialLinks.linkedinUrl || ""}
                  onChange={(e) => {
                    communityDirtyRef.current = true;
                    setCommunitySocialLinks({ ...communitySocialLinks, linkedinUrl: e.target.value });
                  }}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-border">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground">CTA Box Heading (optional)</label>
                <input
                  type="text"
                  placeholder="Join Our Learning Community"
                  className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-sm outline-none"
                  value={communitySocialLinks.ctaHeading || ""}
                  onChange={(e) => {
                    communityDirtyRef.current = true;
                    setCommunitySocialLinks({ ...communitySocialLinks, ctaHeading: e.target.value });
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground">CTA Intro Text (optional)</label>
                <input
                  type="text"
                  placeholder="Get instant updates on new CBC revision notes and guides..."
                  className="w-full px-3.5 py-2 bg-background border border-border rounded-xl text-sm outline-none"
                  value={communitySocialLinks.ctaDescription || ""}
                  onChange={(e) => {
                    communityDirtyRef.current = true;
                    setCommunitySocialLinks({ ...communitySocialLinks, ctaDescription: e.target.value });
                  }}
                />
              </div>
            </div>

            {/* Custom Additional Links */}
            <div className="space-y-3 pt-2 border-t border-border">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-foreground uppercase tracking-wider">Custom Community Links</span>
                <button
                  type="button"
                  onClick={() => {
                    communityDirtyRef.current = true;
                    const nextCustom: CustomSocialLink[] = [
                      ...(communitySocialLinks.customLinks || []),
                      { id: crypto.randomUUID(), label: "", url: "" },
                    ];
                    setCommunitySocialLinks({ ...communitySocialLinks, customLinks: nextCustom });
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-muted hover:bg-muted/80 text-foreground rounded-lg text-xs font-bold"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Custom Link
                </button>
              </div>
              {(communitySocialLinks.customLinks || []).map((item, idx) => (
                <div key={item.id || idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <input
                    type="text"
                    placeholder="Button Label (e.g. Join Teachers Forum)"
                    className="sm:col-span-4 px-3 py-2 bg-background border border-border rounded-xl text-xs outline-none"
                    value={item.label}
                    onChange={(e) => {
                      communityDirtyRef.current = true;
                      const next = [...(communitySocialLinks.customLinks || [])];
                      next[idx] = { ...item, label: e.target.value };
                      setCommunitySocialLinks({ ...communitySocialLinks, customLinks: next });
                    }}
                  />
                  <input
                    type="url"
                    placeholder="https://..."
                    className="sm:col-span-7 px-3 py-2 bg-background border border-border rounded-xl text-xs outline-none"
                    value={item.url}
                    onChange={(e) => {
                      communityDirtyRef.current = true;
                      const next = [...(communitySocialLinks.customLinks || [])];
                      next[idx] = { ...item, url: e.target.value };
                      setCommunitySocialLinks({ ...communitySocialLinks, customLinks: next });
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      communityDirtyRef.current = true;
                      const next = (communitySocialLinks.customLinks || []).filter((_, i) => i !== idx);
                      setCommunitySocialLinks({ ...communitySocialLinks, customLinks: next });
                    }}
                    className="sm:col-span-1 p-2 text-muted-foreground hover:text-destructive flex justify-center"
                    title="Remove custom link"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>

            {/* Live CTA Preview */}
            <div className="p-4 rounded-xl bg-background border border-border space-y-2.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Live Resource Hub CTA Preview
              </div>
              {getFilledSocialLinkItems(communitySocialLinks).length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No community links filled yet. Outdated Telegram blocks will be stripped cleanly without adding broken links.
                </p>
              ) : (
                <div className="space-y-2">
                  <p className="text-sm font-bold text-foreground">
                    {communitySocialLinks.ctaHeading?.trim() || "Join Our Learning Community"}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {getFilledSocialLinkItems(communitySocialLinks).map((item) => (
                      <span
                        key={item.key}
                        className="inline-block px-3 py-1.5 rounded-lg text-xs font-bold"
                        style={{
                          backgroundColor: item.bgColor,
                          color: item.textColor,
                          border: `1px solid ${item.borderColor}`,
                        }}
                      >
                        {item.label}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Auto-Posting API Credentials */}
          <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
            <h3 className="text-lg font-bold text-foreground mb-1 flex items-center gap-2">
              <Share2 className="w-4 h-4 text-info" /> Social Auto-Posting API Credentials
            </h3>
            <p className="text-xs text-muted-foreground mb-5">
              Optional developer tokens used when EduAuto auto-shares newly published posts to your connected social APIs.
            </p>
          
            <div className="space-y-6">
              <div className="p-4 bg-background rounded-2xl border border-border">
                <div className="flex items-center gap-2 mb-2">
                  <Facebook className="w-5 h-5 text-info" />
                  <span className="font-bold text-foreground">Facebook Page API</span>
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
                    onChange={(e) => setSocialMedia({...socialMedia, facebook: { ...(socialMedia.facebook || { accessToken: "" }), pageId: e.target.value }})}
                  />
                  <input 
                    type="password" 
                    placeholder="Page Access Token"
                    className="px-4 py-2 bg-card border border-border rounded-lg text-sm outline-none"
                    value={socialMedia.facebook?.accessToken || ""}
                    onChange={(e) => setSocialMedia({...socialMedia, facebook: { ...(socialMedia.facebook || { pageId: "" }), accessToken: e.target.value }})}
                  />
                </div>
              </div>

              <div className="p-4 bg-background rounded-2xl border border-border">
                <div className="flex items-center gap-2 mb-2">
                  <Twitter className="w-5 h-5 text-foreground" />
                  <span className="font-bold text-foreground">X (Twitter) API</span>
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
                    onChange={(e) => setSocialMedia({...socialMedia, twitter: { ...(socialMedia.twitter || { apiKey: "", apiSecret: "", accessToken: "", accessSecret: "" }), apiKey: e.target.value }})}
                  />
                  <input 
                    type="password" 
                    placeholder="API Secret"
                    className="px-4 py-2 bg-card border border-border rounded-lg text-sm outline-none"
                    value={socialMedia.twitter?.apiSecret || ""}
                    onChange={(e) => setSocialMedia({...socialMedia, twitter: { ...(socialMedia.twitter || { apiKey: "", apiSecret: "", accessToken: "", accessSecret: "" }), apiSecret: e.target.value }})}
                  />
                </div>
              </div>

              <div className="p-4 bg-background rounded-2xl border border-border">
                <div className="flex items-center gap-2 mb-2">
                  <Send className="w-5 h-5 text-sky-500" />
                  <span className="font-bold text-foreground">Telegram Bot API</span>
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
                    onChange={(e) => setSocialMedia({...socialMedia, telegram: { ...(socialMedia.telegram || { chatId: "" }), botToken: e.target.value }})}
                  />
                  <input 
                    type="text" 
                    placeholder="Chat ID"
                    className="px-4 py-2 bg-card border border-border rounded-lg text-sm outline-none"
                    value={socialMedia.telegram?.chatId || ""}
                    onChange={(e) => setSocialMedia({...socialMedia, telegram: { ...(socialMedia.telegram || { botToken: "" }), chatId: e.target.value }})}
                  />
                </div>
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
                  disabled={isConnectingDrive}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all disabled:opacity-50 ${backup.googleDriveEnabled ? "bg-info text-white" : "bg-card border border-border text-muted-foreground hover:bg-background"}`}
                >
                  {isConnectingDrive ? "Connecting..." : backup.googleDriveEnabled ? "Backup to Drive" : "Connect Drive"}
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

            {exportDbStatus && (
              <div className="p-4 bg-emerald-500/10 border border-emerald-500/20 rounded-xl text-xs text-foreground font-mono flex items-center gap-3 animate-pulse">
                <Loader2 className="w-4 h-4 text-emerald-500 animate-spin shrink-0" />
                <span>{exportDbStatus}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <button 
                onClick={handleExportDatabaseWrapper} 
                disabled={isExportingDb}
                className="flex items-center justify-center gap-3 p-4 bg-emerald-600/10 border border-emerald-500/20 rounded-2xl hover:bg-emerald-600/20 transition-all group disabled:opacity-50"
              >
                {isExportingDb ? (
                  <Loader2 className="w-5 h-5 text-emerald-500 animate-spin" />
                ) : (
                  <Database className="w-5 h-5 text-emerald-500 animate-pulse" />
                )}
                <div className="text-left font-sans">
                  <p className="font-bold text-foreground text-sm">Export Database</p>
                  <p className="text-[10px] text-muted-foreground">Full DB backup</p>
                </div>
              </button>

              <button onClick={handleBackupNow} className="flex items-center justify-center gap-3 p-4 bg-card border border-border rounded-2xl hover:bg-background transition-all group">
                <Download className="w-5 h-5 text-muted-foreground group-hover:text-emerald-500" />
                <div className="text-left">
                  <p className="font-bold text-foreground text-sm">Manual Backup</p>
                  <p className="text-[10px] text-muted-foreground">Export to JSON</p>
                </div>
              </button>

              <button onClick={handleRestore} className="flex items-center justify-center gap-3 p-4 bg-card border border-border rounded-2xl hover:bg-background transition-all group">
                <Upload className="w-5 h-5 text-muted-foreground group-hover:text-info" />
                <div className="text-left">
                  <p className="font-bold text-foreground text-sm">Restore Data</p>
                  <p className="text-[10px] text-muted-foreground">Import from file</p>
                </div>
              </button>

              <button onClick={handleGenerateIcon} disabled={isGeneratingIcon} className="flex items-center justify-center gap-3 p-4 bg-card border border-border rounded-2xl hover:bg-background transition-all group disabled:opacity-50">
                {isGeneratingIcon ? (
                  <Loader2 className="w-5 h-5 text-warning animate-spin" />
                ) : (
                  <Layout className="w-5 h-5 text-muted-foreground group-hover:text-warning" />
                )}
                <div className="text-left">
                  <p className="font-bold text-foreground text-sm">{isGeneratingIcon ? "Generating..." : "Generate Icon"}</p>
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
              <div className="w-8 h-8 rounded-lg bg-emerald-500/15 flex items-center justify-center">
                <Bell className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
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
                      <label className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Name</label>
                      <input
                        type="text"
                        value={competitor.name}
                        onChange={(e) => handleUpdateCompetitor(competitor.id, { name: e.target.value })}
                        className="w-full px-4 py-2 bg-card border border-border rounded-xl text-sm focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
                        placeholder="e.g., Education Kenya"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Blog URL</label>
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
                    className="p-2 text-muted-foreground hover:text-destructive transition-colors"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>
              </div>
            ))}

            {competitors.length === 0 && (
              <div className="text-center py-12 bg-background rounded-2xl border-2 border-dashed border-border">
                <Globe className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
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
      <PublisherManagerModal
        isOpen={isPublisherModalOpen}
        onClose={() => setIsPublisherModalOpen(false)}
        publishers={publishers}
        selectedPublisherId={defaultPublisherId}
        onSelectPublisher={(id) => setDefaultPublisherId(id)}
        onSavePublishers={async (updated) => {
          const confirmed = await requirePinConfirmation({
            actionLabel: "Update publisher profiles and WordPress author mappings",
            category: "settings",
          });
          if (!confirmed) {
            setStatusBanner({ type: "error", text: "Security PIN confirmation cancelled. Publisher changes were not saved." });
            return;
          }
          setPublishers(updated);
          onSave({
            sites,
            brandVoice,
            apiOptimization,
            apiOptimizationSettings: optSettings,
            imageOptimization: imageOpt,
            socialMedia,
            backup,
            brandAssets,
            competitors,
            categories,
            publishers: updated,
            defaultPublisherId,
          });
          setStatusBanner({ type: "success", text: "Publisher profiles saved successfully." });
        }}
        sites={sites}
      />
    </div>
  );
}
