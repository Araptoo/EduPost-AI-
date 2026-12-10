import { useState, useMemo } from "react";
import { 
  Sparkles, 
  Loader2, 
  Link as LinkIcon, 
  Search, 
  Check, 
  Layers, 
  Plus, 
  Compass, 
  List, 
  Layout, 
  CheckCircle,
  FileText,
  Bookmark,
  RefreshCw,
  Wrench,
  Calendar
} from "lucide-react";
import { generateInternalLinkSuggestions, generateAutomaticInterlinkSuggestions } from "../lib/gemini";
import { ArticleDraft, ApiOptimizationSettings, PublishedCatalogEntry, WPSite } from "../types";
import {
  buildOrganizedRelatedLinksHtml,
  detectUnverifiedRelatedLinks,
  findSmartRelatedCatalogLinks,
  isLivePublishedPermalink,
  normalizeCatalogHost,
  replaceOrInjectRelatedLinksHtml,
} from "../lib/publishedCatalog";

export default function InternalLinker({ 
  article, 
  allDrafts, 
  onInsertLink,
  onUpdateContent,
  optimization,
  publishedCatalog = [],
  targetSite,
  onSyncCatalog,
  isSyncingCatalog = false,
  downloadUrls = [],
}: { 
  article: { title: string; content: string }; 
  allDrafts: ArticleDraft[]; 
  onInsertLink: (text: string, url: string) => void;
  onUpdateContent?: (newContent: string) => void;
  optimization?: ApiOptimizationSettings;
  publishedCatalog?: PublishedCatalogEntry[];
  targetSite?: WPSite;
  onSyncCatalog?: () => Promise<void> | void;
  isSyncingCatalog?: boolean;
  downloadUrls?: string[];
}) {
  // Navigation tabs
  const [activeTab, setActiveTab] = useState<"inline" | "bundler">("bundler");

  // State for single/inline suggestions
  const [inlineSuggestions, setInlineSuggestions] = useState<any[]>([]);
  const [isGeneratingInline, setIsGeneratingInline] = useState(false);

  // States for Interlink Bundler
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [tagFilter, setTagFilter] = useState("all");
  const [sortMode, setSortMode] = useState<"site_date" | "newest" | "title">("site_date");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bundleHeader, setBundleHeader] = useState("Recommended Reading");
  const [bundleStyle, setBundleStyle] = useState<"list" | "callout" | "grid">("callout");
  const [bundlePosition, setBundlePosition] = useState<"end" | "middle" | "specific">("end");
  const [targetParagraph, setTargetParagraph] = useState(1);
  const [isRecommending, setIsRecommending] = useState(false);
  const [insertSuccess, setInsertSuccess] = useState(false);

  const targetSiteHost = useMemo(
    () => normalizeCatalogHost(targetSite?.wpUrl),
    [targetSite?.wpUrl]
  );

  // Merge verified PublishedCatalog entries with live/local drafts
  const availableItems = useMemo(() => {
    const normalizeUrlKey = (u: string) =>
      u.trim().toLowerCase().replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/+$/, "");

    const byUrl = new Map<string, {
      id: string;
      title: string;
      url: string;
      type: string;
      status: string;
      isVerifiedLive: boolean;
      categories: string[];
      tags: string[];
      seoKeywords: string[];
      siteHost: string;
      publishedAt: number;
      grade?: string | null;
    }>();
    const seenIds = new Set<string>();

    for (const c of publishedCatalog) {
      if (!isLivePublishedPermalink(c.url)) continue;
      if (c.title.trim() === article.title.trim()) continue;
      const normUrl = normalizeUrlKey(c.url);
      if (!normUrl || byUrl.has(normUrl) || seenIds.has(c.id)) continue;
      seenIds.add(c.id);
      byUrl.set(normUrl, {
        id: c.id,
        title: c.title,
        url: c.url,
        type: c.postType === "doc" ? "notes" : c.postType === "page" ? "page" : "resource",
        status: "published",
        isVerifiedLive: true,
        categories: c.categories || [],
        tags: c.tags || [],
        seoKeywords: [...(c.categories || []), ...(c.tags || [])],
        siteHost: c.siteHost,
        publishedAt: c.publishedAt || c.updatedAt || 0,
        grade: c.grade || null,
      });
    }

    for (const d of allDrafts) {
      const activeVersion = (d.versions || []).find(v => v.id === d.activeVersionId) || (d.versions || [])[0];
      const title = activeVersion?.title || "Untitled Draft";
      if (!title || title === "Untitled" || title === article.title) continue;

      const rawPubUrl = activeVersion?.publishedUrl || d.publishedUrl || "";
      const hasLiveUrl = isLivePublishedPermalink(rawPubUrl);
      const fallbackUrl = `/articles/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "")}`;
      const url = hasLiveUrl ? rawPubUrl : fallbackUrl;
      const normUrl = normalizeUrlKey(url);
      if (!normUrl || byUrl.has(normUrl)) continue;
      const itemId = seenIds.has(d.id) ? `draft_${d.id}` : d.id;
      if (seenIds.has(itemId)) continue;
      seenIds.add(itemId);

      byUrl.set(normUrl, {
        id: itemId,
        title,
        url,
        type: d.type || "article",
        status: activeVersion?.status || "draft",
        isVerifiedLive: hasLiveUrl,
        categories: activeVersion?.categories || [],
        tags: activeVersion?.tags || [],
        seoKeywords: activeVersion?.seoKeywords || [],
        siteHost: normalizeCatalogHost(rawPubUrl),
        publishedAt: activeVersion?.createdAt || d.createdAt || 0,
        grade: d.notesHierarchy?.grade || activeVersion?.resourceData?.grade || null,
      });
    }

    return Array.from(byUrl.values());
  }, [publishedCatalog, allDrafts, article.title]);

  const verifiedUrlSet = useMemo(
    () => new Set(availableItems.filter((i) => i.isVerifiedLive).map((i) => i.url)),
    [availableItems]
  );

  const linkAudit = useMemo(
    () =>
      detectUnverifiedRelatedLinks({
        html: article.content || "",
        verifiedUrls: verifiedUrlSet,
        downloadUrls: new Set(downloadUrls || []),
      }),
    [article.content, verifiedUrlSet, downloadUrls]
  );

  const facetOptions = useMemo(() => {
    const cats = new Set<string>();
    const tags = new Set<string>();
    for (const item of availableItems) {
      for (const c of item.categories) cats.add(c);
      for (const t of item.tags) tags.add(t);
    }
    return {
      categories: Array.from(cats).sort(),
      tags: Array.from(tags).sort(),
    };
  }, [availableItems]);

  // Compute Word & Paragraph density for placing inbetween
  const textSlices = useMemo(() => {
    const text = article.content || "";
    const isHtml = text.includes("</p>");
    const splits = isHtml ? text.split("</p>") : text.split(/\n\s*\n/);
    const validParagraphs = splits.filter(p => p.trim().length > 5);
    
    return {
      isHtml,
      paragraphsCount: validParagraphs.length,
      paragraphs: validParagraphs
    };
  }, [article.content]);

  // Filter & organize available articles by Category, Tag, Site, and Published Date
  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return availableItems
      .filter((item) => {
        if (categoryFilter !== "all" && !item.categories.includes(categoryFilter)) return false;
        if (tagFilter !== "all" && !item.tags.includes(tagFilter)) return false;
        if (query) {
          const hay = `${item.title} ${item.type} ${item.url} ${item.categories.join(" ")} ${item.seoKeywords.join(" ")}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortMode === "title") {
          return a.title.localeCompare(b.title);
        }
        if (sortMode === "site_date" && targetSiteHost) {
          const aMatch = a.siteHost === targetSiteHost ? 1 : 0;
          const bMatch = b.siteHost === targetSiteHost ? 1 : 0;
          if (aMatch !== bMatch) return bMatch - aMatch;
        }
        if (a.isVerifiedLive !== b.isVerifiedLive) {
          return a.isVerifiedLive ? -1 : 1;
        }
        return (b.publishedAt || 0) - (a.publishedAt || 0);
      });
  }, [availableItems, searchQuery, categoryFilter, tagFilter, sortMode, targetSiteHost]);

  const handleAutoRepairDeadLinks = () => {
    if (!onUpdateContent) return;
    const verifiedMatches = findSmartRelatedCatalogLinks({
      catalog: publishedCatalog,
      drafts: allDrafts,
      targetSiteHost,
      currentTitle: article.title,
      maxLinks: 4,
    });
    const replacementBlock =
      verifiedMatches.length > 0
        ? buildOrganizedRelatedLinksHtml({
            links: verifiedMatches,
            heading: bundleHeader.trim() || "Related Resources & Revision Guides",
            style: bundleStyle === "grid" ? "grid" : bundleStyle === "list" ? "list" : "grouped",
          })
        : "";
    const repaired = replaceOrInjectRelatedLinksHtml(article.content || "", replacementBlock);
    onUpdateContent(repaired);
    setInsertSuccess(true);
    setTimeout(() => setInsertSuccess(false), 3000);
  };

  // Toggle checklist
  const toggleItemSelection = (id: string) => {
    setSelectedIds(prev => 
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  // AI-powered Automatic Selection Suggestion
  const handleAutoRecommend = async () => {
    setIsRecommending(true);
    try {
      // Map candidates to prompt friendly format
      const prepList = availableItems.map(item => ({
        id: item.id,
        title: item.title,
        type: item.type
      }));

      const recommendedIds = await generateAutomaticInterlinkSuggestions(
        article,
        prepList,
        optimization
      );

      if (recommendedIds && recommendedIds.length > 0) {
        setSelectedIds(recommendedIds);
      } else {
        // Local heuristic fallback if AI returned empty Array
        const fallbackIds = availableItems.slice(0, 2).map(x => x.id);
        setSelectedIds(fallbackIds);
      }
    } catch (err) {
      console.error("AI bundle suggestions failed:", err);
      // Fallback
      setSelectedIds(availableItems.slice(0, 2).map(x => x.id));
    } finally {
      setIsRecommending(false);
    }
  };

  // Build the bundled links HTML element blocks based on chosen styles
  const generateBundleHtml = () => {
    const selectedArticles = availableItems.filter(item => selectedIds.includes(item.id));
    if (selectedArticles.length === 0) return "";

    const headerText = bundleHeader.trim() || "Recommended Reading";

    if (bundleStyle === "list") {
      return `
<div class="wp-block-interlinks-list my-8 p-5 border border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/30 rounded-2xl">
  <h4 class="text-base font-bold text-slate-900 dark:text-slate-150 mb-3">${headerText}</h4>
  <ul class="list-disc pl-5 mt-2 space-y-2 text-sm">
    ${selectedArticles.map(art => `<li><a href="${art.url}" class="text-blue-600 dark:text-blue-400 font-medium hover:underline">${art.title}</a></li>`).join("")}
  </ul>
</div>`.trim();
    }

    if (bundleStyle === "callout") {
      return `
<div class="wp-block-interlinks-callout border-l-4 border-blue-500 pl-4 py-3 my-8 bg-slate-50 dark:bg-slate-900/40 rounded-r-2xl">
  <div class="text-xs font-bold text-blue-500 uppercase tracking-widest mb-2">${headerText}</div>
  <div class="space-y-2 text-sm">
    ${selectedArticles.map(art => `
    <div class="flex items-start gap-1">
      <span class="text-blue-500">👉</span>
      <a href="${art.url}" class="font-semibold text-slate-800 dark:text-slate-200 hover:text-blue-600 hover:underline inline-block">${art.title}</a>
    </div>`).join("")}
  </div>
</div>`.trim();
    }

    if (bundleStyle === "grid") {
      return `
<div class="wp-block-interlinks-grid my-8 p-5 border border-slate-200 dark:border-slate-800 bg-slate-50/30 dark:bg-slate-900/20 rounded-2xl">
  <h4 class="text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest mb-4">${headerText}</h4>
  <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
    ${selectedArticles.map(art => `
    <a href="${art.url}" class="block p-4 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-950/60 hover:border-blue-500 hover:shadow-sm transition-all group">
      <span class="text-xs font-bold text-blue-500 flex items-center gap-1">
        ${art.type === "resource" ? "Resource Hub" : "Read Article"} <span>&rarr;</span>
      </span>
      <span class="block text-sm font-medium text-slate-800 dark:text-slate-200 mt-1.5 group-hover:text-blue-600">${art.title}</span>
    </a>`).join("")}
  </div>
</div>`.trim();
    }

    return "";
  };

  // Perform placement math and write to active version's state
  const handleInsertBundle = () => {
    if (selectedIds.length === 0 || !onUpdateContent) return;

    const bundleHtml = generateBundleHtml();
    if (!bundleHtml) return;

    let originalContent = article.content || "";
    let updatedContent = "";

    if (bundlePosition === "end") {
      updatedContent = originalContent.trim() + "\n\n" + bundleHtml;
    } else {
      const isHtml = textSlices.isHtml;
      
      if (isHtml) {
        const paragraphs = originalContent.split("</p>");
        let targetIndex = bundlePosition === "middle" 
          ? Math.max(1, Math.floor(paragraphs.length / 2)) 
          : Math.min(targetParagraph, paragraphs.length - 1);

        // Adjust split point nicely
        const firstPart = paragraphs.slice(0, targetIndex).join("</p>") + "</p>";
        const secondPart = paragraphs.slice(targetIndex).join("</p>");
        updatedContent = `${firstPart}\n\n${bundleHtml}\n\n${secondPart}`;
      } else {
        // Plain text splitter (new line double space separators)
        const paragraphs = originalContent.split(/\n\s*\n/);
        let targetIndex = bundlePosition === "middle"
          ? Math.max(1, Math.floor(paragraphs.length / 2))
          : Math.min(targetParagraph, paragraphs.length - 1);

        const firstPart = paragraphs.slice(0, targetIndex).join("\n\n");
        const secondPart = paragraphs.slice(targetIndex).join("\n\n");
        updatedContent = `${firstPart}\n\n${bundleHtml}\n\n${secondPart}`;
      }
    }

    onUpdateContent(updatedContent);
    setInsertSuccess(true);
    setTimeout(() => setInsertSuccess(false), 3000);
  };

  // Inline suggestion generation wrapper (strictly using verified live URLs)
  const handleGenerateInline = async () => {
    setIsGeneratingInline(true);
    try {
      const liveArticles = availableItems
        .filter((i) => i.isVerifiedLive && (!targetSiteHost || !i.siteHost || i.siteHost === targetSiteHost))
        .slice(0, 60)
        .map((i) => ({ title: i.title, url: i.url }));
      
      const result = await generateInternalLinkSuggestions(article, liveArticles, optimization);
      setInlineSuggestions(result);
    } catch (err) {
      console.error("Failed to generate inline internal links:", err);
    } finally {
      setIsGeneratingInline(false);
    }
  };

  return (
    <div className="bg-card rounded-2xl shadow-sm border border-border overflow-hidden">
      {/* Tab select bar */}
      <div className="flex border-b border-border bg-muted/30">
        <button
          onClick={() => setActiveTab("bundler")}
          className={`flex-1 py-3 text-xs font-bold flex items-center justify-center gap-1.5 border-b-2 transition-all ${
            activeTab === "bundler" 
              ? "border-primary text-primary bg-card" 
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          Interlink Bundler
        </button>
        <button
          onClick={() => setActiveTab("inline")}
          className={`flex-1 py-3 text-xs font-bold flex items-center justify-center gap-1.5 border-b-2 transition-all ${
            activeTab === "inline" 
              ? "border-primary text-primary bg-card" 
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <LinkIcon className="w-3.5 h-3.5" />
          Inline Suggester
        </button>
      </div>

      <div className="p-5">
        {linkAudit.suspiciousLinks.length > 0 && onUpdateContent && (
          <div className="mb-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-bold text-amber-800 dark:text-amber-300">
                {linkAudit.suspiciousLinks.length} unverified or placeholder link{linkAudit.suspiciousLinks.length === 1 ? "" : "s"} detected
              </div>
              <button
                type="button"
                onClick={handleAutoRepairDeadLinks}
                className="px-2.5 py-1 text-[11px] font-bold bg-amber-600 hover:bg-amber-700 text-white rounded-lg inline-flex items-center gap-1 transition-colors shrink-0"
              >
                <Wrench className="w-3 h-3" />
                Auto-Repair Links
              </button>
            </div>
            <p className="text-[10px] text-amber-800/80 dark:text-amber-300/80 leading-snug">
              Replaces unverified or dead URLs (like "{linkAudit.suspiciousLinks[0]?.text.slice(0, 42)}...") with live indexed links from your catalog.
            </p>
          </div>
        )}

        {onSyncCatalog && (
          <div className="mb-3 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>
              Catalog: <strong className="text-foreground">{availableItems.filter((i) => i.isVerifiedLive).length}</strong> live URLs indexed
            </span>
            <button
              type="button"
              onClick={() => onSyncCatalog()}
              disabled={isSyncingCatalog || !targetSite}
              className="px-2.5 py-1 text-[11px] font-bold bg-info/10 text-info hover:bg-info/20 rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
            >
              {isSyncingCatalog ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
              Sync WP Links
            </button>
          </div>
        )}

        {/* TAB 1: INTERLINK BUNDLER (New Requested Feature) */}
        {activeTab === "bundler" && (
          <div className="space-y-4">
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Bundle related articles or resource hub pages together automatically or manually, then insert them inbetween paragraphs or at the end of the post.
            </p>

            {/* AI Automated Recommendation Pre-selector */}
            <div className="flex items-center gap-2">
              <button
                onClick={handleAutoRecommend}
                disabled={isRecommending || availableItems.length === 0}
                className="w-full relative overflow-hidden group flex items-center justify-center gap-2 px-4 py-2.5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white rounded-xl text-xs font-bold transition-all disabled:opacity-50"
              >
                {isRecommending ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Analyzing content match...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Auto-Select AI Recommended</span>
                  </>
                )}
              </button>
            </div>

            {/* Articles List Picker */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center text-xs font-bold text-foreground">
                <span className="flex items-center gap-1.5">
                  <Bookmark className="w-3.5 h-3.5 text-blue-500" />
                  Select Posts & Resource Pages ({selectedIds.length} chosen)
                </span>
                {selectedIds.length > 0 && (
                  <button 
                    onClick={() => setSelectedIds([])}
                    className="text-[10px] text-muted-foreground hover:text-red-500"
                  >
                    Clear All
                  </button>
                )}
              </div>

              {/* Search & Facet filter bars (Category / Tag / Date) */}
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
                <input
                  type="text"
                  placeholder="Search pages, grades, or articles..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full text-xs pl-8 pr-3 py-2 bg-background border border-border rounded-xl focus:ring-1 focus:ring-primary focus:border-primary outline-none"
                />
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="text-[11px] bg-background border border-border rounded-lg px-2 py-1 text-foreground outline-none"
                >
                  <option value="all">All Categories</option>
                  {facetOptions.categories.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                <select
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                  className="text-[11px] bg-background border border-border rounded-lg px-2 py-1 text-foreground outline-none"
                >
                  <option value="all">All Tags</option>
                  {facetOptions.tags.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
                <select
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as any)}
                  className="text-[11px] bg-background border border-border rounded-lg px-2 py-1 text-foreground outline-none"
                >
                  <option value="site_date">Site + Recent</option>
                  <option value="newest">Newest Date</option>
                  <option value="title">A–Z Title</option>
                </select>
              </div>

              {/* Selection scroll list */}
              <div className="border border-border rounded-xl bg-background overflow-hidden max-h-48 overflow-y-auto">
                {availableItems.length === 0 ? (
                  <div className="p-6 text-center text-[11px] text-muted-foreground">
                    No other articles or published resource pages found to link to.
                  </div>
                ) : filteredItems.length === 0 ? (
                  <div className="p-6 text-center text-[11px] text-muted-foreground">
                    No matching items found.
                  </div>
                ) : (
                  <div className="divide-y divide-border/60">
                    {filteredItems.map(item => {
                      const isChecked = selectedIds.includes(item.id);
                      return (
                        <div 
                          key={item.id}
                          onClick={() => toggleItemSelection(item.id)}
                          className={`flex items-start gap-2.5 p-2.5 text-xs cursor-pointer hover:bg-muted/30 transition-all ${
                            isChecked ? "bg-blue-500/5 dark:bg-blue-500/10" : ""
                          }`}
                        >
                          <div className={`mt-0.5 flex-shrink-0 w-3.5 h-3.5 rounded border flex items-center justify-center transition-all ${
                            isChecked 
                              ? "bg-blue-500 border-blue-500 text-white" 
                              : "border-muted-foreground/50 bg-background"
                          }`}>
                            {isChecked && <Check className="w-2.5 h-2.5 stroke-[3px]" />}
                          </div>
                          
                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                              {item.type === "resource" ? (
                                <span className="px-1.5 py-0.2 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-bold text-[9px] rounded uppercase tracking-wider">
                                  Resource
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.2 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-bold text-[9px] rounded uppercase tracking-wider">
                                  {item.type === "notes" ? "Notes" : item.type === "page" ? "Page" : "Post"}
                                </span>
                              )}
                              {item.isVerifiedLive ? (
                                <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">&bull; Verified URL</span>
                              ) : (
                                <span className="text-[10px] text-amber-600 dark:text-amber-400">&bull; Draft</span>
                              )}
                              {item.publishedAt > 0 && (
                                <span className="text-[9px] text-muted-foreground inline-flex items-center gap-0.5">
                                  <Calendar className="w-2.5 h-2.5" />
                                  {new Date(item.publishedAt).toLocaleDateString()}
                                </span>
                              )}
                            </div>
                            <div className="font-medium text-foreground truncate">{item.title}</div>
                            {item.categories.length > 0 && (
                              <div className="text-[10px] text-muted-foreground truncate">
                                {item.categories.slice(0, 3).join(" · ")}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Heading, layout alignment parameters */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-foreground">Bundle Heading</label>
                <input
                  type="text"
                  value={bundleHeader}
                  onChange={(e) => setBundleHeader(e.target.value)}
                  placeholder="e.g. Recommended Reading"
                  className="w-full text-xs px-2.5 py-1.5 bg-background border border-border rounded-lg outline-none focus:ring-1 focus:ring-primary"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-bold text-foreground font-sans">Layout Style</label>
                <div className="flex bg-muted rounded-lg p-0.5 text-xs border border-border">
                  <button
                    onClick={() => setBundleStyle("list")}
                    className={`flex-1 py-1 rounded text-[10px] font-semibold flex items-center justify-center gap-0.5 transition-all ${
                      bundleStyle === "list" ? "bg-card text-foreground shadow-sm font-bold" : "text-muted-foreground"
                    }`}
                    title="Simple Bullet List"
                  >
                    <List className="w-2.5 h-2.5" />
                    <span>List</span>
                  </button>
                  <button
                    onClick={() => setBundleStyle("callout")}
                    className={`flex-1 py-1 rounded text-[10px] font-semibold flex items-center justify-center gap-0.5 transition-all ${
                      bundleStyle === "callout" ? "bg-card text-foreground shadow-sm font-bold" : "text-muted-foreground"
                    }`}
                    title="Border Callout Box"
                  >
                    <FileText className="w-2.5 h-2.5" />
                    <span>Callout</span>
                  </button>
                  <button
                    onClick={() => setBundleStyle("grid")}
                    className={`flex-1 py-1 rounded text-[10px] font-semibold flex items-center justify-center gap-0.5 transition-all ${
                      bundleStyle === "grid" ? "bg-card text-foreground shadow-sm font-bold" : "text-muted-foreground"
                    }`}
                    title="Flexible Grid Blocks"
                  >
                    <Layout className="w-2.5 h-2.5" />
                    <span>Grid</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Position placing selection */}
            <div className="border-t border-border/60 pt-3 space-y-2">
              <h4 className="text-xs font-bold text-foreground flex items-center gap-1.5">
                <Compass className="w-3.5 h-3.5 text-blue-500" />
                Select In-Page Placement Location
              </h4>

              <div className="space-y-2">
                <div className="flex gap-2">
                  <button
                    onClick={() => setBundlePosition("end")}
                    className={`flex-1 py-2 px-3 border rounded-xl text-xs font-medium text-center transition-all ${
                      bundlePosition === "end" 
                        ? "border-blue-500/55 bg-blue-500/10 text-foreground font-bold" 
                        : "border-border bg-background hover:bg-muted/10 text-muted-foreground"
                    }`}
                  >
                    At the End
                  </button>
                  <button
                    onClick={() => setBundlePosition("middle")}
                    className={`flex-1 py-2 px-3 border rounded-xl text-xs font-medium text-center transition-all ${
                      bundlePosition === "middle" 
                        ? "border-blue-500/55 bg-blue-500/10 text-foreground font-bold" 
                        : "border-border bg-background hover:bg-muted/10 text-muted-foreground"
                    }`}
                  >
                    Middle of Article
                  </button>
                  <button
                    onClick={() => setBundlePosition("specific")}
                    className={`flex-1 py-2 px-3 border rounded-xl text-xs font-medium text-center transition-all ${
                      bundlePosition === "specific" 
                        ? "border-blue-500/55 bg-blue-500/10 text-foreground font-bold" 
                        : "border-border bg-background hover:bg-muted/10 text-muted-foreground"
                    }`}
                  >
                    Pick Paragraph
                  </button>
                </div>

                {bundlePosition === "specific" && (
                  <div className="p-2.5 bg-muted/20 border border-border rounded-xl space-y-1.5">
                    <div className="flex justify-between items-center text-[10px] text-muted-foreground font-medium">
                      <span>Article Paragraph Count: {textSlices.paragraphsCount}</span>
                    </div>
                    {textSlices.paragraphsCount === 0 ? (
                      <div className="text-[10px] text-muted-foreground italic">No solid paragraphs found yet. Box will be appended.</div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-foreground font-semibold">After Paragraph:</span>
                        <select
                          value={targetParagraph}
                          onChange={(e) => setTargetParagraph(Number(e.target.value))}
                          className="flex-1 text-xs py-1 px-1.5 bg-background border border-border rounded outline-none"
                        >
                          {Array.from({ length: textSlices.paragraphsCount }).map((_, i) => (
                            <option key={i+1} value={i+1}>
                              Paragraph {i+1} (ends: "{textSlices.paragraphs[i]?.substring(0, 30)}...")
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Action launcher */}
            <div className="pt-2">
              <button
                onClick={handleInsertBundle}
                disabled={selectedIds.length === 0 || !onUpdateContent}
                className={`w-full py-2.5 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-sm ${
                  insertSuccess 
                    ? "bg-green-600 hover:bg-green-700 text-white"
                    : selectedIds.length === 0 
                      ? "bg-muted border border-border text-muted-foreground cursor-not-allowed" 
                      : "bg-blue-600 hover:bg-blue-700 text-white"
                }`}
              >
                {insertSuccess ? (
                  <>
                    <CheckCircle className="w-4 h-4 animate-bounce" />
                    <span>Interlink Bundle Inserted successfully!</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-4 h-4 animate-pulse" />
                    <span>Insert Interlink Bundle ({selectedIds.length})</span>
                  </>
                )}
              </button>
              {selectedIds.length === 0 && (
                <div className="text-center mt-1.5 text-[9px] text-muted-foreground italic">
                  Select at least one related page above to enable insertion.
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: INLINE LINK SUGGESTER (Existing Feature) */}
        {activeTab === "inline" && (
          <div className="space-y-4">
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Let AI scan your content and suggest relevant inline anchor words to link to other published live drafts.
            </p>

            <button
              onClick={handleGenerateInline}
              disabled={isGeneratingInline}
              className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-info/10 text-info rounded-lg text-xs font-bold hover:bg-info/20 transition-all disabled:opacity-50"
            >
              {isGeneratingInline ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              Scan & Suggest Inline Links
            </button>
            
            <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
              {inlineSuggestions.length === 0 ? (
                <div className="px-3 py-6 rounded-xl border border-dashed border-border text-center text-xs text-muted-foreground">
                  No suggestions loaded yet. Click scan to search.
                </div>
              ) : (
                inlineSuggestions.map((s, i) => (
                  <div
                    key={i}
                    className="p-3 bg-background rounded-xl border border-border text-xs space-y-2"
                  >
                    <div className="font-bold text-foreground">"{s.text}"</div>
                    <div className="text-info truncate text-[10px]">{s.url}</div>
                    {s.reason && <p className="text-muted-foreground italic text-[10px]">{s.reason}</p>}
                    <button
                      onClick={() => onInsertLink(s.text, s.url)}
                      className="w-full py-1.5 bg-card border border-info/30 text-info rounded-lg font-bold hover:bg-info/10 transition-all text-xs flex items-center justify-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Insert Link
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
