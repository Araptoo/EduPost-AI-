import React, { useState, useEffect } from "react";
import {
  X,
  Plus,
  Trash2,
  Check,
  UserCheck,
  Globe,
  FileText,
  Sparkles,
  RotateCcw,
} from "lucide-react";
import { PublisherProfile, WPSite } from "../types";
import {
  DEFAULT_NEWS_FOOTER,
  DEFAULT_GUIDE_FOOTER,
  DEFAULT_PUBLISHERS,
  DEFAULT_PUBLISHER_ID,
  savePublishers,
  normalizePublisherProfile,
} from "../lib/publishers";

interface PublisherManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  publishers: PublisherProfile[];
  onSavePublishers: (updated: PublisherProfile[]) => void;
  selectedPublisherId?: string;
  onSelectPublisher?: (id: string) => void;
  sites?: WPSite[];
}

const CORE_SITE_KEYS = ["Teacher.co.ke", "Teacher.ac", "Education.co.ke"];

function slugifyId(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || `publisher_${Date.now()}`;
}

export default function PublisherManagerModal({
  isOpen,
  onClose,
  publishers,
  onSavePublishers,
  selectedPublisherId,
  onSelectPublisher,
}: PublisherManagerModalProps) {
  const [localList, setLocalList] = useState<PublisherProfile[]>(publishers);
  const [editingId, setEditingId] = useState<string>(
    selectedPublisherId || publishers[0]?.id || DEFAULT_PUBLISHER_ID
  );
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [savedNotice, setSavedNotice] = useState("");

  const [formState, setFormState] = useState<PublisherProfile>(() => {
    const initial =
      publishers.find((p) => p.id === (selectedPublisherId || DEFAULT_PUBLISHER_ID)) ||
      publishers[0] ||
      DEFAULT_PUBLISHERS[0];
    return {
      ...initial,
      wp_author_ids: { ...initial.wp_author_ids },
    };
  });

  useEffect(() => {
    if (!isOpen) return;
    setLocalList(publishers);
    const target =
      publishers.find((p) => p.id === (selectedPublisherId || editingId)) ||
      publishers[0] ||
      DEFAULT_PUBLISHERS[0];
    if (target) {
      setEditingId(target.id);
      setFormState({
        ...target,
        wp_author_ids: { ...target.wp_author_ids },
      });
    }
    setIsCreatingNew(false);
    setConfirmDeleteId(null);
    setConfirmReset(false);
    setErrorMsg("");
    setSavedNotice("");
  }, [isOpen, publishers, selectedPublisherId]);

  if (!isOpen) return null;

  const handleSelectProfile = (profile: PublisherProfile) => {
    setIsCreatingNew(false);
    setConfirmDeleteId(null);
    setErrorMsg("");
    setSavedNotice("");
    setEditingId(profile.id);
    setFormState({
      ...profile,
      wp_author_ids: { ...profile.wp_author_ids },
    });
  };

  const handleStartNew = () => {
    setIsCreatingNew(true);
    setConfirmDeleteId(null);
    setErrorMsg("");
    setSavedNotice("");
    const starterNews = `---\n*Compiled and reviewed for {{SITE_NAME}} by Author Name (Qualification & Experience).* \n\n**More resources:** [Teacher.co.ke](https://teacher.co.ke) | [Education.co.ke](https://education.co.ke) | [Teacher.ac](https://teacher.ac) | [CareerMap.co.ke](https://careermap.co.ke) | [ShuleMax.co.ke](https://shulemax.co.ke)`;
    const starterGuide = `---\n*Compiled and reviewed for {{SITE_NAME}} by Author Name (Full credentials & classroom/editorial background).*\n\n**Looking for more resources?**\n- Revision & past papers: [Teacher.co.ke](https://teacher.co.ke) | [Education.co.ke](https://education.co.ke) | [Teacher.ac](https://teacher.ac)\n- Career pathways & university placement guide: [CareerMap.co.ke](https://careermap.co.ke)\n- School management systems & related digital applications: Contact us via [Teacher.co.ke](https://teacher.co.ke) or [ShuleMax.co.ke](https://shulemax.co.ke)`;
    setFormState({
      id: "",
      display_name: "",
      expertise_summary: "",
      wp_author_ids: {
        "Teacher.co.ke": 1,
        "Teacher.ac": 1,
        "Education.co.ke": 1,
      },
      news_footer: starterNews,
      guide_footer: starterGuide,
    });
  };

  const handleSaveProfile = () => {
    setErrorMsg("");
    setSavedNotice("");

    const displayName = formState.display_name.trim();
    if (!displayName) {
      setErrorMsg("Display Name is required.");
      return;
    }

    const finalId = isCreatingNew
      ? slugifyId(formState.id.trim() || displayName)
      : formState.id;

    if (isCreatingNew && localList.some((p) => p.id === finalId)) {
      setErrorMsg(`A publisher with ID "${finalId}" already exists.`);
      return;
    }

    const normalized = normalizePublisherProfile({
      ...formState,
      id: finalId,
      display_name: displayName,
    });

    const updated = isCreatingNew
      ? [...localList, normalized]
      : localList.map((p) => (p.id === normalized.id ? normalized : p));

    const persisted = savePublishers(updated);
    setLocalList(persisted);
    onSavePublishers(persisted);
    if (onSelectPublisher) {
      onSelectPublisher(normalized.id);
    }
    setIsCreatingNew(false);
    setEditingId(normalized.id);
    setFormState({
      ...normalized,
      wp_author_ids: { ...normalized.wp_author_ids },
    });
    setSavedNotice(`Saved publisher "${normalized.display_name}".`);
  };

  const handleDeleteProfile = (id: string) => {
    if (localList.length <= 1) {
      setErrorMsg("At least one publisher profile must remain active.");
      return;
    }
    const updated = localList.filter((p) => p.id !== id);
    const persisted = savePublishers(updated);
    setLocalList(persisted);
    onSavePublishers(persisted);
    setConfirmDeleteId(null);

    const next = persisted[0];
    if (next) {
      setEditingId(next.id);
      setFormState({
        ...next,
        wp_author_ids: { ...next.wp_author_ids },
      });
      if (onSelectPublisher && selectedPublisherId === id) {
        onSelectPublisher(next.id);
      }
    }
    setSavedNotice("Publisher deleted.");
  };

  const handleResetDefaults = () => {
    const merged = [...localList];
    for (const def of DEFAULT_PUBLISHERS) {
      const idx = merged.findIndex((p) => p.id === def.id);
      if (idx >= 0) {
        merged[idx] = { ...def, wp_author_ids: { ...def.wp_author_ids } };
      } else {
        merged.unshift({ ...def, wp_author_ids: { ...def.wp_author_ids } });
      }
    }
    const persisted = savePublishers(merged);
    setLocalList(persisted);
    onSavePublishers(persisted);
    setConfirmReset(false);
    const fred = persisted.find((p) => p.id === DEFAULT_PUBLISHER_ID) || persisted[0];
    if (fred) {
      setEditingId(fred.id);
      setFormState({ ...fred, wp_author_ids: { ...fred.wp_author_ids } });
    }
    setSavedNotice("Restored default Fred ArapToo profile.");
  };

  const updateAuthorId = (siteKey: string, val: string) => {
    const num = Number(val);
    setFormState((prev) => ({
      ...prev,
      wp_author_ids: {
        ...prev.wp_author_ids,
        [siteKey]: Number.isFinite(num) && num > 0 ? Math.floor(num) : 0,
      },
    }));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="bg-card border border-border rounded-3xl shadow-2xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-border flex items-center justify-between gap-4 bg-muted/30">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-black text-foreground tracking-tight">
                Manage Publishers &amp; Authors
              </h3>
              <p className="text-xs text-muted-foreground">
                Configure per-site WordPress Author IDs and deterministic Markdown footers (zero AI token overhead).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-hidden grid grid-cols-1 md:grid-cols-12">
          {/* Publisher List */}
          <div className="md:col-span-4 border-b md:border-b-0 md:border-r border-border bg-muted/20 p-4 flex flex-col gap-3 overflow-y-auto">
            <button
              type="button"
              onClick={handleStartNew}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-bold transition-all shadow-sm"
            >
              <Plus className="w-4 h-4" />
              Add New Publisher
            </button>

            <div className="space-y-2 flex-1">
              {localList.map((profile) => {
                const isSelected = !isCreatingNew && editingId === profile.id;
                return (
                  <div
                    key={profile.id}
                    className={`p-3 rounded-xl border transition-all cursor-pointer ${
                      isSelected
                        ? "bg-card border-primary shadow-sm"
                        : "bg-card/60 border-border hover:border-primary/40"
                    }`}
                    onClick={() => handleSelectProfile(profile)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-foreground truncate">
                          {profile.display_name}
                        </p>
                        <p className="text-[11px] font-mono text-muted-foreground truncate">
                          id: {profile.id}
                        </p>
                      </div>
                      {localList.length > 1 && (
                        confirmDeleteId === profile.id ? (
                          <div
                            className="flex items-center gap-1 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => handleDeleteProfile(profile.id)}
                              className="px-2 py-0.5 bg-destructive text-white rounded text-[10px] font-bold"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-0.5 bg-muted text-muted-foreground rounded text-[10px] font-bold"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteId(profile.id);
                            }}
                            className="p-1 text-muted-foreground hover:text-destructive transition-colors shrink-0"
                            title="Delete publisher"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {CORE_SITE_KEYS.map((siteKey) => (
                        <span
                          key={siteKey}
                          className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-muted text-muted-foreground border border-border"
                        >
                          {siteKey.split(".")[0]}: #{profile.wp_author_ids?.[siteKey] || "—"}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="pt-2 border-t border-border">
              {confirmReset ? (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground font-medium">Restore Fred defaults?</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleResetDefaults}
                      className="px-2.5 py-1 bg-primary text-white rounded-lg text-[11px] font-bold"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmReset(false)}
                      className="px-2.5 py-1 bg-muted text-muted-foreground rounded-lg text-[11px] font-bold"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-[11px] font-semibold text-muted-foreground hover:text-foreground hover:bg-muted rounded-xl transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Restore Default Profile (Fred ArapToo)
                </button>
              )}
            </div>
          </div>

          {/* Profile Form */}
          <div className="md:col-span-8 p-6 overflow-y-auto space-y-5">
            {errorMsg && (
              <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/20 text-xs font-semibold text-destructive">
                {errorMsg}
              </div>
            )}
            {savedNotice && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                <Check className="w-4 h-4 shrink-0" />
                <span>{savedNotice}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-[11px] font-bold text-foreground uppercase tracking-wider">
                  Display Name
                </label>
                <input
                  type="text"
                  value={formState.display_name}
                  onChange={(e) => {
                    const name = e.target.value;
                    setFormState((prev) => ({
                      ...prev,
                      display_name: name,
                      ...(isCreatingNew && !prev.id ? {} : {}),
                    }));
                  }}
                  placeholder="e.g. Fred ArapToo"
                  className="w-full px-3.5 py-2.5 bg-muted/40 border border-border rounded-xl text-sm font-semibold text-foreground outline-none focus:border-primary"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-bold text-foreground uppercase tracking-wider">
                  Profile ID {isCreatingNew ? "(auto-slug if blank)" : "(locked)"}
                </label>
                <input
                  type="text"
                  value={formState.id}
                  disabled={!isCreatingNew}
                  onChange={(e) =>
                    setFormState((prev) => ({
                      ...prev,
                      id: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"),
                    }))
                  }
                  placeholder={formState.display_name ? slugifyId(formState.display_name) : "e.g. jane_wanjiku"}
                  className="w-full px-3.5 py-2.5 bg-muted/40 border border-border rounded-xl text-sm font-mono text-foreground outline-none focus:border-primary disabled:opacity-60"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="flex items-center gap-1.5 text-[11px] font-bold text-foreground uppercase tracking-wider">
                <Sparkles className="w-3.5 h-3.5 text-primary" />
                One-Line Expertise Summary (Used only for Evergreen Notes)
              </label>
              <input
                type="text"
                value={formState.expertise_summary}
                onChange={(e) =>
                  setFormState((prev) => ({ ...prev, expertise_summary: e.target.value }))
                }
                placeholder="e.g. B.Ed. Science educator, HOD Mathematics, 10+ years CBC/KNEC experience"
                className="w-full px-3.5 py-2.5 bg-muted/40 border border-border rounded-xl text-xs font-medium text-foreground outline-none focus:border-primary"
              />
            </div>

            <div className="space-y-2 p-4 rounded-2xl bg-muted/30 border border-border">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-1.5 text-[11px] font-bold text-foreground uppercase tracking-wider">
                  <Globe className="w-3.5 h-3.5 text-primary" />
                  WordPress Author IDs (by Target Site)
                </label>
                <span className="text-[11px] text-muted-foreground">
                  Passed as REST API <code className="font-mono">author</code>
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                {CORE_SITE_KEYS.map((siteKey) => (
                  <div key={siteKey} className="space-y-1">
                    <label className="block text-xs font-semibold text-muted-foreground">
                      {siteKey}
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={formState.wp_author_ids?.[siteKey] || ""}
                      onChange={(e) => updateAuthorId(siteKey, e.target.value)}
                      placeholder="WP User ID"
                      className="w-full px-3 py-2 bg-card border border-border rounded-xl text-sm font-mono font-bold text-foreground outline-none focus:border-primary"
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-1.5 text-[11px] font-bold text-foreground uppercase tracking-wider">
                  <FileText className="w-3.5 h-3.5 text-primary" />
                  News Footer (Markdown — used for News posts)
                </label>
                <span className="text-[11px] font-mono text-muted-foreground">
                  Supports {"{{SITE_NAME}}"}
                </span>
              </div>
              <textarea
                rows={4}
                value={formState.news_footer}
                onChange={(e) =>
                  setFormState((prev) => ({ ...prev, news_footer: e.target.value }))
                }
                placeholder={DEFAULT_NEWS_FOOTER}
                className="w-full px-3.5 py-2.5 bg-muted/40 border border-border rounded-xl text-xs font-mono leading-relaxed text-foreground outline-none focus:border-primary"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-1.5 text-[11px] font-bold text-foreground uppercase tracking-wider">
                  <FileText className="w-3.5 h-3.5 text-primary" />
                  Guide / Evergreen Footer (Markdown — used for How-To &amp; Evergreen posts)
                </label>
                <span className="text-[11px] font-mono text-muted-foreground">
                  Supports {"{{SITE_NAME}}"}
                </span>
              </div>
              <textarea
                rows={6}
                value={formState.guide_footer}
                onChange={(e) =>
                  setFormState((prev) => ({ ...prev, guide_footer: e.target.value }))
                }
                placeholder={DEFAULT_GUIDE_FOOTER}
                className="w-full px-3.5 py-2.5 bg-muted/40 border border-border rounded-xl text-xs font-mono leading-relaxed text-foreground outline-none focus:border-primary"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-border">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-xs font-bold text-muted-foreground hover:bg-muted transition-colors"
              >
                Close
              </button>
              <button
                type="button"
                onClick={handleSaveProfile}
                className="flex items-center gap-2 px-5 py-2.5 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-bold transition-all shadow-sm"
              >
                <Check className="w-4 h-4" />
                {isCreatingNew ? "Create Publisher" : "Save Publisher Changes"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
