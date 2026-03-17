import { useState } from "react";
import { Users, Plus, X } from "lucide-react";
import { TeamMember } from "../types";

export default function TeamCollaboration({ 
  members, 
  onAddMember 
}: { 
  members: TeamMember[], 
  onAddMember: (member: TeamMember) => void 
}) {
  const [isAdding, setIsAdding] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "editor" | "writer">("writer");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onAddMember({ id: crypto.randomUUID(), name, email, role });
    setName("");
    setEmail("");
    setIsAdding(false);
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
      <h3 className="text-sm font-bold text-slate-900 mb-4 flex items-center gap-2">
        <Users className="w-4 h-4 text-orange-500" /> Team Collaboration
      </h3>
      <div className="space-y-3">
        {members.map(member => (
          <div key={member.id} className="flex items-center gap-3 p-3 bg-slate-50 rounded-xl border border-slate-100">
            <div className="w-8 h-8 rounded-full bg-orange-100 text-orange-700 flex items-center justify-center font-bold text-xs">
              {member.name.charAt(0)}
            </div>
            <div className="flex-1">
              <div className="text-xs font-bold text-slate-900">{member.name}</div>
              <div className="text-[10px] text-slate-500">{member.role}</div>
            </div>
          </div>
        ))}
      </div>
      
      {isAdding ? (
        <form onSubmit={handleSubmit} className="mt-4 p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3">
          <input type="text" placeholder="Name" value={name} onChange={e => setName(e.target.value)} className="w-full px-3 py-2 text-xs border rounded-lg" required />
          <input type="email" placeholder="Email" value={email} onChange={e => setEmail(e.target.value)} className="w-full px-3 py-2 text-xs border rounded-lg" required />
          <select value={role} onChange={e => setRole(e.target.value as any)} className="w-full px-3 py-2 text-xs border rounded-lg">
            <option value="writer">Writer</option>
            <option value="editor">Editor</option>
            <option value="admin">Admin</option>
          </select>
          <div className="flex gap-2">
            <button type="submit" className="flex-1 bg-orange-500 text-white py-2 rounded-lg text-xs font-bold">Add</button>
            <button type="button" onClick={() => setIsAdding(false)} className="px-3 py-2 text-slate-500"><X className="w-4 h-4" /></button>
          </div>
        </form>
      ) : (
        <button onClick={() => setIsAdding(true)} className="w-full mt-4 flex items-center justify-center gap-2 px-4 py-2 bg-slate-50 text-slate-700 rounded-lg text-sm font-bold hover:bg-slate-100 transition-all">
          <Plus className="w-4 h-4" /> Add Team Member
        </button>
      )}
    </div>
  );
}
