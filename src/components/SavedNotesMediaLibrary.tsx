import React, { useState, useEffect } from "react";
import { Search, FileText, Download, Edit3, RefreshCw, ExternalLink, Loader2, CheckCircle2, AlertCircle, Trash2 } from "lucide-react";
import { ArticleDraft, WPSite } from "../types";
import { auth } from "../lib/firebase";

interface SavedNotesMediaLibraryProps {
  sites: WPSite[];
  drafts: ArticleDraft[];
  setDrafts: React.Dispatch<React.SetStateAction<ArticleDraft[]>>;
  onOpenDraft?: (draft: ArticleDraft) => void;
}

export default function SavedNotesMediaLibrary({
  sites,
  drafts,
  setDrafts,
  onOpenDraft,
}: SavedNotesMediaLibraryProps) {
  const [selectedSiteId, setSelectedSiteId] = useState<string>(sites[0]?.id || "");
  const [searchQuery, setSearchQuery] = useState("");
  const [gradeFilter, setGradeFilter] = useState("all");
  const [subjectFilter, setSubjectFilter] = useState("all");
  const [mediaItems, setMediaItems] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeSite = sites.find((s) => s.id === selectedSiteId) || sites[0];

  const fetchMediaLibrary = async () => {
    if (!activeSite?.wpUrl || !activeSite?.username || !activeSite?.appPassword) {
      setErrorMsg("Please configure WordPress credentials for this site in Settings first.");
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);
    try {
      const cleanUrl = activeSite.wpUrl.trim().replace(/\/$/, "");
      const rawCreds = `${activeSite.username.trim()}:${(activeSite.appPassword || "").trim()}`;
      const bytes = new TextEncoder().encode(rawCreds);
      let binary = "";
      bytes.forEach((b) => {
        binary += String.fromCharCode(b);
      });
      const authHeader = btoa(binary);

      const queryParams = new URLSearchParams({
        media_type: "application",
        mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        per_page: "50",
      });
      if (searchQuery.trim()) {
        queryParams.set("search", searchQuery.trim());
      }

      const res = await fetch(`${cleanUrl}/wp-json/wp/v2/media?${queryParams.toString()}`, {
        headers: {
          Authorization: `Basic ${authHeader}`,
        },
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.message || `Failed to fetch WordPress Media Library (HTTP ${res.status})`);
      }

      const items = Array.isArray(data) ? data : [];
      // Filter by eduauto_note description tag if present
      const filtered = items.filter((item) => {
        const desc = String(item.description?.raw || item.description?.rendered || "");
        return desc.includes("eduauto_note") || searchQuery.trim() === "" || item.title?.rendered?.toLowerCase().includes(searchQuery.toLowerCase());
      });

      setMediaItems(filtered);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to load Word documents from WordPress Media Library.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (activeSite) {
      fetchMediaLibrary();
    }
  }, [selectedSiteId]);

  const handleLoadIntoEditor = async (item: any) => {
    if (!onOpenDraft) return;
    const title = item.title?.rendered || "Curriculum Note";
    const sourceUrl = item.source_url || item.guid?.rendered;
    const desc = String(item.description?.raw || item.description?.rendered || "");

    let unitData: any = null;
    const payloadMatch = desc.match(/payload:([A-Za-z0-9+/=]+)/);
    if (payloadMatch && payloadMatch[1]) {
      try {
        const decodedStr = atob(payloadMatch[1]);
        unitData = JSON.parse(decodedStr);
      } catch {
        // failed to parse base64 payload
      }
    }

    // Create or find an ArticleDraft for this document
    const draftId = `docx_import_${item.id}_${Date.now()}`;
    const versionId = `v_${Date.now()}`;

    const newDraft: ArticleDraft = {
      id: draftId,
      userId: auth.currentUser?.uid || "user",
      activeVersionId: versionId,
      type: "resource",
      status: "draft",
      targetSiteId: activeSite?.id || null,
      versions: [
        {
          id: versionId,
          draftId,
          userId: auth.currentUser?.uid || "user",
          versionNumber: 1,
          title: unitData?.title || title,
          content: unitData?.contentHtml || `<p>Loaded from WordPress Media Library document: <a href="${sourceUrl}" target="_blank">${title}</a></p>`,
          excerpt: unitData?.metaDescription || `Imported from WordPress Media Library (.docx attachment #${item.id})`,
          seoKeywords: [unitData?.title || title, unitData?.subject || "Curriculum Notes"],
          tags: unitData?.tags || ["Curriculum Notes", "Word Import"],
          categories: ["Study Notes"],
          scores: { seo: 88, plagiarism: 95, aiSearch: 90 },
          createdAt: Date.now(),
          status: "draft",
          targetSiteId: activeSite?.id,
          siteName: activeSite?.name,
          socialMediaSnippets: [],
        },
      ],
      imageSuggestions: [],
      uploadedImages: [],
      createdAt: Date.now(),
    };

    setDrafts((prev) => [...prev, newDraft]);
    onOpenDraft(newDraft);
  };

  return (
    <div className="space-y-6">
      <div className="bg-card border border-border rounded-2xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-foreground flex items-center gap-2">
              <FileText className="w-5 h-5 text-primary" />
              Saved Notes &amp; WordPress Media Library (.docx)
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Search, download, re-load, and update editable Word document archives stored directly in your WordPress Media Library.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {sites.length > 0 && (
              <select
                value={selectedSiteId}
                onChange={(e) => setSelectedSiteId(e.target.value)}
                className="px-3 py-2 bg-background border border-border rounded-xl text-xs font-semibold text-foreground"
              >
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name || s.wpUrl}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={fetchMediaLibrary}
              disabled={isLoading}
              className="px-3.5 py-2 bg-primary text-primary-foreground rounded-xl text-xs font-bold hover:opacity-90 disabled:opacity-50 flex items-center gap-1.5 transition-all"
            >
              {isLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              Refresh Media Library
            </button>
          </div>
        </div>

        {/* Search & Filter Bar */}
        <div className="flex flex-col sm:flex-row gap-3 pt-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && fetchMediaLibrary()}
              placeholder="Search by title, grade, or sub-strand keyword..."
              className="w-full pl-9 pr-3 py-2 bg-background border border-border rounded-xl text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
          <button
            type="button"
            onClick={fetchMediaLibrary}
            className="px-4 py-2 bg-muted hover:bg-muted-hover text-foreground rounded-xl text-xs font-bold transition-colors"
          >
            Search
          </button>
        </div>

        {errorMsg && (
          <div className="p-3 bg-destructive/10 border border-destructive/20 rounded-xl text-xs text-destructive flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {noticeMsg && (
          <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-xl text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{noticeMsg}</span>
          </div>
        )}
      </div>

      {/* Media Items Table / Grid */}
      <div className="bg-card border border-border rounded-2xl overflow-hidden shadow-sm">
        {isLoading ? (
          <div className="p-12 text-center text-sm text-muted-foreground flex items-center justify-center gap-2">
            <Loader2 className="w-5 h-5 animate-spin" />
            Querying WordPress Media Library (.docx files)...
          </div>
        ) : mediaItems.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <FileText className="w-10 h-10 text-muted-foreground mx-auto opacity-50" />
            <p className="text-sm font-bold text-foreground">No archived Word documents found</p>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              Generated notes automatically archive their editable `.docx` files here when published to WordPress.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-[11px] uppercase tracking-wider text-muted-foreground">
                  <th className="p-3.5">Document Title</th>
                  <th className="p-3.5">Media ID</th>
                  <th className="p-3.5">Date Archived</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {mediaItems.map((item) => {
                  const title = item.title?.rendered || "Untitled Document";
                  const fileUrl = item.source_url || item.guid?.rendered;
                  const dateStr = new Date(item.date).toLocaleDateString();

                  return (
                    <tr key={item.id} className="hover:bg-muted/20 transition-colors">
                      <td className="p-3.5 font-bold text-foreground">
                        <div className="truncate max-w-md">{title}</div>
                        <div className="text-[10px] font-mono text-muted-foreground truncate max-w-md mt-0.5">
                          {fileUrl}
                        </div>
                      </td>
                      <td className="p-3.5 font-mono text-muted-foreground">#{item.id}</td>
                      <td className="p-3.5 text-muted-foreground">{dateStr}</td>
                      <td className="p-3.5 text-right space-x-2 whitespace-nowrap">
                        <a
                          href={fileUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-muted hover:bg-muted-hover text-foreground font-semibold transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" /> Download .docx
                        </a>
                        <button
                          type="button"
                          onClick={() => handleLoadIntoEditor(item)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground font-semibold hover:opacity-90 transition-opacity"
                        >
                          <Edit3 className="w-3.5 h-3.5" /> Load Into Editor
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
