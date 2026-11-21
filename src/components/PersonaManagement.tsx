import React, { useState, useEffect } from "react";
import { 
  Plus, 
  Trash2, 
  Edit3, 
  Save, 
  X, 
  UserCircle, 
  MessageSquare, 
  Check,
  AlertCircle,
  CheckCircle2,
  Loader2
} from "lucide-react";
import { 
  collection, 
  query, 
  onSnapshot, 
  doc, 
  setDoc, 
  deleteDoc,
  serverTimestamp
} from "firebase/firestore";
import { db, handleFirestoreError, OperationType } from "../lib/firebase";
import { Persona } from "../types";
import { logActivity } from "../lib/activity";
import { useSecurityPin } from "../context/SecurityPinContext";

interface PersonaManagementProps {
  isSuperAdmin: boolean;
}

export default function PersonaManagement({ isSuperAdmin }: PersonaManagementProps) {
  const { requirePinConfirmation } = useSecurityPin();
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  
  const [formData, setFormData] = useState<Partial<Persona>>({
    name: "",
    description: "",
    instructions: "",
    tone: "Professional",
    isDefault: false
  });

  useEffect(() => {
    const q = query(collection(db, "personas"));
    const unsubscribe = onSnapshot(q, (snap) => {
      const data = snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Persona));
      setPersonas(data);
      setLoading(false);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "personas");
      setLoading(false);
    });
    return () => unsubscribe();
  }, []);

  const handleSave = async () => {
    setFeedback(null);
    if (!formData.name || !formData.instructions) {
      setFeedback({ type: "error", text: "Name and Instructions are required." });
      return;
    }

    try {
      const id = editingId || `persona_${Date.now()}`;
      const personaData = {
        ...formData,
        id,
        updatedAt: Date.now()
      };

      await setDoc(doc(db, "personas", id), personaData, { merge: true });
      await logActivity(editingId ? "persona_update" : "persona_create", `${editingId ? "Updated" : "Created"} persona: ${formData.name}`);
      
      setFeedback({ type: "success", text: `Persona "${formData.name}" ${editingId ? "updated" : "created"}.` });
      setIsAdding(false);
      setEditingId(null);
      setFormData({
        name: "",
        description: "",
        instructions: "",
        tone: "Professional",
        isDefault: false
      });
    } catch (error: any) {
      handleFirestoreError(error, OperationType.WRITE, `personas/${editingId || 'new'}`);
      setFeedback({ type: "error", text: error?.message || "Failed to save persona. Check permissions." });
    }
  };

  const handleDelete = async (id: string, name: string) => {
    setFeedback(null);
    const confirmed = await requirePinConfirmation({
      actionLabel: `Delete persona "${name}"`,
      category: "delete",
    });
    if (!confirmed) {
      setConfirmDeleteId(null);
      return;
    }
    try {
      await deleteDoc(doc(db, "personas", id));
      await logActivity("persona_delete", `Deleted persona: ${name}`);
      setFeedback({ type: "success", text: `Deleted persona "${name}".` });
      setConfirmDeleteId(null);
    } catch (error: any) {
      handleFirestoreError(error, OperationType.DELETE, `personas/${id}`);
      setFeedback({ type: "error", text: error?.message || "Failed to delete persona. Check permissions." });
    }
  };

  const startEdit = (persona: Persona) => {
    setFeedback(null);
    setEditingId(persona.id);
    setFormData(persona);
    setIsAdding(true);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-8 h-8 text-emerald-500 animate-spin" />
      </div>
    );
  }

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
        <div>
          <h2 className="text-2xl font-bold text-foreground">Teacher Personas</h2>
          <p className="text-muted-foreground text-sm">Define AI writing styles for consistent content tone.</p>
        </div>
        {isSuperAdmin && !isAdding && (
          <button
            onClick={() => { setFeedback(null); setIsAdding(true); }}
            className="flex items-center justify-center gap-2 bg-emerald-500 hover:bg-emerald-600 text-white px-4 py-2 rounded-xl font-bold transition-all shadow-lg shadow-emerald-500/20 shrink-0"
          >
            <Plus className="w-4 h-4" />
            New Persona
          </button>
        )}
      </div>

      {feedback && (
        <div className={`mb-6 p-4 rounded-2xl border text-xs font-medium flex items-center justify-between gap-3 ${
          feedback.type === "error"
            ? "bg-destructive/10 border-destructive/20 text-destructive"
            : "bg-emerald-500/10 border-emerald-500/20 text-emerald-700 dark:text-emerald-300"
        }`}>
          <div className="flex items-center gap-2">
            {feedback.type === "error" ? <AlertCircle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
            <span>{feedback.text}</span>
          </div>
          <button type="button" onClick={() => setFeedback(null)} className="p-1 rounded hover:bg-black/5">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {isAdding && (
        <div className="bg-card rounded-3xl shadow-xl border border-border p-8 mb-8 animate-in fade-in slide-in-from-top-4 duration-300">
          <div className="flex items-center justify-between mb-6">
            <h3 className="text-lg font-bold text-foreground">
              {editingId ? "Edit Persona" : "Create New Persona"}
            </h3>
            <button 
              onClick={() => {
                setIsAdding(false);
                setEditingId(null);
                setFormData({ name: "", description: "", instructions: "", tone: "Professional", isDefault: false });
              }}
              className="text-muted-foreground hover:text-muted-foreground"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">Persona Name</label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="e.g., Strict Examiner"
                  className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">Tone / Style</label>
                <select
                  value={formData.tone}
                  onChange={(e) => setFormData({ ...formData, tone: e.target.value })}
                  className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
                >
                  <option>Professional</option>
                  <option>Friendly / Supportive</option>
                  <option>Authoritative / Strict</option>
                  <option>Journalistic</option>
                  <option>Academic</option>
                  <option>Conversational</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">Short Description</label>
                <textarea
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  placeholder="What is this persona used for?"
                  rows={2}
                  className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all resize-none"
                />
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id="isDefault"
                  checked={formData.isDefault}
                  onChange={(e) => setFormData({ ...formData, isDefault: e.target.checked })}
                  className="w-4 h-4 text-emerald-500 border-border-dark rounded focus:ring-emerald-500"
                />
                <label htmlFor="isDefault" className="text-sm text-muted-foreground font-medium">Set as default persona</label>
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">AI Instructions (System Prompt)</label>
                <textarea
                  value={formData.instructions}
                  onChange={(e) => setFormData({ ...formData, instructions: e.target.value })}
                  placeholder="Detailed instructions for the AI on how to write in this persona..."
                  rows={8}
                  className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all font-mono text-sm leading-relaxed"
                />
                <p className="text-[10px] text-muted-foreground mt-2 italic">
                  Tip: Be specific about vocabulary, sentence length, and formatting preferences.
                </p>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-3 mt-8 pt-6 border-t border-border">
            <button
              onClick={() => {
                setIsAdding(false);
                setEditingId(null);
              }}
              className="px-6 py-2 rounded-xl font-bold text-muted-foreground hover:bg-background transition-all"
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              className="flex items-center gap-2 bg-primary hover:bg-primary-hover text-white px-8 py-2 rounded-xl font-bold transition-all shadow-lg"
            >
              <Save className="w-4 h-4" />
              {editingId ? "Update Persona" : "Create Persona"}
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {personas.map((persona) => (
          <div 
            key={persona.id}
            className="bg-card rounded-3xl border border-border p-6 hover:shadow-xl hover:border-emerald-500/30 transition-all group relative overflow-hidden"
          >
            {persona.isDefault && (
              <div className="absolute top-0 right-0 bg-emerald-500 text-white text-[10px] font-bold px-3 py-1 rounded-bl-xl uppercase tracking-widest">
                Default
              </div>
            )}
            
            <div className="flex items-start gap-4 mb-4">
              <div className="w-12 h-12 bg-muted rounded-2xl flex items-center justify-center text-muted-foreground group-hover:bg-emerald-500/15 group-hover:text-emerald-500 transition-colors">
                <UserCircle className="w-6 h-6" />
              </div>
              <div className="flex-1 min-w-0">
                <h4 className="font-bold text-foreground truncate">{persona.name}</h4>
                <span className="text-[10px] bg-muted text-muted-foreground px-2 py-0.5 rounded-full font-bold uppercase tracking-wider">
                  {persona.tone}
                </span>
              </div>
            </div>

            <p className="text-sm text-muted-foreground mb-6 line-clamp-2 min-h-[40px]">
              {persona.description || "No description provided."}
            </p>

            <div className="flex items-center justify-between pt-4 border-t border-border">
              <div className="flex items-center gap-2 text-muted-foreground">
                <MessageSquare className="w-4 h-4" />
                <span className="text-xs font-medium">Custom Instructions</span>
              </div>
              
              {isSuperAdmin && (
                <div className="flex items-center gap-1">
                  {confirmDeleteId === persona.id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleDelete(persona.id, persona.name)}
                        className="px-2.5 py-1 bg-destructive text-white text-xs font-bold rounded-lg hover:bg-destructive/90 transition-colors"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2.5 py-1 bg-muted text-muted-foreground text-xs font-bold rounded-lg hover:text-foreground transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        onClick={() => startEdit(persona)}
                        className="p-2 text-muted-foreground hover:text-emerald-500 hover:bg-emerald-500/15 rounded-lg transition-all"
                        title="Edit"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => setConfirmDeleteId(persona.id)}
                        className="p-2 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg transition-all"
                        title="Delete"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}

        {personas.length === 0 && !isAdding && (
          <div className="col-span-full py-20 text-center bg-card rounded-3xl border border-dashed border-border-dark">
            <div className="w-16 h-16 bg-background rounded-2xl flex items-center justify-center mx-auto mb-4">
              <UserCircle className="w-8 h-8 text-muted-foreground" />
            </div>
            <h3 className="text-lg font-bold text-foreground mb-1">No Personas Found</h3>
            <p className="text-muted-foreground text-sm mb-6">Create your first AI writing persona to get started.</p>
            {isSuperAdmin && (
              <button
                onClick={() => setIsAdding(true)}
                className="inline-flex items-center gap-2 text-emerald-500 font-bold hover:underline"
              >
                <Plus className="w-4 h-4" />
                Create One Now
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
