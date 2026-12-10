import { useState } from "react";
import { Users, Plus, X, Globe, Check, Edit2, Trash2, AlertCircle, CheckCircle2, Shield } from "lucide-react";
import { TeamMember, WPSite } from "../types";
import { useSecurityPin } from "../context/SecurityPinContext";
import { formatWpSiteOptionLabel } from "../lib/editorialConfig";

type ActionResult = { ok: boolean; message?: string } | void;

export default function TeamCollaboration({ 
  members, 
  onAddMember,
  onDeleteMember,
  onUpdateMember,
  sites = [],
  isSuperAdmin = false,
  currentUserId,
}: { 
  members: TeamMember[], 
  onAddMember: (member: TeamMember) => Promise<ActionResult> | ActionResult,
  onDeleteMember?: (memberId: string) => Promise<ActionResult> | ActionResult,
  onUpdateMember?: (member: TeamMember) => Promise<ActionResult> | ActionResult,
  sites?: WPSite[],
  isSuperAdmin?: boolean,
  currentUserId?: string,
}) {
  const { requirePinConfirmation } = useSecurityPin();
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "editor" | "writer" | "superadmin">("writer");
  const [selectedSites, setSelectedSites] = useState<string[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const resetForm = () => {
    setName("");
    setEmail("");
    setRole("writer");
    setSelectedSites([]);
    setIsAdding(false);
    setEditingId(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setIsSaving(true);
    try {
      if (editingId && onUpdateMember) {
        const confirmed = await requirePinConfirmation({
          actionLabel: `Update team role & site permissions for ${email.trim()}`,
          category: "settings",
        });
        if (!confirmed) {
          setFeedback({ type: "error", text: "Security PIN confirmation required to change team permissions." });
          return;
        }
        const res = await onUpdateMember({
          id: editingId,
          name: name.trim(),
          email: email.trim(),
          role,
          allowedSiteIds: selectedSites
        });
        if (res && !res.ok) {
          setFeedback({ type: "error", text: res.message || "Failed to update collaborator." });
          return;
        }
        setFeedback({ type: "success", text: `Updated ${name.trim() || email} (${role}).` });
      } else {
        const res = await onAddMember({ 
          id: crypto.randomUUID(), 
          name: name.trim(), 
          email: email.trim(), 
          role, 
          allowedSiteIds: selectedSites 
        });
        if (res && !res.ok) {
          setFeedback({ type: "error", text: res.message || "Failed to add collaborator." });
          return;
        }
        setFeedback({ type: "success", text: `Updated permissions for ${email.trim()}.` });
      }
      resetForm();
    } catch (err: any) {
      setFeedback({ type: "error", text: err?.message || "Failed to save collaborator changes." });
    } finally {
      setIsSaving(false);
    }
  };

  const startEdit = (member: TeamMember) => {
    setFeedback(null);
    setEditingId(member.id);
    setName(member.name || "");
    setEmail(member.email || "");
    setRole(member.role || "writer");
    setSelectedSites(member.allowedSiteIds || []);
    setIsAdding(true);
  };

  const handleDelete = async (member: TeamMember) => {
    if (!onDeleteMember) return;
    setFeedback(null);
    const confirmed = await requirePinConfirmation({
      actionLabel: `Remove team member "${member.name || member.email}"`,
      category: "delete",
    });
    if (!confirmed) {
      setConfirmDeleteId(null);
      return;
    }
    const res = await onDeleteMember(member.id);
    setConfirmDeleteId(null);
    if (res && !res.ok) {
      setFeedback({ type: "error", text: res.message || "Could not remove member." });
    } else if (!res || res.ok) {
      if (editingId === member.id) resetForm();
      setFeedback({ type: "success", text: `Removed ${member.name || member.email}.` });
    }
  };

  const toggleSite = (siteId: string) => {
    setSelectedSites(prev => 
      prev.includes(siteId) 
        ? prev.filter(id => id !== siteId) 
        : [...prev, siteId]
    );
  };

  return (
    <div className="p-6 md:p-8 max-w-4xl mx-auto space-y-6">
      <div className="bg-card rounded-2xl shadow-sm border border-border p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
              <Users className="w-5 h-5 text-orange-500" /> Team Collaboration
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Manage collaborator roles and assign WordPress site permissions.
            </p>
          </div>
          {!isAdding && isSuperAdmin && (
            <button 
              type="button"
              onClick={() => {
                setFeedback(null);
                setEditingId(null);
                setName("");
                setEmail("");
                setRole("writer");
                setSelectedSites([]);
                setIsAdding(true);
              }} 
              className="flex items-center gap-1.5 px-3.5 py-2 bg-orange-500 hover:bg-orange-600 text-white rounded-xl text-xs font-bold transition-all shadow-sm"
            >
              <Plus className="w-4 h-4" />
              Add Member
            </button>
          )}
        </div>

        {feedback && (
          <div className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
            feedback.type === "error"
              ? "bg-destructive/10 border-destructive/20 text-destructive"
              : "bg-emerald-500/10 border-emerald-500/20 text-emerald-700 dark:text-emerald-300"
          }`}>
            <div className="flex items-center gap-2">
              {feedback.type === "error" ? (
                <AlertCircle className="w-4 h-4 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="p-1 rounded hover:bg-black/5 text-current"
              aria-label="Dismiss message"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {isAdding && (
          <form onSubmit={handleSubmit} className="p-5 bg-muted/40 rounded-2xl border border-border space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-2">
                <Shield className="w-3.5 h-3.5 text-orange-500" />
                {editingId ? `Edit Member: ${name || email}` : "Add New Member"}
              </span>
              <button
                type="button"
                onClick={resetForm}
                className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                title="Close form"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                  Name
                </label>
                <input 
                  type="text" 
                  placeholder="Full name" 
                  value={name} 
                  onChange={e => setName(e.target.value)} 
                  className="w-full px-3 py-2 text-xs bg-card text-foreground border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500" 
                  required 
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                  Email
                </label>
                <input 
                  type="email" 
                  placeholder="member@example.com" 
                  value={email} 
                  onChange={e => setEmail(e.target.value)} 
                  className="w-full px-3 py-2 text-xs bg-card text-foreground border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500 disabled:opacity-60" 
                  required 
                  disabled={!!editingId}
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                Role
              </label>
              <select 
                value={role} 
                onChange={e => setRole(e.target.value as any)} 
                className="w-full px-3 py-2 text-xs bg-card text-foreground border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500"
              >
                <option value="writer">Writer</option>
                <option value="editor">Editor</option>
                <option value="admin">Admin</option>
                {isSuperAdmin && <option value="superadmin">Superadmin</option>}
              </select>
            </div>
            
            {sites.length > 0 && (
              <div className="space-y-2">
                <label className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1">
                  <Globe className="w-3 h-3" /> Assign Sites
                </label>
                <div className="flex flex-wrap gap-2">
                  {sites.map(site => {
                    const isSelected = selectedSites.includes(site.id);
                    return (
                      <button
                        key={site.id}
                        type="button"
                        onClick={() => toggleSite(site.id)}
                        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all border ${
                          isSelected
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40"
                            : "bg-card text-muted-foreground border-border hover:text-foreground hover:border-border-dark"
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3" />}
                        {formatWpSiteOptionLabel(site, sites)}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={resetForm}
                className="px-4 py-2 rounded-lg text-xs font-bold text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                Cancel
              </button>
              <button 
                type="submit" 
                disabled={isSaving}
                className="bg-orange-500 hover:bg-orange-600 text-white px-5 py-2 rounded-lg text-xs font-bold transition-all shadow-sm shadow-orange-500/20 disabled:opacity-50"
              >
                {isSaving ? "Saving..." : editingId ? "Update Member" : "Add Member"}
              </button>
            </div>
          </form>
        )}

        <div className="space-y-3">
          {members.length === 0 ? (
            <div className="text-center py-10 border border-dashed border-border rounded-xl text-xs text-muted-foreground">
              No team members found yet.
            </div>
          ) : (
            members.map(member => {
              const memberSites = sites.filter(s => (member.allowedSiteIds || []).includes(s.id));
              const isBeingEdited = editingId === member.id;
              return (
                <div
                  key={member.id}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border transition-all ${
                    isBeingEdited
                      ? "bg-orange-50/40 dark:bg-orange-500/5 border-orange-300"
                      : "bg-background border-border hover:border-border-dark"
                  }`}
                >
                  <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                    <div className="w-9 h-9 rounded-full bg-orange-500/15 text-orange-700 dark:text-orange-300 flex items-center justify-center font-bold text-xs shrink-0">
                      {(member.name || member.email || "?").charAt(0).toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-foreground truncate">
                          {member.name || "Unnamed User"}
                        </span>
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                          member.role === "superadmin"
                            ? "bg-primary/10 text-primary"
                            : member.role === "admin"
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : member.role === "editor"
                                ? "bg-info/15 text-info"
                                : "bg-muted text-muted-foreground"
                        }`}>
                          {member.role}
                        </span>
                      </div>
                      <div className="text-[11px] text-muted-foreground truncate mt-0.5">
                        {member.email}
                      </div>
                      {sites.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 mt-2">
                          {member.role === "superadmin" ? (
                            <span className="text-[10px] font-medium text-muted-foreground">
                              Access to all sites
                            </span>
                          ) : memberSites.length > 0 ? (
                            memberSites.map(s => (
                              <span
                                key={s.id}
                                className="inline-flex items-center gap-1 px-2 py-0.5 bg-card border border-border rounded text-[10px] font-semibold text-foreground"
                              >
                                <Globe className="w-2.5 h-2.5 text-emerald-600" />
                                {s.name}
                              </span>
                            ))
                          ) : (
                            <span className="text-[10px] text-muted-foreground italic">
                              No sites assigned
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {isSuperAdmin && (
                    <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                      {confirmDeleteId === member.id ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleDelete(member)}
                            className="px-3 py-1.5 bg-destructive text-white hover:bg-destructive/90 rounded-lg text-xs font-bold transition-colors"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-3 py-1.5 bg-card border border-border text-muted-foreground hover:text-foreground rounded-lg text-xs font-bold transition-colors"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <>
                          <button 
                            type="button"
                            onClick={() => startEdit(member)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-foreground bg-card border border-border hover:text-emerald-700 dark:hover:text-emerald-300 hover:bg-emerald-500/10 hover:border-emerald-500/30 rounded-lg transition-all"
                            title="Edit Member"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                            Edit
                          </button>
                          {member.id !== currentUserId && (
                            <button 
                              type="button"
                              onClick={() => setConfirmDeleteId(member.id)}
                              className="p-1.5 text-muted-foreground bg-card border border-border hover:text-destructive hover:bg-destructive/10 hover:border-destructive/20 rounded-lg transition-all"
                              title="Delete Member"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
