import React, { useState, useEffect, useMemo } from 'react';
import { FilePlus, Trash2, Sparkles, Globe, Save, FileText, CheckCircle, AlertCircle, AlertTriangle, Loader2, History, Clock, ArrowRight, Link2, RefreshCw, Search, Check, Wrench, Calendar, ExternalLink, CloudUpload, RotateCcw, X, Share2, Layers, LayoutGrid, Table as TableIcon, Settings as SettingsIcon } from 'lucide-react';
import { ResourceData, ResourceFile, ArticleDraft, ArticleVersion, WPSettings, PublishedCatalogEntry, RelatedLinksOrganizationStyle } from '../types';
import { generateResourceContent, generateMasterHubIntro } from '../lib/gemini';
import { db, auth, handleFirestoreError, OperationType } from '../lib/firebase';
import { collection, setDoc, doc, deleteDoc } from 'firebase/firestore';
import { saveDraftsLocally } from "../lib/storage";
import { useSecurityPin } from "../context/SecurityPinContext";
import { findCannibalizationMatches } from "../lib/seoUtils";
import { formatWpSiteOptionLabel } from "../lib/editorialConfig";
import {
  buildCommunityCtaHtml,
  getFilledSocialLinkItems,
  hasOutdatedSocialLinks,
  replaceOrInjectCommunityCtaHtml,
  resolveEffectiveSocialLinks,
} from "../lib/socialLinks";
import {
  buildMasterResourceHubHtml,
  extractMasterHubEntries,
  MasterHubLayoutMode,
  suggestMasterHubTitle,
} from "../lib/resourceMasterHub";
import {
  cancelUploadItem,
  clearFinishedUploads,
  enableBackgroundContinuation,
  enqueueBulkUploads,
  formatBytes,
  formatEta,
  formatSpeed,
  markUploadsAttached,
  retryUploadItem,
  retryWithCloudFallback,
  useBackgroundUploads,
} from "../lib/backgroundUploadManager";
import {
  buildOrganizedRelatedLinksHtml,
  detectUnverifiedRelatedLinks,
  findSmartRelatedCatalogLinks,
  loadPublishedCatalog,
  normalizeCatalogHost,
  replaceOrInjectRelatedLinksHtml,
  syncWordPressCatalog,
} from "../lib/publishedCatalog";

const sanitizeForFirestore = (obj: any): any => {
  if (obj === undefined) return null;
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    return obj.map(item => sanitizeForFirestore(item));
  }
  const sanitized: any = {};
  for (const key in obj) {
    if (obj[key] !== undefined) {
      sanitized[key] = sanitizeForFirestore(obj[key]);
    }
  }
  return sanitized;
};

interface ResourceGeneratorProps {
  settings: WPSettings;
  drafts: ArticleDraft[];
  setDrafts: (d: ArticleDraft[]) => void;
  onComplete: (draft: ArticleDraft) => void;
  onEdit: (draft: ArticleDraft) => void;
  lastEditedDraftId?: string | null;
  onOpenSocialSettings?: () => void;
}

const GRADE_GROUPS = [
  {
    label: "Play Group (CBC)",
    options: ["Play Group PP0"]
  },
  {
    label: "Pre-Primary (CBC)",
    options: ["PP1", "PP2"]
  },
  {
    label: "Lower Primary (CBC)",
    options: ["Grade 1", "Grade 2", "Grade 3"]
  },
  {
    label: "Upper Primary (CBC)",
    options: ["Grade 4", "Grade 5", "Grade 6"]
  },
  {
    label: "Junior School (JS - CBC)",
    options: ["Grade 7", "Grade 8", "Grade 9"]
  },
  {
    label: "Senior School (SS - CBC)",
    options: ["Grade 10", "Grade 11", "Grade 12"]
  },
  {
    label: "High School (8-4-4)",
    options: ["Form 1", "Form 2", "Form 3", "Form 4"]
  },
  {
    label: "Higher Education",
    options: ["College", "University"]
  }
];

const TERMS = ['Term 1', 'Term 2', 'Term 3'];
const EXAM_TYPES = ['Term Opener', 'Mid Term', 'End Term', 'End Year', 'CAT', 'Joint', 'Mock', 'KCSE', 'KCPE', 'KPSEA'];
const DEFAULT_CATEGORIES = ['Assessments', 'Notes', 'Schemes of Work', 'Lesson Plans', 'Revision Materials', 'Custom'];
const YEARS = ['2024', '2025', '2026', '2027'];

const ResourceGenerator: React.FC<ResourceGeneratorProps> = ({ settings, drafts, setDrafts, onComplete, onEdit, lastEditedDraftId, onOpenSocialSettings }) => {
  const { requirePinConfirmation } = useSecurityPin();
  const categories = settings.categories && settings.categories.length > 0 ? settings.categories : DEFAULT_CATEGORIES;
  const [loading, setLoading] = useState(false);
  const [allowCloudFallback, setAllowCloudFallback] = useState(true);
  const [bgBannerNotice, setBgBannerNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const uploadBatch = useBackgroundUploads(auth.currentUser?.uid);
  const isUploadingFiles = uploadBatch.activeCount > 0;
  const [data, setData] = useState<ResourceData>({
    grade: 'Grade 10',
    term: 'Term 1',
    examType: 'Mid Term',
    year: '2026',
    category: categories[0] || 'Assessments',
    files: []
  });

  const [customOptions, setCustomOptions] = useState({
    term: '',
    examType: '',
    year: '',
    category: ''
  });

  const handleSelectChange = (field: string, value: string) => {
    if (value === 'Other...') {
      setCustomOptions({ ...customOptions, [field]: '' });
    }
    setData({ ...data, [field]: value === 'Other...' ? '' : value });
  };

  const addFile = () => {
    const newFile: ResourceFile = {
      id: Math.random().toString(36).substr(2, 9),
      name: '',
      url: '',
      subject: '',
      format: 'pdf'
    };
    setData({ ...data, files: [...data.files, newFile] });
  };

  const [selectedSiteId, setSelectedSiteId] = useState<string>(settings.sites[0]?.id || '');

  // Published Catalog & Smart Related Links State
  const [catalog, setCatalog] = useState<PublishedCatalogEntry[]>([]);
  const [isSyncingCatalog, setIsSyncingCatalog] = useState(false);
  const [catalogStatusMsg, setCatalogStatusMsg] = useState<string | null>(null);
  const [autoAddRelatedLinks, setAutoAddRelatedLinks] = useState(true);
  const [linkStyle, setLinkStyle] = useState<RelatedLinksOrganizationStyle>("grouped");
  const [maxRelatedLinks, setMaxRelatedLinks] = useState<number>(4);
  const [customSelectedUrls, setCustomSelectedUrls] = useState<string[]>([]);
  const [useManualLinkSelection, setUseManualLinkSelection] = useState(false);
  const [showCatalogBrowser, setShowCatalogBrowser] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogCategoryFilter, setCatalogCategoryFilter] = useState("all");
  const [catalogTagFilter, setCatalogTagFilter] = useState("all");
  const [catalogDateFilter, setCatalogDateFilter] = useState<"all" | "30d" | "90d">("all");
  const [catalogSiteScope, setCatalogSiteScope] = useState<"selected" | "all">("selected");
  const [fixingDraftId, setFixingDraftId] = useState<string | null>(null);

  // Recent Resources selection, filtering, social refresh & Master Hub Compiler state
  const [recentSearch, setRecentSearch] = useState("");
  const [recentSiteFilter, setRecentSiteFilter] = useState("all");
  const [selectedResourceDraftIds, setSelectedResourceDraftIds] = useState<string[]>([]);
  const [isRefreshingSocial, setIsRefreshingSocial] = useState(false);
  const [socialRefreshBanner, setSocialRefreshBanner] = useState<string | null>(null);
  const [showMasterCompiler, setShowMasterCompiler] = useState(false);
  const [masterTitle, setMasterTitle] = useState("");
  const [masterLayoutMode, setMasterLayoutMode] = useState<MasterHubLayoutMode>("combined");
  const [masterPostType, setMasterPostType] = useState<"page" | "post">("page");
  const [masterSiteId, setMasterSiteId] = useState<string>(settings.sites[0]?.id || "");
  const [masterUseAiIntro, setMasterUseAiIntro] = useState(false);
  const [isCompilingMaster, setIsCompilingMaster] = useState(false);

  // File selection and publishing strategy state
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);
  const [fileScope, setFileScope] = useState<"all" | "selected">("all");
  const [generationMode, setGenerationMode] = useState<"single_hub" | "grouped_by_subject" | "individual_files">("single_hub");
  const [fileSearchQuery, setFileSearchQuery] = useState("");

  const filteredFiles = useMemo(() => {
    const q = fileSearchQuery.trim().toLowerCase();
    if (!q) return data.files;
    return data.files.filter(f => 
      (f.name || "").toLowerCase().includes(q) || 
      (f.subject || "").toLowerCase().includes(q) ||
      (f.format || "").toLowerCase().includes(q)
    );
  }, [data.files, fileSearchQuery]);

  const toggleSelectAllFiles = () => {
    if (selectedFileIds.length === data.files.length) {
      setSelectedFileIds([]);
    } else {
      setSelectedFileIds(data.files.map(f => f.id));
    }
  };

  const toggleSelectFile = (id: string) => {
    setSelectedFileIds(prev => 
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  useEffect(() => {
    if ((!selectedSiteId || !settings.sites.some(s => s.id === selectedSiteId)) && settings.sites.length > 0) {
      setSelectedSiteId(settings.sites[0].id);
    }
  }, [settings.sites, selectedSiteId]);

  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    let cancelled = false;
    loadPublishedCatalog({ userId: uid, drafts, sites: settings.sites })
      .then((entries) => {
        if (!cancelled) setCatalog(entries);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [drafts, settings.sites]);

  const selectedSite = useMemo(
    () => settings.sites.find((s) => s.id === selectedSiteId),
    [settings.sites, selectedSiteId]
  );

  const selectedSiteHost = useMemo(
    () => normalizeCatalogHost(selectedSite?.wpUrl),
    [selectedSite?.wpUrl]
  );

  const effectiveSocialLinks = useMemo(
    () => resolveEffectiveSocialLinks(settings, selectedSite),
    [settings, selectedSite]
  );
  const activeSocialItems = useMemo(
    () => getFilledSocialLinkItems(effectiveSocialLinks),
    [effectiveSocialLinks]
  );

  const resourceDrafts = useMemo(
    () => [...drafts].filter((d) => d.type === "resource").sort((a, b) => b.createdAt - a.createdAt),
    [drafts]
  );

  const filteredResourceDrafts = useMemo(() => {
    const q = recentSearch.trim().toLowerCase();
    return resourceDrafts.filter((d) => {
      const active = (d.versions || []).find((v) => v.id === d.activeVersionId) || (d.versions || [])[0];
      if (!active) return false;
      const siteId = active.targetSiteId || d.targetSiteId || "";
      if (recentSiteFilter !== "all" && siteId !== recentSiteFilter) return false;
      if (q) {
        const hay = `${active.title} ${active.excerpt || ""} ${active.resourceData?.grade || ""} ${active.resourceData?.year || ""} ${active.resourceData?.category || ""} ${active.resourceData?.term || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [resourceDrafts, recentSearch, recentSiteFilter]);

  const draftsNeedingSocialRefresh = useMemo(() => {
    return resourceDrafts.filter((d) => {
      const active = (d.versions || []).find((v) => v.id === d.activeVersionId) || (d.versions || [])[0];
      if (!active) return false;
      const site = settings.sites.find((s) => s.id === (active.targetSiteId || d.targetSiteId || selectedSiteId));
      const links = resolveEffectiveSocialLinks(settings, site);
      return hasOutdatedSocialLinks(active.content || "", links, site?.name || active.siteName || undefined);
    });
  }, [resourceDrafts, settings, selectedSiteId]);

  const selectedMasterDrafts = useMemo(() => {
    const selectedSet = new Set(selectedResourceDraftIds);
    return resourceDrafts.filter((d) => selectedSet.has(d.id));
  }, [resourceDrafts, selectedResourceDraftIds]);

  const masterEntries = useMemo(
    () => extractMasterHubEntries(selectedMasterDrafts, catalog),
    [selectedMasterDrafts, catalog]
  );

  const masterSummary = useMemo(() => {
    const totalFiles = masterEntries.reduce((sum, e) => sum + e.files.length, 0);
    const publishedCount = masterEntries.filter((e) => e.isLivePublished).length;
    return {
      subjectCount: masterEntries.length,
      totalFiles,
      publishedCount,
      unpublishedCount: masterEntries.length - publishedCount,
    };
  }, [masterEntries]);

  useEffect(() => {
    if (selectedMasterDrafts.length > 0 && showMasterCompiler && !masterTitle.trim()) {
      setMasterTitle(suggestMasterHubTitle(selectedMasterDrafts));
    }
  }, [selectedMasterDrafts, showMasterCompiler]);

  useEffect(() => {
    if ((!masterSiteId || !settings.sites.some((s) => s.id === masterSiteId)) && selectedSiteId) {
      setMasterSiteId(selectedSiteId);
    }
  }, [selectedSiteId, settings.sites, masterSiteId]);

  const resourceCannibalizationMatches = useMemo(() => {
    const probeTitle = [data.grade, data.term, data.examType, data.year, data.category].filter(Boolean).join(" ");
    if (!probeTitle.trim()) return [];
    return findCannibalizationMatches({
      title: probeTitle,
      focusKeyword: `${data.grade} ${data.term} ${data.category} ${data.year}`.trim(),
      targetSiteId: selectedSiteId,
      targetSiteUrl: selectedSite?.wpUrl,
      catalog,
      drafts,
    });
  }, [data.grade, data.term, data.examType, data.year, data.category, selectedSiteId, selectedSite?.wpUrl, catalog, drafts]);

  const verifiedUrlSet = useMemo(
    () => new Set(catalog.map((c) => c.url)),
    [catalog]
  );

  const smartSuggestedLinks = useMemo(
    () =>
      findSmartRelatedCatalogLinks({
        catalog,
        drafts,
        sites: settings.sites,
        userId: auth.currentUser?.uid || "",
        targetSiteId: selectedSiteId,
        targetSiteHost: selectedSiteHost,
        grade: data.grade,
        term: data.term,
        category: data.category,
        keywords: data.files.map((f) => f.subject || f.name).filter(Boolean),
        maxLinks: maxRelatedLinks,
      }),
    [catalog, drafts, settings.sites, selectedSiteId, selectedSiteHost, data.grade, data.term, data.category, data.files, maxRelatedLinks]
  );

  const activeRelatedLinks = useMemo(() => {
    if (!autoAddRelatedLinks) return [];
    if (!useManualLinkSelection) return smartSuggestedLinks;
    const chosenSet = new Set(customSelectedUrls);
    return catalog.filter((entry) => chosenSet.has(entry.url)).slice(0, maxRelatedLinks);
  }, [autoAddRelatedLinks, useManualLinkSelection, smartSuggestedLinks, customSelectedUrls, catalog, maxRelatedLinks]);

  const catalogFacets = useMemo(() => {
    const cats = new Set<string>();
    const tags = new Set<string>();
    for (const c of catalog) {
      for (const cat of c.categories || []) cats.add(cat);
      for (const t of c.tags || []) tags.add(t);
    }
    return {
      categories: Array.from(cats).sort(),
      tags: Array.from(tags).sort(),
    };
  }, [catalog]);

  const filteredCatalogEntries = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    const now = Date.now();
    const minTs =
      catalogDateFilter === "30d"
        ? now - 30 * 86400000
        : catalogDateFilter === "90d"
        ? now - 90 * 86400000
        : 0;

    return catalog.filter((entry) => {
      if (catalogSiteScope === "selected" && selectedSiteHost && entry.siteHost !== selectedSiteHost) {
        return false;
      }
      if (catalogCategoryFilter !== "all" && !entry.categories.includes(catalogCategoryFilter)) {
        return false;
      }
      if (catalogTagFilter !== "all" && !entry.tags.includes(catalogTagFilter)) {
        return false;
      }
      if (minTs > 0 && (entry.publishedAt || 0) < minTs) {
        return false;
      }
      if (q) {
        const hay = `${entry.title} ${entry.url} ${entry.categories.join(" ")} ${entry.tags.join(" ")} ${entry.grade || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [catalog, catalogSiteScope, selectedSiteHost, catalogCategoryFilter, catalogTagFilter, catalogDateFilter, catalogSearch]);

  const handleSyncCatalogFromWp = async () => {
    const uid = auth.currentUser?.uid;
    if (!uid || !selectedSite) {
      setError("Select a WordPress site before syncing published URLs.");
      return;
    }
    setIsSyncingCatalog(true);
    setCatalogStatusMsg(null);
    setError(null);
    try {
      const res = await syncWordPressCatalog({
        userId: uid,
        wpSite: selectedSite,
        existingCatalog: catalog,
      });
      const reloaded = await loadPublishedCatalog({ userId: uid, drafts, sites: settings.sites });
      setCatalog(reloaded);
      setCatalogStatusMsg(
        `Synced ${res.counts.posts} posts, ${res.counts.pages} pages, and ${res.counts.docs} docs from ${selectedSite.name}.`
      );
    } catch (err: any) {
      setError(err?.message || "Failed to sync live WordPress links.");
    } finally {
      setIsSyncingCatalog(false);
    }
  };

  const toggleManualLink = (url: string) => {
    setUseManualLinkSelection(true);
    setCustomSelectedUrls((prev) => {
      const base = useManualLinkSelection ? prev : smartSuggestedLinks.map((s) => s.url);
      return base.includes(url) ? base.filter((u) => u !== url) : [...base, url];
    });
  };

  const handleAutoRepairDraftLinks = async (draftToFix: ArticleDraft) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    setFixingDraftId(draftToFix.id);
    try {
      const activeVer = (draftToFix.versions || []).find((v) => v.id === draftToFix.activeVersionId) || (draftToFix.versions || [])[0];
      if (!activeVer) return;
      const targetSite = settings.sites.find((s) => s.id === (activeVer.targetSiteId || draftToFix.targetSiteId || selectedSiteId));
      const siteHost = normalizeCatalogHost(targetSite?.wpUrl) || selectedSiteHost;
      const verifiedMatches = findSmartRelatedCatalogLinks({
        catalog,
        drafts,
        sites: settings.sites,
        userId: uid,
        targetSiteId: targetSite?.id || selectedSiteId,
        targetSiteHost: siteHost,
        grade: activeVer.resourceData?.grade || draftToFix.notesHierarchy?.grade,
        term: activeVer.resourceData?.term,
        category: activeVer.resourceData?.category || activeVer.categories?.[0],
        keywords: activeVer.seoKeywords || [],
        currentTitle: activeVer.title,
        currentUrl: activeVer.publishedUrl || draftToFix.publishedUrl,
        maxLinks: maxRelatedLinks,
      });

      const gradeLabel = activeVer.resourceData?.grade || "";
      const relatedHtml = verifiedMatches.length > 0
        ? buildOrganizedRelatedLinksHtml({
            links: verifiedMatches,
            heading: `Related ${gradeLabel ? `${gradeLabel} ` : ""}CBC Teaching Resources`,
            style: linkStyle,
          })
        : "";
      const repairedHtml = replaceOrInjectRelatedLinksHtml(activeVer.content, relatedHtml);

      const updatedVer: ArticleVersion = {
        ...activeVer,
        content: repairedHtml,
      };
      const updatedDraft: ArticleDraft = {
        ...draftToFix,
        versions: (draftToFix.versions || []).map((v) => (v.id === activeVer.id ? updatedVer : v)),
      };
      const nextDrafts = drafts.map((d) => (d.id === draftToFix.id ? updatedDraft : d));
      setDrafts(nextDrafts);
      saveDraftsLocally(uid, nextDrafts);
      await setDoc(doc(db, "drafts", updatedDraft.id), sanitizeForFirestore(updatedDraft));
    } catch (err: any) {
      setError(err?.message || "Failed to repair resource links.");
    } finally {
      setFixingDraftId(null);
    }
  };

  const handleBulkRefreshSocialLinks = async () => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;

    const candidatePool =
      selectedResourceDraftIds.length > 0
        ? resourceDrafts.filter((d) => selectedResourceDraftIds.includes(d.id))
        : draftsNeedingSocialRefresh;

    if (candidatePool.length === 0) {
      setSocialRefreshBanner("All resource drafts already match your current Community Social Links.");
      return;
    }

    setIsRefreshingSocial(true);
    setSocialRefreshBanner(null);
    setError(null);
    try {
      const updatedMap = new Map<string, ArticleDraft>();
      for (const draftItem of candidatePool) {
        const activeVer =
          (draftItem.versions || []).find((v) => v.id === draftItem.activeVersionId) ||
          (draftItem.versions || [])[0];
        if (!activeVer) continue;
        const site = settings.sites.find(
          (s) => s.id === (activeVer.targetSiteId || draftItem.targetSiteId || selectedSiteId)
        );
        const effLinks = resolveEffectiveSocialLinks(settings, site);
        const ctaHtml = buildCommunityCtaHtml(effLinks, site?.name || activeVer.siteName || undefined);
        const nextContent = replaceOrInjectCommunityCtaHtml(activeVer.content || "", ctaHtml);
        if (nextContent === (activeVer.content || "")) continue;

        const updatedVer: ArticleVersion = {
          ...activeVer,
          content: nextContent,
        };
        const updatedDraft: ArticleDraft = {
          ...draftItem,
          versions: (draftItem.versions || []).map((v) => (v.id === activeVer.id ? updatedVer : v)),
        };
        updatedMap.set(draftItem.id, updatedDraft);
      }

      if (updatedMap.size === 0) {
        setSocialRefreshBanner("No drafts needed social link updates.");
        return;
      }

      const nextDrafts = drafts.map((d) => updatedMap.get(d.id) || d);
      setDrafts(nextDrafts);
      saveDraftsLocally(uid, nextDrafts);

      for (const changed of updatedMap.values()) {
        await setDoc(doc(db, "drafts", changed.id), sanitizeForFirestore(changed));
      }

      setSocialRefreshBanner(
        `Updated community social links on ${updatedMap.size} resource draft${
          updatedMap.size === 1 ? "" : "s"
        }. Open any already-published draft and click "Update WP" to sync live pages.`
      );
    } catch (err: any) {
      setError(err?.message || "Failed to refresh social links on drafts.");
    } finally {
      setIsRefreshingSocial(false);
    }
  };

  const toggleSelectResourceDraft = (id: string) => {
    setSelectedResourceDraftIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const openMasterCompiler = () => {
    if (selectedMasterDrafts.length === 0) return;
    setMasterTitle(suggestMasterHubTitle(selectedMasterDrafts));
    const firstSiteId =
      selectedMasterDrafts
        .map((d) => {
          const active = (d.versions || []).find((v) => v.id === d.activeVersionId) || (d.versions || [])[0];
          return active?.targetSiteId || d.targetSiteId || "";
        })
        .find(Boolean) || selectedSiteId || settings.sites[0]?.id || "";
    setMasterSiteId(firstSiteId);
    setShowMasterCompiler(true);
  };

  const handleCompileMasterHub = async () => {
    const uid = auth.currentUser?.uid;
    if (!uid) {
      setError("User not authenticated");
      return;
    }
    if (masterEntries.length === 0) {
      setError("Select at least one resource draft to compile.");
      return;
    }

    setIsCompilingMaster(true);
    setError(null);
    try {
      const targetSite = settings.sites.find((s) => s.id === masterSiteId) || selectedSite;
      const effSocial = resolveEffectiveSocialLinks(settings, targetSite);
      const finalTitle = masterTitle.trim() || suggestMasterHubTitle(selectedMasterDrafts);

      let aiIntroParagraphs: string[] | undefined;
      let aiExcerpt: string | undefined;
      if (masterUseAiIntro) {
        try {
          const introRes = await generateMasterHubIntro(
            {
              title: finalTitle,
              subjects: masterEntries.map((e) => e.subject),
              totalFiles: masterSummary.totalFiles,
              siteName: targetSite?.name,
            },
            settings.apiOptimizationSettings
          );
          if (introRes.introParagraphs.length > 0) aiIntroParagraphs = introRes.introParagraphs;
          if (introRes.excerpt) aiExcerpt = introRes.excerpt;
        } catch (aiErr) {
          console.warn("AI intro fallback to deterministic summary:", aiErr);
        }
      }

      const relatedMatches = autoAddRelatedLinks
        ? findSmartRelatedCatalogLinks({
            catalog,
            drafts,
            sites: settings.sites,
            userId: uid,
            targetSiteId: targetSite?.id,
            targetSiteHost: normalizeCatalogHost(targetSite?.wpUrl),
            grade: masterEntries[0]?.grade,
            category: masterEntries[0]?.category,
            keywords: masterEntries.map((e) => e.subject),
            currentTitle: finalTitle,
            maxLinks: maxRelatedLinks,
          })
        : [];
      const relatedHtml =
        relatedMatches.length > 0
          ? buildOrganizedRelatedLinksHtml({
              links: relatedMatches,
              heading: `More ${masterEntries[0]?.grade || "CBC"} Teaching Resources`,
              style: linkStyle,
            })
          : "";

      const compiled = buildMasterResourceHubHtml({
        title: finalTitle,
        introParagraphs: aiIntroParagraphs,
        entries: masterEntries,
        layoutMode: masterLayoutMode,
        communityLinks: effSocial,
        site: targetSite,
        relatedLinksHtml: relatedHtml,
      });

      const allFiles: ResourceFile[] = masterEntries.flatMap((e) =>
        e.files.map((f) => ({
          ...f,
          subject: f.subject || e.subject,
        }))
      );

      const draftId = `hub_${Math.random().toString(36).slice(2, 11)}`;
      const versionId = `v_${Math.random().toString(36).slice(2, 11)}`;

      const compiledResourceData: ResourceData = {
        grade: masterEntries[0]?.grade || data.grade,
        term: Array.from(new Set(masterEntries.map((e) => e.term).filter(Boolean))).join(" / ") || data.term,
        year: masterEntries[0]?.year || data.year,
        category: masterEntries[0]?.category || data.category,
        files: allFiles,
        masterHubMeta: {
          layoutMode: masterLayoutMode,
          sourceDraftIds: masterEntries.map((e) => e.draftId),
          targetWpPostType: masterPostType,
        },
      };

      const version: ArticleVersion = {
        id: versionId,
        draftId,
        userId: uid,
        versionNumber: 1,
        title: compiled.title,
        content: compiled.html,
        excerpt: aiExcerpt || compiled.excerpt,
        seoKeywords: compiled.seoKeywords,
        tags: compiled.tags,
        categories: compiled.categories,
        scores: { seo: 92, plagiarism: 98, aiSearch: 90 },
        createdAt: Date.now(),
        status: "draft",
        targetSiteId: targetSite?.id || undefined,
        siteName: targetSite?.name || undefined,
        resourceData: compiledResourceData,
        socialMediaSnippets: [],
      };

      const newDraft: ArticleDraft = {
        id: draftId,
        userId: uid,
        activeVersionId: versionId,
        type: "resource",
        status: "draft",
        targetSiteId: targetSite?.id || null,
        notesDestination: {
          type: masterPostType === "page" ? "pages" : "posts",
          createParentPagePerSeries: false,
          sequentialMenuOrder: false,
        },
        versions: [version],
        imageSuggestions: [],
        uploadedImages: [],
        createdAt: Date.now(),
      };

      const nextDrafts = [...drafts, newDraft];
      setDrafts(nextDrafts);
      saveDraftsLocally(uid, nextDrafts);
      await setDoc(doc(db, "drafts", newDraft.id), sanitizeForFirestore(newDraft));

      setShowMasterCompiler(false);
      setSelectedResourceDraftIds([]);
      onComplete(newDraft);
    } catch (err: any) {
      setError(err?.message || "Failed to compile All-Subjects Master Hub page.");
    } finally {
      setIsCompilingMaster(false);
    }
  };

  useEffect(() => {
    const newlyCompleted = uploadBatch.items.filter(
      (it) => it.status === "completed" && it.wpUrl && !it.attachedToResource
    );
    if (newlyCompleted.length === 0) return;

    const guessSubject = (name: string): string => {
      const upper = name.toUpperCase();
      const subjects: [string, string][] = [
        ["BUILDING CONSTRUCTION", "Building Construction"],
        ["AGRICULTURE AND NUTRITION", "Agriculture and Nutrition"],
        ["AGRICULTURE", "Agriculture"],
        ["AGRIC", "Agriculture"],
        ["ARABIC", "Arabic"],
        ["AVIATION", "Aviation"],
        ["BIOLOGY", "Biology"],
        ["BUSINESS STUDIES", "Business Studies"],
        ["BUSINESS", "Business Studies"],
        ["CHEMISTRY", "Chemistry"],
        ["COMMUNITY SERVICE LEARNING", "Community Service Learning"],
        ["CSL", "Community Service Learning"],
        ["COMPUTER STUDIES", "Computer Studies"],
        ["COMPUTER", "Computer Studies"],
        ["CORE MATHEMATICS", "Core Mathematics"],
        ["ESSENTIAL MATHEMATICS", "Essential Mathematics"],
        ["MATHEMATICS", "Mathematics"],
        ["MATH", "Mathematics"],
        ["ELECTRICITY", "Electricity"],
        ["ENGLISH", "English"],
        ["FASIHI YA KISWAHILI", "Fasihi ya Kiswahili"],
        ["FASIHI", "Fasihi ya Kiswahili"],
        ["FINE ARTS", "Fine Arts"],
        ["FRENCH", "French"],
        ["GENERAL SCIENCE", "General Science"],
        ["GEOGRAPHY", "Geography"],
        ["GERMAN", "German"],
        ["HISTORY AND CITIZENSHIP", "History and Citizenship"],
        ["HISTORY", "History"],
        ["HOME SCIENCE", "Home Science"],
        ["HOMESCIENCE", "Home Science"],
        ["HRE", "HRE"],
        ["ICT", "ICT"],
        ["INDIGENOUS LANGUAGES", "Indigenous Languages"],
        ["INTEGRATED SCIENCE", "Integrated Science"],
        ["IRE", "IRE"],
        ["KISWAHILI LUGHA", "Kiswahili Lugha"],
        ["KISWAHILI", "Kiswahili"],
        ["LITERATURE IN ENGLISH", "Literature in English"],
        ["LITERATURE", "Literature in English"],
        ["MANDARIN", "Mandarin Chinese"],
        ["MARINE AND FISHERIES", "Marine and Fisheries Technology"],
        ["MEDIA TECHNOLOGY", "Media Technology"],
        ["METALWORK", "Metalwork"],
        ["MUSIC AND DANCE", "Music and Dance"],
        ["PHYSICAL EDUCATION", "Physical Education"],
        ["PHYSICS", "Physics"],
        ["POWER MECHANICS", "Power Mechanics"],
        ["PRE-TECHNICAL", "Pre-Technical Studies"],
        ["SOCIAL STUDIES", "Social Studies"],
        ["SPORTS AND RECREATION", "Sports and Recreation"],
        ["THEATRE AND FILM", "Theatre and Film"],
        ["WOODWORK", "Woodwork"],
        ["CRE", "CRE"],
      ];
      for (const [needle, label] of subjects) {
        if (upper.includes(needle)) return label;
      }
      return "";
    };

    setData((prev) => {
      const existingUrls = new Set(prev.files.map((f) => f.url).filter(Boolean));
      const toAppend: ResourceFile[] = [];
      for (const item of newlyCompleted) {
        if (!item.wpUrl || existingUrls.has(item.wpUrl)) continue;
        existingUrls.add(item.wpUrl);
        toAppend.push({
          id: item.id,
          name: item.fileName.replace(/\.[^/.]+$/, ""),
          url: item.wpUrl,
          subject: guessSubject(item.fileName),
          format: item.format,
        });
      }
      if (toAppend.length === 0) return prev;
      return { ...prev, files: [...prev.files, ...toAppend] };
    });

    void markUploadsAttached(newlyCompleted.map((x) => x.id));
  }, [uploadBatch.items]);

  const handleBulkUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const pickedFiles = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (pickedFiles.length === 0) return;

    if (!selectedSiteId) {
      setError("Please select a WordPress site first.");
      return;
    }
    const site = settings.sites.find(s => s.id === selectedSiteId);
    if (!site) {
      setError("Selected WordPress site not found.");
      return;
    }

    const user = auth.currentUser;
    if (!user) {
      setError("User not authenticated");
      return;
    }

    setError(null);
    setBgBannerNotice(null);
    enqueueBulkUploads({
      files: pickedFiles,
      userId: user.uid,
      site,
      allowCloudFallback,
    });
  };

  const handleContinueInBackground = async () => {
    const res = await enableBackgroundContinuation();
    setBgBannerNotice(
      res.syncRegistered
        ? "Background Sync enabled — queued chunks & WordPress transfers will keep running even if you switch tabs or close the app."
        : "Saved to browser queue & server worker — feel free to switch tabs. Reopen anytime to resume from the exact uploaded chunk."
    );
  };

  const removeFile = (id: string) => {
    setData({ ...data, files: data.files.filter(f => f.id !== id) });
  };

  const updateFile = (id: string, updates: Partial<ResourceFile>) => {
    setData({
      ...data,
      files: data.files.map(f => f.id === id ? { ...f, ...updates } : f)
    });
  };

  const handleGenerate = async () => {
    const targetFiles = fileScope === "selected"
      ? data.files.filter(f => selectedFileIds.includes(f.id))
      : data.files;

    if (targetFiles.length === 0) {
      setError(fileScope === "selected" ? "Please select at least one file using the checkboxes in the files list." : "Please add at least one resource file.");
      return;
    }

    setLoading(true);
    setError(null);

    const user = auth.currentUser;
    if (!user) {
      setError("User not authenticated");
      setLoading(false);
      return;
    }

    try {
      if (generationMode === "single_hub") {
        const resourceDataset = { ...data, files: targetFiles };
        const generated = await generateResourceContent(resourceDataset, settings.apiOptimizationSettings, {
          verifiedRelatedLinks: activeRelatedLinks,
          autoAddRelatedLinks,
          linkOrganizationStyle: linkStyle,
          siteName: selectedSite?.name,
          communitySocialLinks: effectiveSocialLinks,
        });

        const draftId = Math.random().toString(36).substr(2, 9);
        const versionId = Math.random().toString(36).substr(2, 9);

        const version: ArticleVersion = {
          id: versionId,
          draftId: draftId,
          userId: user.uid,
          versionNumber: 1,
          title: generated.title,
          content: generated.content,
          excerpt: generated.excerpt,
          seoKeywords: generated.seoKeywords,
          tags: generated.tags,
          categories: generated.categories,
          scores: generated.scores,
          createdAt: Date.now(),
          status: 'draft',
          targetSiteId: selectedSiteId || undefined,
          siteName: selectedSite?.name || undefined,
          resourceData: resourceDataset,
          socialMediaSnippets: generated.socialMediaSnippets || []
        };

        const draft: ArticleDraft = {
          id: draftId,
          userId: user.uid,
          activeVersionId: versionId,
          type: 'resource',
          status: 'draft',
          targetSiteId: selectedSiteId || null,
          versions: [version],
          imageSuggestions: [],
          uploadedImages: [],
          createdAt: Date.now()
        };

        const newDrafts = [...drafts, draft];
        setDrafts(newDrafts);
        saveDraftsLocally(user.uid, newDrafts);
        await setDoc(doc(db, "drafts", draft.id), sanitizeForFirestore(draft));
        onComplete(draft);
      } else if (generationMode === "grouped_by_subject") {
        const groups = new Map<string, ResourceFile[]>();
        for (const file of targetFiles) {
          const subj = (file.subject || "General Subject").trim();
          const list = groups.get(subj) || [];
          list.push(file);
          groups.set(subj, list);
        }

        const newDrafts = [...drafts];
        let lastCreatedDraft: ArticleDraft | null = null;

        for (const [subj, groupFiles] of groups.entries()) {
          const subDataset: ResourceData = {
            ...data,
            category: `${data.category} - ${subj}`,
            files: groupFiles,
          };
          const generated = await generateResourceContent(subDataset, settings.apiOptimizationSettings, {
            verifiedRelatedLinks: activeRelatedLinks,
            autoAddRelatedLinks,
            linkOrganizationStyle: linkStyle,
            siteName: selectedSite?.name,
            communitySocialLinks: effectiveSocialLinks,
          });

          const draftId = Math.random().toString(36).substr(2, 9);
          const versionId = Math.random().toString(36).substr(2, 9);

          const version: ArticleVersion = {
            id: versionId,
            draftId: draftId,
            userId: user.uid,
            versionNumber: 1,
            title: `${data.grade} ${subj} ${data.category} ${data.term} ${data.year}`.trim(),
            content: generated.content,
            excerpt: generated.excerpt,
            seoKeywords: generated.seoKeywords,
            tags: [...generated.tags, subj],
            categories: generated.categories,
            scores: generated.scores,
            createdAt: Date.now(),
            status: 'draft',
            targetSiteId: selectedSiteId || undefined,
            siteName: selectedSite?.name || undefined,
            resourceData: subDataset,
            socialMediaSnippets: generated.socialMediaSnippets || []
          };

          const draft: ArticleDraft = {
            id: draftId,
            userId: user.uid,
            activeVersionId: versionId,
            type: 'resource',
            status: 'draft',
            targetSiteId: selectedSiteId || null,
            versions: [version],
            imageSuggestions: [],
            uploadedImages: [],
            createdAt: Date.now()
          };

          newDrafts.push(draft);
          lastCreatedDraft = draft;
          await setDoc(doc(db, "drafts", draft.id), sanitizeForFirestore(draft));
        }

        setDrafts(newDrafts);
        saveDraftsLocally(user.uid, newDrafts);
        if (lastCreatedDraft) onComplete(lastCreatedDraft);
      } else if (generationMode === "individual_files") {
        const newDrafts = [...drafts];
        let lastCreatedDraft: ArticleDraft | null = null;

        for (const file of targetFiles) {
          const subDataset: ResourceData = {
            ...data,
            files: [file],
          };
          const generated = await generateResourceContent(subDataset, settings.apiOptimizationSettings, {
            verifiedRelatedLinks: activeRelatedLinks,
            autoAddRelatedLinks,
            linkOrganizationStyle: linkStyle,
            siteName: selectedSite?.name,
            communitySocialLinks: effectiveSocialLinks,
          });

          const draftId = Math.random().toString(36).substr(2, 9);
          const versionId = Math.random().toString(36).substr(2, 9);

          const version: ArticleVersion = {
            id: versionId,
            draftId: draftId,
            userId: user.uid,
            versionNumber: 1,
            title: file.name || `${data.grade} ${file.subject || data.category} ${data.term}`,
            content: generated.content,
            excerpt: generated.excerpt,
            seoKeywords: generated.seoKeywords,
            tags: generated.tags,
            categories: generated.categories,
            scores: generated.scores,
            createdAt: Date.now(),
            status: 'draft',
            targetSiteId: selectedSiteId || undefined,
            siteName: selectedSite?.name || undefined,
            resourceData: subDataset,
            socialMediaSnippets: generated.socialMediaSnippets || []
          };

          const draft: ArticleDraft = {
            id: draftId,
            userId: user.uid,
            activeVersionId: versionId,
            type: 'resource',
            status: 'draft',
            targetSiteId: selectedSiteId || null,
            versions: [version],
            imageSuggestions: [],
            uploadedImages: [],
            createdAt: Date.now()
          };

          newDrafts.push(draft);
          lastCreatedDraft = draft;
          await setDoc(doc(db, "drafts", draft.id), sanitizeForFirestore(draft));
        }

        setDrafts(newDrafts);
        saveDraftsLocally(user.uid, newDrafts);
        if (lastCreatedDraft) onComplete(lastCreatedDraft);
      }
    } catch (err: any) {
      setError(err.message || "Failed to generate resource page");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-3 sm:p-6">
      <div className="bg-card rounded-3xl shadow-xl border border-border overflow-hidden">
        <div className="bg-info p-5 sm:p-8 text-white">
          <div className="flex items-center gap-3 mb-2">
            <div className="p-2 bg-card/20 rounded-lg">
              <Sparkles className="w-6 h-6" />
            </div>
            <h2 className="text-xl sm:text-2xl font-bold">Resource Hub Generator</h2>
          </div>
          <p className="text-info-foreground text-sm">
            Fill in the details below to generate a perfectly SEO-optimized resource page.
          </p>
        </div>

        <div className="p-4 sm:p-8 space-y-8">
          {/* Basic Info Grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-4 sm:gap-6">
            <div className="space-y-2">
              <label className="text-sm font-bold text-muted-foreground uppercase tracking-wider">Target Site</label>
              <select
                className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                value={selectedSiteId}
                onChange={(e) => setSelectedSiteId(e.target.value)}
              >
                {settings.sites.map(site => (
                  <option key={site.id} value={site.id}>{formatWpSiteOptionLabel(site, settings.sites)}</option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold text-muted-foreground uppercase tracking-wider">Grade</label>
              <select
                className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                value={data.grade}
                onChange={(e) => setData({ ...data, grade: e.target.value })}
              >
                {GRADE_GROUPS.map(group => (
                  <optgroup key={group.label} label={group.label}>
                    {group.options.map(option => (
                      <option key={option} value={option}>{option}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold text-muted-foreground uppercase tracking-wider">Term</label>
              <select
                className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                value={TERMS.includes(data.term) ? data.term : 'Other...'}
                onChange={(e) => handleSelectChange('term', e.target.value)}
              >
                {TERMS.map(t => <option key={t} value={t}>{t}</option>)}
                <option value="Other...">Other...</option>
              </select>
              {!TERMS.includes(data.term) && (
                <input
                  type="text"
                  placeholder="Enter custom term"
                  className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                  value={data.term}
                  onChange={(e) => {
                    setData({ ...data, term: e.target.value });
                  }}
                />
              )}
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold text-muted-foreground uppercase tracking-wider">Exam Type</label>
              <select
                className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                value={EXAM_TYPES.includes(data.examType || '') ? (data.examType || '') : 'Other...'}
                onChange={(e) => handleSelectChange('examType', e.target.value)}
              >
                {EXAM_TYPES.map(e => <option key={e} value={e}>{e}</option>)}
                <option value="Other...">Other...</option>
              </select>
              {!EXAM_TYPES.includes(data.examType || '') && (
                <input
                  type="text"
                  placeholder="Enter custom exam type"
                  className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                  value={data.examType || ''}
                  onChange={(e) => {
                    setData({ ...data, examType: e.target.value });
                  }}
                />
              )}
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold text-muted-foreground uppercase tracking-wider">Year</label>
              <select
                className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                value={YEARS.includes(data.year) ? data.year : 'Other...'}
                onChange={(e) => handleSelectChange('year', e.target.value)}
              >
                {YEARS.map(y => <option key={y} value={y}>{y}</option>)}
                <option value="Other...">Other...</option>
              </select>
              {!YEARS.includes(data.year) && (
                <input
                  type="text"
                  placeholder="Enter custom year"
                  className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                  value={data.year}
                  onChange={(e) => {
                    setData({ ...data, year: e.target.value });
                  }}
                />
              )}
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold text-muted-foreground uppercase tracking-wider">Category</label>
              <select
                className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                value={categories.includes(data.category) ? data.category : 'Other...'}
                onChange={(e) => handleSelectChange('category', e.target.value)}
              >
                {categories.map(c => <option key={c} value={c}>{c}</option>)}
                <option value="Other...">Other...</option>
              </select>
              {!categories.includes(data.category) && (
                <input
                  type="text"
                  placeholder="Enter custom category"
                  className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                  value={data.category}
                  onChange={(e) => {
                    setData({ ...data, category: e.target.value });
                  }}
                />
              )}
            </div>
          </div>

          {resourceCannibalizationMatches.length > 0 && (
            <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-2">
              <div className="flex items-center gap-2 text-xs font-bold text-amber-800 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
                Similar Resource Already Exists on {selectedSite?.name || "Target Site"} ({resourceCannibalizationMatches.length})
              </div>
              <div className="space-y-1.5">
                {resourceCannibalizationMatches.slice(0, 3).map((m, idx) => (
                  <div key={idx} className="flex flex-wrap items-center justify-between gap-2 text-xs bg-card/80 px-3 py-1.5 rounded-lg border border-amber-500/20">
                    <span className="font-semibold text-foreground truncate max-w-md">
                      {m.title} <span className="text-[10px] text-muted-foreground">({m.source === "catalog" ? "Live WP" : "Draft"} · {m.overlapScore}% overlap)</span>
                    </span>
                    <div className="flex items-center gap-2">
                      {m.url && (
                        <a href={m.url} target="_blank" rel="noreferrer" className="text-[11px] font-bold text-info hover:underline inline-flex items-center gap-1">
                          View Live <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      {m.source === "draft" && m.id && (
                        <button
                          type="button"
                          onClick={() => {
                            const found = drafts.find((d) => d.id === m.id);
                            if (found) onEdit(found);
                          }}
                          className="text-[11px] font-bold text-primary hover:underline"
                        >
                          Open Draft
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Files Section */}
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <h3 className="text-lg font-bold text-foreground flex items-center gap-2 shrink-0">
                <FileText className="w-5 h-5 text-info shrink-0" />
                Resource Files
              </h3>
              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 w-full sm:w-auto min-w-0">
                <select
                  value={selectedSiteId}
                  onChange={(e) => setSelectedSiteId(e.target.value)}
                  className="w-full sm:w-auto min-w-0 max-w-full bg-background border border-border rounded-xl px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                >
                  <option value="" disabled>Select Site for Uploads</option>
                  {settings.sites.map(site => (
                    <option key={site.id} value={site.id}>{formatWpSiteOptionLabel(site, settings.sites)}</option>
                  ))}
                </select>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <label className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-3 sm:px-4 py-2.5 sm:py-2 bg-muted hover:bg-muted-hover text-foreground rounded-xl text-xs sm:text-sm font-bold whitespace-nowrap transition-all cursor-pointer">
                    {isUploadingFiles ? <Loader2 className="w-4 h-4 animate-spin shrink-0 text-info" /> : <FilePlus className="w-4 h-4 shrink-0" />}
                    {isUploadingFiles ? `Uploading (${uploadBatch.overallPct}%)...` : 'Bulk Add Files'}
                    <input 
                      type="file" 
                      multiple 
                      className="hidden" 
                      onChange={handleBulkUpload}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={addFile}
                    className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-3 sm:px-4 py-2.5 sm:py-2 bg-info/10 text-info rounded-xl text-xs sm:text-sm font-bold whitespace-nowrap hover:bg-info/20 transition-all"
                  >
                    <FilePlus className="w-4 h-4 shrink-0" /> Add File
                  </button>
                </div>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={allowCloudFallback}
                onChange={(e) => setAllowCloudFallback(e.target.checked)}
                className="w-3.5 h-3.5 rounded accent-info"
              />
              Auto-fallback to Cloud Storage if WordPress rejects large files (HTTP 413)
            </label>

            {/* Live Resumable Bulk Upload Queue & Progress Card */}
            {uploadBatch.items.length > 0 && (
              <div className="p-4 sm:p-5 rounded-2xl bg-card border border-info/30 shadow-sm space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <CloudUpload className="w-4 h-4 text-info shrink-0" />
                      <span className="text-sm font-bold text-foreground">
                        {uploadBatch.activeCount > 0
                          ? `Uploading ${uploadBatch.completedCount + 1} of ${uploadBatch.items.length} files`
                          : uploadBatch.failedCount > 0
                            ? `Finished with ${uploadBatch.failedCount} failed upload${uploadBatch.failedCount > 1 ? "s" : ""}`
                            : `All ${uploadBatch.completedCount} file${uploadBatch.completedCount === 1 ? "" : "s"} uploaded`}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-info/15 text-info text-xs font-extrabold tabular-nums">
                        {uploadBatch.overallPct}%
                      </span>
                      {uploadBatch.backgroundActive && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold">
                          Background Sync Active
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                      <span>
                        <strong className="text-foreground">{formatBytes(uploadBatch.uploadedBytes)}</strong> / {formatBytes(uploadBatch.totalBytes)}
                      </span>
                      <span>&bull;</span>
                      <span>
                        <strong className="text-foreground">{formatBytes(uploadBatch.remainingBytes)}</strong> remaining
                      </span>
                      {uploadBatch.activeCount > 0 && (
                        <>
                          <span>&bull;</span>
                          <span className={uploadBatch.isSlowSpeed ? "text-amber-600 dark:text-amber-400 font-semibold" : "text-emerald-600 dark:text-emerald-400 font-semibold"}>
                            {formatSpeed(uploadBatch.combinedSpeedBps)}
                          </span>
                          {uploadBatch.etaSeconds !== null && (
                            <>
                              <span>&bull;</span>
                              <span>{formatEta(uploadBatch.etaSeconds)}</span>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {uploadBatch.activeCount > 0 && (
                      <button
                        type="button"
                        onClick={handleContinueInBackground}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
                          uploadBatch.backgroundActive
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
                            : uploadBatch.isSlowSpeed || uploadBatch.isLargeUpload
                              ? "bg-amber-500 text-white hover:bg-amber-600 shadow-sm"
                              : "bg-info/10 text-info hover:bg-info/20"
                        }`}
                      >
                        <Clock className="w-3.5 h-3.5" />
                        {uploadBatch.backgroundActive ? "Continuing in Background" : "Continue in Background"}
                      </button>
                    )}
                    {uploadBatch.activeCount === 0 && uploadBatch.completedCount > 0 && (
                      <button
                        type="button"
                        onClick={() => void clearFinishedUploads()}
                        className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-muted hover:bg-muted-hover text-muted-foreground transition-colors"
                      >
                        Clear Completed
                      </button>
                    )}
                  </div>
                </div>

                {/* Overall Batch Progress Bar */}
                <div className="w-full h-3 bg-muted rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${
                      uploadBatch.failedCount > 0 && uploadBatch.activeCount === 0
                        ? "bg-amber-500"
                        : uploadBatch.overallPct === 100
                          ? "bg-emerald-500"
                          : "bg-gradient-to-r from-info to-emerald-500"
                    }`}
                    style={{ width: `${uploadBatch.overallPct}%` }}
                  />
                </div>

                {(uploadBatch.isSlowSpeed || uploadBatch.isLargeUpload) && uploadBatch.activeCount > 0 && !bgBannerNotice && (
                  <div className="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between gap-2 flex-wrap">
                    <span>
                      {uploadBatch.isSlowSpeed
                        ? "Slow upload speed detected. Chunked resume is active—click Continue in Background to work safely or close the app."
                        : "Large files queued (chunked 1.5MB binary transfer). You can click Continue in Background to switch tabs or close the app."}
                    </span>
                  </div>
                )}

                {bgBannerNotice && (
                  <div className="px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 font-medium">
                    {bgBannerNotice}
                  </div>
                )}

                {/* Per-File Upload Progress List */}
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {uploadBatch.items.map((it) => {
                    const remaining = Math.max(0, it.fileSize - (it.status === "completed" ? it.fileSize : it.uploadedBytes));
                    const statusLabel =
                      it.status === "completed"
                        ? it.storageFallbackUsed ? "Cloud Backup Ready" : "Uploaded"
                        : it.status === "uploading_wp" || it.status === "queued_wp"
                          ? "Saving to WordPress..."
                          : it.status === "uploading_cloud_fallback"
                            ? "Cloud Fallback..."
                            : it.status === "retrying"
                              ? "Retrying chunk..."
                              : it.status === "paused_bg"
                                ? "Paused (Will Resume)"
                                : it.status === "failed"
                                  ? "Failed"
                                  : it.status === "uploading"
                                    ? `Chunk ${Math.min(it.totalChunks, it.uploadedChunks.length + 1)}/${it.totalChunks}`
                                    : "Queued";

                    return (
                      <div key={it.id} className="p-3 rounded-xl bg-background border border-border space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-bold text-foreground truncate max-w-[220px] sm:max-w-sm">
                                {it.fileName}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                  it.status === "completed"
                                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                    : it.status === "failed"
                                      ? "bg-destructive/15 text-destructive"
                                      : it.status === "paused_bg" || it.status === "retrying"
                                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                        : "bg-info/15 text-info"
                                }`}
                              >
                                {statusLabel}
                              </span>
                            </div>
                            <div className="text-[11px] text-muted-foreground mt-0.5 tabular-nums">
                              {formatBytes(it.status === "completed" ? it.fileSize : it.uploadedBytes)} / {formatBytes(it.fileSize)}
                              {it.status !== "completed" && ` · ${formatBytes(remaining)} left`}
                              {it.status === "uploading" && it.speedBps > 0 && ` · ${formatSpeed(it.speedBps)}`}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-xs font-extrabold tabular-nums text-foreground">
                              {it.progressPct}%
                            </span>
                            {it.status === "failed" && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => retryUploadItem(it.id)}
                                  className="px-2 py-1 rounded-lg text-[11px] font-bold bg-info/15 text-info hover:bg-info/25 inline-flex items-center gap-1"
                                  title="Resume upload from last chunk"
                                >
                                  <RotateCcw className="w-3 h-3" /> Retry
                                </button>
                                {it.fileBlob && !it.storageFallbackUsed && (
                                  <button
                                    type="button"
                                    onClick={() => void retryWithCloudFallback(it.id)}
                                    className="px-2 py-1 rounded-lg text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25"
                                    title="Upload directly to Cloud Storage instead"
                                  >
                                    Cloud Backup
                                  </button>
                                )}
                              </>
                            )}
                            {it.status !== "completed" && (
                              <button
                                type="button"
                                onClick={() => void cancelUploadItem(it.id)}
                                className="p-1 text-muted-foreground hover:text-destructive transition-colors"
                                title="Cancel & remove"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden">
                          <div
                            className={`h-full transition-all duration-200 ${
                              it.status === "failed"
                                ? "bg-destructive"
                                : it.status === "completed"
                                  ? "bg-emerald-500"
                                  : "bg-info"
                            }`}
                            style={{ width: `${it.progressPct}%` }}
                          />
                        </div>

                        {it.error && (
                          <p className="text-[11px] text-destructive font-medium">{it.error}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-4">
              {data.files.length > 0 && (
                <div className="p-4 bg-muted/30 rounded-2xl border border-border space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3 flex-wrap">
                      <button
                        type="button"
                        onClick={toggleSelectAllFiles}
                        className="text-xs font-bold text-info hover:underline"
                      >
                        {selectedFileIds.length === data.files.length ? "Deselect All Files" : "Select All Files"} ({data.files.length})
                      </button>
                      <span className="text-muted-foreground">•</span>
                      <span className="text-xs font-semibold text-foreground">
                        {selectedFileIds.length} file{selectedFileIds.length === 1 ? "" : "s"} selected
                      </span>
                    </div>

                    <div className="relative w-full sm:w-64">
                      <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={fileSearchQuery}
                        onChange={(e) => setFileSearchQuery(e.target.value)}
                        placeholder="Search uploaded files by name or subject..."
                        className="w-full pl-8 pr-3 py-1.5 bg-background border border-border rounded-xl text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-info/30"
                      />
                    </div>
                  </div>
                </div>
              )}

              {filteredFiles.map((file) => {
                const isSelected = selectedFileIds.includes(file.id);
                return (
                  <div key={file.id} className={`p-6 bg-background rounded-2xl border relative group animate-in fade-in slide-in-from-top-2 ${isSelected ? "border-info ring-1 ring-info/30 bg-info/5" : "border-border"}`}>
                    <div className="absolute top-4 left-4 flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelectFile(file.id)}
                        className="w-4 h-4 rounded accent-info cursor-pointer"
                      />
                      <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">File #{file.id}</span>
                    </div>

                    <button
                      onClick={() => removeFile(file.id)}
                      className="absolute top-4 right-4 p-2 text-muted-foreground hover:text-destructive transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <div className="space-y-2">
                      <label className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Subject</label>
                      <input
                        type="text"
                        placeholder="e.g. Mathematics"
                        className="w-full bg-card border border-border rounded-lg px-3 py-2 focus:ring-2 focus:ring-indigo-500 outline-none"
                        value={file.subject}
                        onChange={(e) => updateFile(file.id, { subject: e.target.value })}
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">File Name</label>
                      <input
                        type="text"
                        placeholder="e.g. Grade 10 Math Paper 1"
                        className="w-full bg-card border border-border rounded-lg px-3 py-2 focus:ring-2 focus:ring-indigo-500 outline-none"
                        value={file.name}
                        onChange={(e) => updateFile(file.id, { name: e.target.value })}
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Format</label>
                      <select
                        className="w-full bg-card border border-border rounded-lg px-3 py-2 focus:ring-2 focus:ring-indigo-500 outline-none"
                        value={file.format}
                        onChange={(e) => updateFile(file.id, { format: e.target.value as any })}
                      >
                        <option value="pdf">PDF</option>
                        <option value="docx">Word (DOCX)</option>
                        <option value="doc">Word (DOC)</option>
                        <option value="xlsx">Excel (XLSX)</option>
                        <option value="zip">ZIP Archive</option>
                      </select>
                    </div>
                  </div>
                  <div className="mt-4 space-y-2">
                    <label className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Download URL (Optional - can be added later)</label>
                    <input
                      type="url"
                      placeholder="https://teacher.co.ke/wp-content/uploads/..."
                      className="w-full bg-card border border-border rounded-lg px-3 py-2 focus:ring-2 focus:ring-indigo-500 outline-none"
                      value={file.url}
                      onChange={(e) => updateFile(file.id, { url: e.target.value })}
                    />
                  </div>
                </div>
                );
              })}

              {data.files.length === 0 && (
                <div className="text-center py-8 px-4 border-2 border-dashed border-border rounded-2xl space-y-4">
                  <p className="text-sm text-muted-foreground">No files added yet. Upload files in bulk (supports large PDFs &amp; background resume) or add a link manually.</p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <label className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-muted hover:bg-muted-hover text-foreground border border-border rounded-xl text-xs font-bold transition-all cursor-pointer">
                      {isUploadingFiles ? <Loader2 className="w-4 h-4 animate-spin text-info" /> : <FilePlus className="w-4 h-4" />}
                      {isUploadingFiles ? `Uploading (${uploadBatch.overallPct}%)...` : 'Bulk Add Files'}
                      <input
                        type="file"
                        multiple
                        className="hidden"
                        onChange={handleBulkUpload}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={addFile}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-info/10 text-info rounded-xl text-xs font-bold hover:bg-info/20 transition-all"
                    >
                      <FilePlus className="w-4 h-4" /> Add File Entry
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Published Link Database & Verified Related Links */}
          <div className="p-5 bg-background rounded-2xl border border-border space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                  <Link2 className="w-4 h-4 text-info" />
                  Published Link Database &amp; Related Resources
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Only real, indexed WordPress URLs ({catalog.length} cataloged) are inserted—preventing broken or guessed related links.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSyncCatalogFromWp}
                  disabled={isSyncingCatalog || !selectedSite}
                  className="px-3 py-1.5 text-xs font-bold bg-info/10 text-info hover:bg-info/20 rounded-xl flex items-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  {isSyncingCatalog ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  Sync Live WP Links
                </button>
                <button
                  type="button"
                  onClick={() => setShowCatalogBrowser((v) => !v)}
                  className="px-3 py-1.5 text-xs font-semibold bg-muted hover:bg-muted-hover text-foreground rounded-xl border border-border transition-colors"
                >
                  {showCatalogBrowser ? "Hide Database" : `Browse All (${catalog.length})`}
                </button>
              </div>
            </div>

            {catalogStatusMsg && (
              <div className="px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 font-medium">
                {catalogStatusMsg}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-4 text-xs">
              <label className="inline-flex items-center gap-2 font-semibold text-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoAddRelatedLinks}
                  onChange={(e) => setAutoAddRelatedLinks(e.target.checked)}
                  className="w-4 h-4 rounded accent-primary"
                />
                Auto-add verified related links
              </label>

              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground font-medium">Layout:</span>
                <select
                  value={linkStyle}
                  onChange={(e) => setLinkStyle(e.target.value as RelatedLinksOrganizationStyle)}
                  className="bg-card border border-border rounded-lg px-2.5 py-1 text-xs text-foreground"
                >
                  <option value="grouped">Grouped by Category</option>
                  <option value="list">Clean List</option>
                  <option value="grid">Card Grid</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground font-medium">Max:</span>
                <select
                  value={maxRelatedLinks}
                  onChange={(e) => setMaxRelatedLinks(Number(e.target.value))}
                  className="bg-card border border-border rounded-lg px-2 py-1 text-xs text-foreground tabular-nums"
                >
                  <option value={3}>3 links</option>
                  <option value={4}>4 links</option>
                  <option value={6}>6 links</option>
                  <option value={8}>8 links</option>
                </select>
              </div>

              {useManualLinkSelection && (
                <button
                  type="button"
                  onClick={() => {
                    setUseManualLinkSelection(false);
                    setCustomSelectedUrls([]);
                  }}
                  className="text-info hover:underline font-semibold"
                >
                  Reset to Smart Suggestions
                </button>
              )}
            </div>

            {/* Active / Suggested Related Links Preview */}
            {autoAddRelatedLinks && (
              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  {useManualLinkSelection
                    ? `Selected Links for This Post (${activeRelatedLinks.length})`
                    : `Smart Suggested Links (${activeRelatedLinks.length})`}
                </div>
                {activeRelatedLinks.length === 0 ? (
                  <div className="p-3 rounded-xl border border-dashed border-border text-xs text-muted-foreground">
                    No live published links indexed for {selectedSite?.name || "this site"} yet. Click <strong>Sync Live WP Links</strong> above to index existing Posts, Pages, and Notes—or generate safely without invented URLs.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {activeRelatedLinks.map((entry) => (
                      <div
                        key={entry.id}
                        className="p-2.5 rounded-xl bg-card border border-border flex items-start justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-semibold text-foreground truncate">{entry.title}</div>
                          <div className="text-[10px] text-info truncate font-mono">{entry.url}</div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                            <span className="uppercase font-semibold">{entry.postType}</span>
                            {entry.categories[0] && <span>· {entry.categories[0]}</span>}
                            <span>· {new Date(entry.publishedAt).toLocaleDateString()}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => toggleManualLink(entry.url)}
                          className="text-[10px] text-muted-foreground hover:text-destructive px-1.5 py-0.5 rounded border border-border shrink-0"
                          title="Remove from related links"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Expandable Organized Link Database Browser (Category / Tag / Date) */}
            {showCatalogBrowser && (
              <div className="pt-3 border-t border-border space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                  <div className="relative lg:col-span-2">
                    <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
                    <input
                      type="text"
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                      placeholder="Filter by title, URL, grade..."
                      className="w-full pl-8 pr-3 py-1.5 text-xs bg-card border border-border rounded-lg text-foreground outline-none"
                    />
                  </div>
                  <select
                    value={catalogSiteScope}
                    onChange={(e) => setCatalogSiteScope(e.target.value as "selected" | "all")}
                    className="bg-card border border-border rounded-lg px-2.5 py-1.5 text-xs text-foreground"
                  >
                    <option value="selected">Site: {selectedSite?.name || "Selected"}</option>
                    <option value="all">All Synced Sites</option>
                  </select>
                  <select
                    value={catalogCategoryFilter}
                    onChange={(e) => setCatalogCategoryFilter(e.target.value)}
                    className="bg-card border border-border rounded-lg px-2.5 py-1.5 text-xs text-foreground"
                  >
                    <option value="all">All Categories</option>
                    {catalogFacets.categories.map((cat) => (
                      <option key={cat} value={cat}>{cat}</option>
                    ))}
                  </select>
                  <div className="flex gap-2">
                    <select
                      value={catalogTagFilter}
                      onChange={(e) => setCatalogTagFilter(e.target.value)}
                      className="flex-1 bg-card border border-border rounded-lg px-2 py-1.5 text-xs text-foreground"
                    >
                      <option value="all">All Tags</option>
                      {catalogFacets.tags.map((tag) => (
                        <option key={tag} value={tag}>{tag}</option>
                      ))}
                    </select>
                    <select
                      value={catalogDateFilter}
                      onChange={(e) => setCatalogDateFilter(e.target.value as "all" | "30d" | "90d")}
                      className="bg-card border border-border rounded-lg px-2 py-1.5 text-xs text-foreground"
                    >
                      <option value="all">Any Date</option>
                      <option value="30d">30 Days</option>
                      <option value="90d">90 Days</option>
                    </select>
                  </div>
                </div>

                <div className="max-h-56 overflow-y-auto border border-border rounded-xl bg-card divide-y divide-border">
                  {filteredCatalogEntries.length === 0 ? (
                    <div className="p-4 text-center text-xs text-muted-foreground">
                      No indexed links match these filters.
                    </div>
                  ) : (
                    filteredCatalogEntries.slice(0, 60).map((entry) => {
                      const isIncluded = activeRelatedLinks.some((a) => a.url === entry.url);
                      return (
                        <label
                          key={entry.id}
                          className="flex items-start gap-2.5 p-2.5 text-xs cursor-pointer hover:bg-muted/40"
                        >
                          <input
                            type="checkbox"
                            checked={isIncluded}
                            onChange={() => toggleManualLink(entry.url)}
                            className="mt-0.5 w-3.5 h-3.5 accent-primary"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-foreground truncate">{entry.title}</div>
                            <div className="text-[10px] text-info truncate font-mono">{entry.url}</div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground mt-0.5">
                              <span>{entry.siteHost}</span>
                              <span>·</span>
                              <span className="uppercase">{entry.postType}</span>
                              {entry.categories.slice(0, 2).map((c) => (
                                <span key={c} className="px-1.5 py-0.2 bg-muted rounded">{c}</span>
                              ))}
                              <span className="inline-flex items-center gap-0.5">
                                <Calendar className="w-2.5 h-2.5" />
                                {new Date(entry.publishedAt).toLocaleDateString()}
                              </span>
                            </div>
                          </div>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Community Social Links Preview Card */}
          <div className="p-4 rounded-2xl bg-muted/25 border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-2 text-xs font-bold text-foreground">
                <Share2 className="w-4 h-4 text-emerald-500 shrink-0" />
                <span>
                  Community CTA Links for {selectedSite?.name || "Resource Pages"}
                </span>
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">
                  {activeSocialItems.length} Active
                </span>
              </div>
              {activeSocialItems.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {activeSocialItems.map((item) => (
                    <span
                      key={item.key}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold"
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
              ) : (
                <p className="text-xs text-muted-foreground">
                  No community social URLs configured yet. Outdated Telegram blocks are omitted cleanly.
                </p>
              )}
            </div>
            {onOpenSocialSettings && (
              <button
                type="button"
                onClick={onOpenSocialSettings}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-card border border-border hover:bg-muted text-xs font-bold text-foreground shrink-0 self-start sm:self-center transition-colors"
              >
                <SettingsIcon className="w-3.5 h-3.5 text-info" />
                Configure Social Links
              </button>
            )}
          </div>

          {/* Generation Scope & Strategy Panel */}
          <div className="p-5 bg-background rounded-2xl border border-border space-y-4">
            <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
              <SettingsIcon className="w-4 h-4 text-info" />
              Generation Scope &amp; Publishing Strategy
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="space-y-2">
                <label className="font-bold text-muted-foreground uppercase tracking-wider block">File Scope</label>
                <div className="flex items-center gap-4">
                  <label className="inline-flex items-center gap-2 font-semibold text-foreground cursor-pointer">
                    <input
                      type="radio"
                      name="fileScope"
                      checked={fileScope === "all"}
                      onChange={() => setFileScope("all")}
                      className="accent-info"
                    />
                    All Files ({data.files.length})
                  </label>
                  <label className="inline-flex items-center gap-2 font-semibold text-foreground cursor-pointer">
                    <input
                      type="radio"
                      name="fileScope"
                      checked={fileScope === "selected"}
                      onChange={() => setFileScope("selected")}
                      className="accent-info"
                    />
                    Selected Files Only ({selectedFileIds.length})
                  </label>
                </div>
              </div>

              <div className="space-y-2">
                <label className="font-bold text-muted-foreground uppercase tracking-wider block">Publishing Strategy</label>
                <select
                  value={generationMode}
                  onChange={(e) => setGenerationMode(e.target.value as any)}
                  className="w-full bg-card border border-border rounded-xl px-3 py-2.5 text-xs font-semibold text-foreground focus:ring-2 focus:ring-info/30 outline-none"
                >
                  <option value="single_hub">Single Master Hub Post / Page (All files compiled)</option>
                  <option value="grouped_by_subject">Grouped by Subject Pages (Batch separate pages per subject)</option>
                  <option value="individual_files">Individual Posts per File (Batch separate page per file)</option>
                </select>
              </div>
            </div>
          </div>

          {error && (
            <div className="p-4 bg-destructive/10 border border-destructive/20 rounded-xl flex items-center gap-3 text-destructive">
              <AlertCircle className="w-5 h-5" />
              <p className="text-sm font-medium">{error}</p>
            </div>
          )}

          <div className="pt-6 border-t border-border">
            <button
              onClick={handleGenerate}
              disabled={loading}
              className="w-full bg-info text-white py-4 rounded-2xl font-bold text-lg flex items-center justify-center gap-3 hover:bg-info/90 disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-lg shadow-primary/20"
            >
              {loading ? (
                <>
                  <Loader2 className="w-6 h-6 animate-spin" />
                  Generating SEO Resource Page...
                </>
              ) : (
                <>
                  <Sparkles className="w-6 h-6" />
                  Generate Resource Page
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Recent Resources Section */}
      <div className="mt-12 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h3 className="text-xl font-bold text-foreground flex items-center gap-2">
            <History className="w-5 h-5 text-muted-foreground" /> Recent Resources
            <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
              {resourceDrafts.length}
            </span>
          </h3>

          <div className="flex flex-wrap items-center gap-2">
            {(draftsNeedingSocialRefresh.length > 0 || selectedResourceDraftIds.length > 0) && (
              <button
                type="button"
                onClick={handleBulkRefreshSocialLinks}
                disabled={isRefreshingSocial}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs font-bold transition-colors disabled:opacity-50"
                title="Replace outdated Telegram/social links across saved Resource Hub drafts with your configured Community Links"
              >
                {isRefreshingSocial ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                {selectedResourceDraftIds.length > 0
                  ? `Update Social Links (${selectedResourceDraftIds.length} selected)`
                  : `Replace Outdated Social Links (${draftsNeedingSocialRefresh.length})`}
              </button>
            )}

            <button
              type="button"
              onClick={openMasterCompiler}
              disabled={selectedResourceDraftIds.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-bold transition-colors disabled:opacity-40 disabled:cursor-not-allowed shadow-sm"
              title="Select subject pages below to compile one All-Subjects Master Roundup page"
            >
              <Layers className="w-3.5 h-3.5" />
              Compile All-Subjects Page ({selectedResourceDraftIds.length})
            </button>
          </div>
        </div>

        {socialRefreshBanner && (
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs font-medium text-emerald-800 dark:text-emerald-200 flex items-center justify-between gap-3">
            <span>{socialRefreshBanner}</span>
            <button type="button" onClick={() => setSocialRefreshBanner(null)} className="p-1 hover:opacity-70">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Filter & Multi-Select Bar */}
        {resourceDrafts.length > 0 && (
          <div className="p-3 rounded-2xl bg-card border border-border flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
              <div className="relative flex-1 min-w-[180px] max-w-sm">
                <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={recentSearch}
                  onChange={(e) => setRecentSearch(e.target.value)}
                  placeholder="Filter by grade, year, subject (e.g. 2027 Grade 11)..."
                  className="w-full pl-8 pr-3 py-1.5 bg-background border border-border rounded-xl text-xs outline-none"
                />
              </div>
              <select
                value={recentSiteFilter}
                onChange={(e) => setRecentSiteFilter(e.target.value)}
                className="bg-background border border-border rounded-xl px-2.5 py-1.5 text-xs text-foreground outline-none"
              >
                <option value="all">All Sites</option>
                {settings.sites.map((s) => (
                  <option key={s.id} value={s.id}>{s.name || s.wpUrl}</option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  const visibleIds = filteredResourceDrafts.map((d) => d.id);
                  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedResourceDraftIds.includes(id));
                  if (allSelected) {
                    setSelectedResourceDraftIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
                  } else {
                    setSelectedResourceDraftIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
                  }
                }}
                className="px-2.5 py-1 rounded-lg bg-muted hover:bg-muted-hover text-foreground font-semibold"
              >
                {filteredResourceDrafts.length > 0 && filteredResourceDrafts.every((d) => selectedResourceDraftIds.includes(d.id))
                  ? "Unselect Matching"
                  : `Select Matching (${filteredResourceDrafts.length})`}
              </button>
              {selectedResourceDraftIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedResourceDraftIds([]);
                    setShowMasterCompiler(false);
                  }}
                  className="px-2.5 py-1 rounded-lg text-muted-foreground hover:text-foreground font-semibold"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        )}

        {/* Compile All-Subjects Master Roundup Panel */}
        {showMasterCompiler && selectedMasterDrafts.length > 0 && (
          <div className="p-5 sm:p-6 rounded-2xl bg-card border-2 border-primary/40 shadow-lg space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-base font-bold text-foreground flex items-center gap-2">
                  <Layers className="w-4 h-4 text-primary" />
                  Compile All-Subjects Master Hub ({masterSummary.subjectCount} Subjects &middot; {masterSummary.totalFiles} Files)
                </h4>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Combine selected subject resource drafts into one unified master directory page with your configured Community Social Links.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowMasterCompiler(false)}
                className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2 space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Master Page Title</label>
                <input
                  type="text"
                  value={masterTitle}
                  onChange={(e) => setMasterTitle(e.target.value)}
                  placeholder="2027 Grade 11 Notes – All Subjects"
                  className="w-full px-3.5 py-2.5 bg-background border border-border rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-primary/30"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Target WordPress Site</label>
                <select
                  value={masterSiteId}
                  onChange={(e) => setMasterSiteId(e.target.value)}
                  className="w-full px-3 py-2.5 bg-background border border-border rounded-xl text-sm outline-none"
                >
                  {settings.sites.map((site) => (
                    <option key={site.id} value={site.id}>
                      {formatWpSiteOptionLabel(site, settings.sites)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              {(
                [
                  {
                    id: "pages_grid" as const,
                    title: "Subject Page Links Grid",
                    desc: "Cards linking out to each subject's individual download page.",
                    icon: LayoutGrid,
                  },
                  {
                    id: "files_table" as const,
                    title: "All-Files Master Table",
                    desc: "One direct-download table listing all uploaded subject files.",
                    icon: TableIcon,
                  },
                  {
                    id: "combined" as const,
                    title: "Combined (Grid + All Files)",
                    desc: "Subject directory cards plus the complete direct-download table.",
                    icon: Layers,
                  },
                ]
              ).map((optCard) => {
                const Icon = optCard.icon;
                const active = masterLayoutMode === optCard.id;
                return (
                  <button
                    key={optCard.id}
                    type="button"
                    onClick={() => setMasterLayoutMode(optCard.id)}
                    className={`p-3.5 rounded-xl border text-left transition-all ${
                      active
                        ? "border-primary bg-primary/10 ring-1 ring-primary/30"
                        : "border-border bg-background hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-xs text-foreground mb-1">
                      <Icon className={`w-4 h-4 ${active ? "text-primary" : "text-muted-foreground"}`} />
                      {optCard.title}
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-relaxed">{optCard.desc}</p>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-border">
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-bold text-muted-foreground uppercase tracking-wider">Publish As:</span>
                  <div className="inline-flex rounded-xl bg-muted p-1">
                    {(["page", "post"] as const).map((pt) => (
                      <button
                        key={pt}
                        type="button"
                        onClick={() => setMasterPostType(pt)}
                        className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                          masterPostType === pt
                            ? "bg-card text-foreground shadow-sm"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        WordPress {pt === "page" ? "Page" : "Post"}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={masterUseAiIntro}
                    onChange={(e) => setMasterUseAiIntro(e.target.checked)}
                    className="w-3.5 h-3.5 accent-primary"
                  />
                  Generate custom AI intro (uses minimal tokens)
                </label>
              </div>

              <button
                type="button"
                onClick={handleCompileMasterHub}
                disabled={isCompilingMaster || masterEntries.length === 0}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-bold transition-all disabled:opacity-50 shadow-md"
              >
                {isCompilingMaster ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Compiling Master Hub...
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" /> Compile &amp; Open in Editor
                  </>
                )}
              </button>
            </div>

            {masterSummary.unpublishedCount > 0 && masterLayoutMode !== "files_table" && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-200">
                <strong>Note:</strong> {masterSummary.unpublishedCount} of {masterSummary.subjectCount} selected subject draft{masterSummary.unpublishedCount === 1 ? " is" : "s are"} not published to WordPress yet ({masterSummary.publishedCount} live link{masterSummary.publishedCount === 1 ? "" : "s"} found). Unpublished cards display a clean <em>&ldquo;Draft Page&rdquo;</em> badge without broken links, and any uploaded files still have live download buttons in <strong>Combined</strong> or <strong>All-Files Table</strong> mode.
              </div>
            )}
          </div>
        )}

        {resourceDrafts.length === 0 ? (
          <div className="text-center py-16 bg-card rounded-2xl border border-border border-dashed">
            <FileText className="w-12 h-12 text-muted-foreground mx-auto mb-3" />
            <p className="text-muted-foreground font-medium">
              You haven't generated any resources yet.
            </p>
          </div>
        ) : filteredResourceDrafts.length === 0 ? (
          <div className="text-center py-12 bg-card rounded-2xl border border-border border-dashed">
            <p className="text-muted-foreground text-sm font-medium">
              No resource drafts match your current filter.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {filteredResourceDrafts.map((draft) => {
              const activeVersion = (draft.versions || []).find(v => v.id === draft.activeVersionId) || (draft.versions || [])[0];
              if (!activeVersion) return null;
              
              const publishedSites = (draft.versions || [])
                .filter(v => v && v.status === "published" && v.targetSiteId)
                .map(v => {
                  const site = settings.sites.find(s => s.id === v.targetSiteId);
                  return site?.name || site?.wpUrl.replace(/^https?:\/\//, '').replace(/\/$/, '') || "Unknown Site";
                });
              const uniquePublishedSites = Array.from(new Set(publishedSites));

              const downloadUrlsSet = new Set(
                (activeVersion.resourceData?.files || [])
                  .map((f) => f.url)
                  .filter(Boolean)
              );
              const linkAudit = detectUnverifiedRelatedLinks({
                html: activeVersion.content || "",
                verifiedUrls: verifiedUrlSet,
                downloadUrls: downloadUrlsSet,
              });
              const draftSite = settings.sites.find(
                (s) => s.id === (activeVersion.targetSiteId || draft.targetSiteId || selectedSiteId)
              );
              const draftEffectiveSocial = resolveEffectiveSocialLinks(settings, draftSite);
              const needsSocialUpdate = hasOutdatedSocialLinks(
                activeVersion.content || "",
                draftEffectiveSocial,
                draftSite?.name || activeVersion.siteName || undefined
              );
              const isSelected = selectedResourceDraftIds.includes(draft.id);
              const isWpPage = draft.notesDestination?.type === "pages";

              return (
                <div
                  key={draft.id}
                  data-draft-id={draft.id}
                  className={`bg-card rounded-2xl shadow-sm border p-5 sm:p-6 flex items-center justify-between hover:border-info/40 transition-all cursor-pointer group ${
                    isSelected
                      ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                      : lastEditedDraftId === draft.id
                        ? "border-primary ring-2 ring-primary/30"
                        : "border-border"
                  }`}
                  onClick={() => onEdit(draft)}
                >
                  <div className="flex items-start gap-3.5 flex-1 min-w-0 pr-4">
                    <label
                      className="pt-1 shrink-0 cursor-pointer"
                      onClick={(e) => e.stopPropagation()}
                      title="Select for All-Subjects Master Hub compilation or bulk social update"
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelectResourceDraft(draft.id)}
                        className="w-4 h-4 rounded accent-primary cursor-pointer"
                      />
                    </label>
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5 mb-2">
                        {lastEditedDraftId === draft.id && (
                          <span className="flex items-center gap-1 text-[10px] font-bold text-primary bg-primary/10 px-2 py-0.5 rounded uppercase tracking-wider border border-primary/25">
                            Last opened
                          </span>
                        )}
                        {((activeVersion as any)?.status || (draft as any)?.status || "draft") === "published" ? (
                          <span className="flex items-center gap-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 px-2 py-0.5 rounded uppercase tracking-wider">
                            <CheckCircle className="w-3 h-3" /> Published
                          </span>
                        ) : ((activeVersion as any)?.status || (draft as any)?.status || "draft") === "scheduled" ? (
                          <span className="flex items-center gap-1 text-[10px] font-bold text-info bg-info/20 px-2 py-0.5 rounded uppercase tracking-wider">
                            <Clock className="w-3 h-3" /> Scheduled
                          </span>
                        ) : (
                          <span className="flex items-center gap-1 text-[10px] font-bold text-warning bg-warning/10 px-2 py-0.5 rounded uppercase tracking-wider">
                            <Clock className="w-3 h-3" /> Draft
                          </span>
                        )}

                        {isWpPage && (
                          <span className="text-[10px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-500/15 px-2 py-0.5 rounded uppercase tracking-wider">
                            WP Page
                          </span>
                        )}

                        {activeVersion.resourceData?.masterHubMeta && (
                          <span className="text-[10px] font-bold text-primary bg-primary/15 px-2 py-0.5 rounded uppercase tracking-wider">
                            Master Hub
                          </span>
                        )}
                        
                        {uniquePublishedSites.length > 0 ? (
                          uniquePublishedSites.map((siteName, idx) => (
                            <span key={idx} className="flex items-center gap-1 text-[10px] font-bold text-muted-foreground bg-muted px-2 py-0.5 rounded uppercase tracking-wider border border-border">
                              <Globe className="w-3 h-3" /> {siteName}
                            </span>
                          ))
                        ) : activeVersion.targetSiteId && (
                          <span className="flex items-center gap-1 text-[10px] font-bold text-muted-foreground bg-muted px-2 py-0.5 rounded uppercase tracking-wider border border-border">
                            <Globe className="w-3 h-3" /> {settings.sites.find(s => s.id === activeVersion.targetSiteId)?.name || settings.sites.find(s => s.id === activeVersion.targetSiteId)?.wpUrl.replace(/^https?:\/\//, '').replace(/\/$/, '') || "Unknown Site"}
                          </span>
                        )}

                        <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                          {new Date(activeVersion.createdAt).toLocaleDateString()}
                        </span>
                        {activeVersion.scheduledAt && (
                          <span className="text-[10px] font-bold text-info uppercase tracking-wider">
                            📅 {new Date(activeVersion.scheduledAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
                          </span>
                        )}
                        <span className="text-[10px] font-bold text-muted-foreground uppercase">
                          {(draft.versions || []).length} {(draft.versions || []).length === 1 ? 'Version' : 'Versions'}
                        </span>
                        {needsSocialUpdate && (
                          <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-500/15 px-2 py-0.5 rounded border border-amber-500/25">
                            Social Links Update Ready
                          </span>
                        )}
                        {linkAudit.suspiciousLinks.length > 0 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAutoRepairDraftLinks(draft);
                            }}
                            disabled={fixingDraftId === draft.id}
                            className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-500/15 hover:bg-amber-500/25 px-2 py-0.5 rounded border border-amber-500/30 transition-colors"
                            title="Replace unverified/broken related links with verified live WordPress URLs"
                          >
                            {fixingDraftId === draft.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Wrench className="w-3 h-3" />
                            )}
                            Auto-Fix {linkAudit.suspiciousLinks.length} Link{linkAudit.suspiciousLinks.length === 1 ? "" : "s"}
                          </button>
                        )}
                      </div>
                      <h4 className="text-lg font-bold text-foreground mb-1 group-hover:text-info transition-colors break-words">
                        {activeVersion.title}
                      </h4>
                      <p className="text-sm text-muted-foreground line-clamp-2 leading-relaxed">
                        {activeVersion.excerpt}
                      </p>
                    </div>
                  </div>

                  <div className="flex-shrink-0 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity flex items-center gap-2">
                    {confirmDeleteId === draft.id ? (
                      <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={async (e) => {
                            e.stopPropagation();
                            const confirmed = await requirePinConfirmation({
                              actionLabel: `Delete resource draft "${activeVersion.title}"`,
                              category: "delete",
                            });
                            if (!confirmed) {
                              setConfirmDeleteId(null);
                              return;
                            }
                            try {
                              const newDrafts = drafts.filter(d => d.id !== draft.id);
                              setDrafts(newDrafts);
                              if (auth.currentUser) {
                                saveDraftsLocally(auth.currentUser.uid, newDrafts);
                              }
                              await deleteDoc(doc(db, "drafts", draft.id));
                            } catch (err) {
                              console.error("Failed to delete resource draft", err);
                            } finally {
                              setConfirmDeleteId(null);
                            }
                          }}
                          className="px-3 py-2 rounded-xl bg-destructive text-white hover:bg-destructive/90 text-xs font-bold transition-colors"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteId(null);
                          }}
                          className="px-3 py-2 rounded-xl bg-muted text-muted-foreground hover:text-foreground text-xs font-bold transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(draft.id);
                        }}
                        className="w-10 h-10 rounded-full bg-destructive/10 flex items-center justify-center text-destructive hover:bg-destructive hover:text-white transition-colors"
                        title="Delete Draft"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                    <div className="w-10 h-10 rounded-full bg-info/10 flex items-center justify-center text-info">
                      <ArrowRight className="w-5 h-5" />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default ResourceGenerator;
