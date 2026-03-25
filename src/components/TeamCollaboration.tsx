import { useState } from "react";
import { Users, Plus, X, Globe, Check, Edit2, Trash2 } from "lucide-react";
import { TeamMember, WPSite } from "../types";

export default function TeamCollaboration({ 
  members, 
  onAddMember,
  onDeleteMember,
  onUpdateMember,
  sites = [],
  isSuperAdmin = false,
}: { 
  members: TeamMember[], 
  onAddMember: (member: TeamMember) => void,
  onDeleteMember?: (memberId: string) => void,
  onUpdateMember?: (member: TeamMember) => void,
  sites?: WPSite[],
  isSuperAdmin?: boolean,
}) {
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "editor" | "writer" | "superadmin">("writer");
  const [selectedSites, setSelectedSites] = useState<string[]>([]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (editingId && onUpdateMember) {
      onUpdateMember({
        id: editingId,
        name,
        email,
        role,
        allowedSiteIds: selectedSites
      });
    } else {
      onAddMember({ 
        id: crypto.randomUUID(), 
        name, 
        email, 
        role, 
        allowedSiteIds: selectedSites 
      });
    }
    resetForm();
  };

  const resetForm = () => {
    setName("");
    setEmail("");
    setRole("writer");
    setSelectedSites([]);
    setIsAdding(false);
    setEditingId(null);
  };

  const startEdit = (member: TeamMember) => {
    setEditingId(member.id);
    setName(member.name);
    setEmail(member.email);
    setRole(member.role);
    setSelectedSites(member.allowedSiteIds || []);
    setIsAdding(true);
  };

  const toggleSite = (siteId: string) => {
    setSelectedSites(prev => 
      prev.includes(siteId) 
        ? prev.filter(id => id !== siteId) 
        : [...prev, siteId]
    );
  };

  return (
    <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
          <Users className="w-4 h-4 text-orange-500" /> Team Collaboration
        </h3>
        {!isAdding && isSuperAdmin && (
          <button 
            onClick={() => setIsAdding(true)} 
            className="p-1.5 bg-orange-50 text-orange-600 rounded-lg hover:bg-orange-100 transition-all"
          >
            <Plus className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="space-y-3">
        {members.map(member => (
          <div key={member.id} className="group flex items-center gap-3 p-3 bg-background rounded-xl border border-border hover:border-border transition-all">
            <div className="w-8 h-8 rounded-full bg-orange-100 text-orange-700 flex items-center justify-center font-bold text-xs shrink-0">
              {member.name.charAt(0)}
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-xs font-bold text-foreground truncate">{member.name}</div>
              <div className="text-[10px] text-muted-foreground truncate">{member.email} • {member.role}</div>
            </div>
            {isSuperAdmin && (
              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                <button 
                  onClick={() => startEdit(member)}
                  className="p-1.5 text-primary-foreground/70 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-all"
                  title="Edit Member"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                </button>
                <button 
                  onClick={() => onDeleteMember?.(member.id)}
                  className="p-1.5 text-primary-foreground/70 hover:text-destructive hover:bg-destructive/10 rounded-lg transition-all"
                  title="Delete Member"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
      
      {isAdding && (
        <form onSubmit={handleSubmit} className="mt-4 p-4 bg-background rounded-xl border border-border space-y-3">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[10px] font-bold text-primary-foreground/70 uppercase tracking-wider">
              {editingId ? "Edit Member" : "Add New Member"}
            </span>
            <button type="button" onClick={resetForm} className="text-primary-foreground/70 hover:text-muted-foreground">
              <X className="w-4 h-4" />
            </button>
          </div>
          <input 
            type="text" 
            placeholder="Name" 
            value={name} 
            onChange={e => setName(e.target.value)} 
            className="w-full px-3 py-2 text-xs border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500" 
            required 
          />
          <input 
            type="email" 
            placeholder="Email" 
            value={email} 
            onChange={e => setEmail(e.target.value)} 
            className="w-full px-3 py-2 text-xs border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500" 
            required 
            disabled={!!editingId}
          />
          <select 
            value={role} 
            onChange={e => setRole(e.target.value as any)} 
            className="w-full px-3 py-2 text-xs border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500"
          >
            <option value="writer">Writer</option>
            <option value="editor">Editor</option>
            <option value="admin">Admin</option>
            {isSuperAdmin && <option value="superadmin">Superadmin</option>}
          </select>
          
          {sites.length > 0 && (
            <div className="space-y-2">
              <label className="text-[10px] font-bold text-primary-foreground/70 uppercase flex items-center gap-1">
                <Globe className="w-3 h-3" /> Assign Sites
              </label>
              <div className="flex flex-wrap gap-2">
                {sites.map(site => (
                  <button
                    key={site.id}
                    type="button"
                    onClick={() => toggleSite(site.id)}
                    className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold transition-all ${selectedSites.includes(site.id) ? "bg-emerald-100 text-emerald-700 border border-emerald-200" : "bg-card text-primary-foreground/70 border border-border hover:border-border-dark"}`}
                  >
                    {selectedSites.includes(site.id) && <Check className="w-3 h-3" />}
                    {site.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <button 
            type="submit" 
            className="w-full bg-orange-500 hover:bg-orange-600 text-white py-2 rounded-lg text-xs font-bold transition-all shadow-sm shadow-orange-500/20"
          >
            {editingId ? "Update Member" : "Add Member"}
          </button>
        </form>
      )}
    </div>
  );
}
