import React, { useState } from 'react';
import { FilePlus, Trash2, Sparkles, Globe, Save, FileText, CheckCircle, AlertCircle, Loader2, History, Clock, ArrowRight } from 'lucide-react';
import { ResourceData, ResourceFile, ArticleDraft, ArticleVersion, WPSettings } from '../types';
import { generateResourceContent } from '../lib/gemini';
import { db, auth, handleFirestoreError, OperationType } from '../lib/firebase';
import { collection, setDoc, doc } from 'firebase/firestore';
import localforage from "localforage";
import LZString from "lz-string";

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
const CATEGORIES = ['Assessments', 'Notes', 'Schemes of Work', 'Lesson Plans', 'Revision Materials'];
const YEARS = ['2024', '2025', '2026', '2027'];

const ResourceGenerator: React.FC<ResourceGeneratorProps> = ({ settings, drafts, setDrafts, onComplete, onEdit }) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ResourceData>({
    grade: 'Grade 10',
    term: 'Term 1',
    examType: 'Mid Term',
    year: '2026',
    category: 'Assessments',
    files: []
  });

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

  const handleBulkUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const newFiles: ResourceFile[] = Array.from(e.target.files).map(file => {
        const extension = file.name.split('.').pop()?.toLowerCase() || 'pdf';
        const format = ['pdf', 'docx', 'pptx', 'zip'].includes(extension) ? extension as any : 'pdf';
        return {
          id: Math.random().toString(36).substr(2, 9),
          name: file.name.replace(/\.[^/.]+$/, ""), // Remove extension
          url: "", // URL needs to be added manually or uploaded later
          subject: "",
          format: format
        };
      });
      setData({ ...data, files: [...data.files, ...newFiles] });
      // Reset input so the same files can be selected again if needed
      e.target.value = '';
    }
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
    if (data.files.length === 0) {
      setError("Please add at least one resource file.");
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const generated = await generateResourceContent(data, settings.apiOptimizationSettings);
      
      const user = auth.currentUser;
      if (!user) throw new Error("User not authenticated");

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
        resourceData: data,
        socialMediaSnippets: generated.socialMediaSnippets || []
      };

      const draft: ArticleDraft = {
        id: draftId,
        userId: user.uid,
        activeVersionId: versionId,
        type: 'resource',
        status: 'draft',
        versions: [version],
        imageSuggestions: [],
        uploadedImages: [],
        createdAt: Date.now()
      };

      // Write draft document to localforage and Firestore
      try {
        const newDrafts = [...drafts, draft];
        const compressed = LZString.compressToUTF16(JSON.stringify(newDrafts));
        await localforage.setItem(`drafts_${auth.currentUser.uid}`, compressed);

        // Sync to Firestore
        const draftRef = doc(db, "drafts", draft.id);
        await setDoc(draftRef, sanitizeForFirestore(draft));
      } catch (error) {
        console.error("Failed to save resource draft", error);
        handleFirestoreError(error, OperationType.WRITE, `drafts/${draft.id}`);
      }

      onComplete(draft);
    } catch (err: any) {
      setError(err.message || "Failed to generate resource page");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-6">
      <div className="bg-card rounded-3xl shadow-xl border border-border overflow-hidden">
        <div className="bg-info p-8 text-white">
          <div className="flex items-center gap-3 mb-2">
            <div className="p-2 bg-card/20 rounded-lg">
              <Sparkles className="w-6 h-6" />
            </div>
            <h2 className="text-2xl font-bold">Resource Hub Generator</h2>
          </div>
          <p className="text-info-foreground">
            Fill in the details below to generate a perfectly SEO-optimized resource page.
          </p>
        </div>

        <div className="p-8 space-y-8">
          {/* Basic Info Grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-6">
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
                value={data.term}
                onChange={(e) => setData({ ...data, term: e.target.value })}
              >
                {TERMS.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold text-muted-foreground uppercase tracking-wider">Exam Type</label>
              <select
                className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                value={data.examType || ''}
                onChange={(e) => setData({ ...data, examType: e.target.value })}
              >
                {EXAM_TYPES.map(e => <option key={e} value={e}>{e}</option>)}
              </select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold text-muted-foreground uppercase tracking-wider">Year</label>
              <select
                className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                value={data.year}
                onChange={(e) => setData({ ...data, year: e.target.value })}
              >
                {YEARS.map(y => <option key={y} value={y}>{y}</option>)}
              </select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold text-muted-foreground uppercase tracking-wider">Category</label>
              <select
                className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                value={data.category}
                onChange={(e) => setData({ ...data, category: e.target.value })}
              >
                {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
          </div>

          {/* Files Section */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                <FileText className="w-5 h-5 text-info" />
                Resource Files
              </h3>
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-2 px-4 py-2 bg-muted text-muted-foreground rounded-xl font-bold hover:bg-muted-hover transition-all cursor-pointer">
                  <FilePlus className="w-4 h-4" /> Bulk Add Files
                  <input 
                    type="file" 
                    multiple 
                    className="hidden" 
                    onChange={handleBulkUpload}
                  />
                </label>
                <button
                  onClick={addFile}
                  className="flex items-center gap-2 px-4 py-2 bg-info/10 text-info rounded-xl font-bold hover:bg-indigo-100 transition-all"
                >
                  <FilePlus className="w-4 h-4" /> Add File
                </button>
              </div>
            </div>

            <div className="space-y-4">
              {data.files.map((file, index) => (
                <div key={file.id} className="p-6 bg-background rounded-2xl border border-border relative group animate-in fade-in slide-in-from-top-2">
                  <button
                    onClick={() => removeFile(file.id)}
                    className="absolute top-4 right-4 p-2 text-primary-foreground/70 hover:text-destructive transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <div className="space-y-2">
                      <label className="text-[10px] font-bold text-primary-foreground/70 uppercase tracking-wider">Subject</label>
                      <input
                        type="text"
                        placeholder="e.g. Mathematics"
                        className="w-full bg-card border border-border rounded-lg px-3 py-2 focus:ring-2 focus:ring-indigo-500 outline-none"
                        value={file.subject}
                        onChange={(e) => updateFile(file.id, { subject: e.target.value })}
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] font-bold text-primary-foreground/70 uppercase tracking-wider">File Name</label>
                      <input
                        type="text"
                        placeholder="e.g. Grade 10 Math Paper 1"
                        className="w-full bg-card border border-border rounded-lg px-3 py-2 focus:ring-2 focus:ring-indigo-500 outline-none"
                        value={file.name}
                        onChange={(e) => updateFile(file.id, { name: e.target.value })}
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] font-bold text-primary-foreground/70 uppercase tracking-wider">Format</label>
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
                    <label className="text-[10px] font-bold text-primary-foreground/70 uppercase tracking-wider">Download URL (Optional - can be added later)</label>
                    <input
                      type="url"
                      placeholder="https://teacher.co.ke/wp-content/uploads/..."
                      className="w-full bg-card border border-border rounded-lg px-3 py-2 focus:ring-2 focus:ring-indigo-500 outline-none"
                      value={file.url}
                      onChange={(e) => updateFile(file.id, { url: e.target.value })}
                    />
                  </div>
                </div>
              ))}

              {data.files.length === 0 && (
                <div className="text-center py-12 border-2 border-dashed border-border rounded-2xl">
                  <p className="text-primary-foreground/70">No files added yet. Click "Add File" to begin.</p>
                </div>
              )}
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
              className="w-full bg-info text-white py-4 rounded-2xl font-bold text-lg flex items-center justify-center gap-3 hover:bg-info disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-lg shadow-indigo-200"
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
      <div className="mt-12">
        <h3 className="text-xl font-bold text-foreground mb-4 flex items-center gap-2">
          <History className="w-5 h-5 text-primary-foreground/70" /> Recent Resources
        </h3>

        {drafts.filter(d => d.type === "resource").length === 0 ? (
          <div className="text-center py-16 bg-card rounded-2xl border border-border border-dashed">
            <FileText className="w-12 h-12 text-primary-foreground/80 mx-auto mb-3" />
            <p className="text-primary-foreground/70 font-medium">
              You haven't generated any resources yet.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {[...drafts].filter(d => d.type === "resource").sort((a, b) => b.createdAt - a.createdAt).map((draft) => {
              const activeVersion = (draft.versions || []).find(v => v.id === draft.activeVersionId) || (draft.versions || [])[0];
              if (!activeVersion) return null;
              
              const publishedSites = (draft.versions || [])
                .filter(v => v && v.status === "published" && v.targetSiteId)
                .map(v => {
                  const site = settings.sites.find(s => s.id === v.targetSiteId);
                  return site?.name || site?.wpUrl.replace(/^https?:\/\//, '').replace(/\/$/, '') || "Unknown Site";
                });
              const uniquePublishedSites = Array.from(new Set(publishedSites));

              return (
                <div
                  key={draft.id}
                  className="bg-card rounded-2xl shadow-sm border border-border p-6 flex items-center justify-between hover:border-info/40 transition-all cursor-pointer group"
                  onClick={() => onEdit(draft)}
                >
                  <div className="flex-1 pr-6">
                    <div className="flex flex-wrap items-center gap-3 mb-2">
                      {((activeVersion as any)?.status || (draft as any)?.status || "draft") === "published" ? (
                        <span className="flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded uppercase tracking-wider">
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

                      <span className="text-[10px] font-bold text-primary-foreground/70 uppercase tracking-wider">
                        {new Date(activeVersion.createdAt).toLocaleDateString()}
                      </span>
                      {activeVersion.scheduledAt && (
                        <span className="text-[10px] font-bold text-info uppercase tracking-wider">
                          📅 {new Date(activeVersion.scheduledAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
                        </span>
                      )}
                      <span className="text-[10px] font-bold text-primary-foreground uppercase">
                        {(draft.versions || []).length} {(draft.versions || []).length === 1 ? 'Version' : 'Versions'}
                      </span>
                    </div>
                    <h4 className="text-lg font-bold text-foreground mb-1 group-hover:text-info transition-colors break-words">
                      {activeVersion.title}
                    </h4>
                    <p className="text-sm text-muted-foreground line-clamp-2 leading-relaxed">
                      {activeVersion.excerpt}
                    </p>
                  </div>

                  <div className="flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-2">
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (window.confirm("Are you sure you want to delete this resource draft?")) {
                          try {
                            const newDrafts = drafts.filter(d => d.id !== draft.id);
                            setDrafts(newDrafts);
                            if (auth.currentUser) {
                              const compressed = LZString.compressToUTF16(JSON.stringify(newDrafts));
                              await localforage.setItem(`drafts_${auth.currentUser.uid}`, compressed);
                            }
                          } catch (error) {
                            console.error("Failed to delete resource draft", error);
                          }
                        }
                      }}
                      className="w-10 h-10 rounded-full bg-destructive/10 flex items-center justify-center text-destructive hover:bg-destructive hover:text-white transition-colors"
                      title="Delete Draft"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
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
