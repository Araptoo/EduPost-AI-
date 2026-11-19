import React, { useState, useEffect } from "react";
import { 
  Upload, 
  Play, 
  CheckCircle2, 
  XCircle, 
  Loader2, 
  FileText, 
  ChevronRight,
  AlertCircle,
  Trash2,
  ExternalLink,
  Plus,
  X
} from "lucide-react";
import { 
  collection, 
  query, 
  onSnapshot, 
  doc, 
  setDoc, 
  deleteDoc,
  where,
  orderBy,
  limit
} from "firebase/firestore";
import { db, auth, handleFirestoreError, OperationType } from "../lib/firebase";
import { BulkJob, Persona, ArticleDraft, ArticleVersion, ApiOptimizationSettings, ArticleGenerationOptions } from "../types";
import { logActivity } from "../lib/activity";
import { generateEducationArticle } from "../lib/gemini";
import { DEFAULT_GENERATION_OPTIONS, POST_PURPOSE_PRESETS, WORD_LENGTH_PRESETS, countWordsFromHtml, getPurposeLabel } from "../lib/articlePresets";
import { PUBLICATION_SITES } from "../lib/editorialConfig";
import localforage from "localforage";
import { saveDraftsLocally } from "../lib/storage";

interface BulkGeneratorProps {
  isSuperAdmin: boolean;
  personas: Persona[];
  optimization?: ApiOptimizationSettings;
  drafts: ArticleDraft[];
  setDrafts: (d: ArticleDraft[]) => void;
}

// Helper to remove undefined values before saving to Firestore
const sanitizeForFirestore = (obj: any): any => {
  if (obj === undefined) return null;
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    return obj.map(item => sanitizeForFirestore(item));
  }
  const sanitized: any = {};
  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      sanitized[key] = sanitizeForFirestore(obj[key]);
    }
  }
  return sanitized;
};

export default function BulkGenerator({ isSuperAdmin, personas, optimization, drafts, setDrafts }: BulkGeneratorProps) {
  const [jobs, setJobs] = useState<BulkJob[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  
  const [topicsText, setTopicsText] = useState("");
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>("");
  const [formError, setFormError] = useState("");
  const [confirmDeleteJobId, setConfirmDeleteJobId] = useState<string | null>(null);
  const [generationOptions, setGenerationOptions] = useState<ArticleGenerationOptions>({
    ...DEFAULT_GENERATION_OPTIONS,
    siteName: "Teacher.co.ke",
  });

  useEffect(() => {
    if (!auth.currentUser) return;
    
    const q = isSuperAdmin 
      ? query(collection(db, "bulk_jobs"), orderBy("createdAt", "desc"), limit(10))
      : query(collection(db, "bulk_jobs"), where("userId", "==", auth.currentUser.uid), orderBy("createdAt", "desc"), limit(10));

    const unsubscribe = onSnapshot(q, (snap) => {
      const data = snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as BulkJob));
      setJobs(data);
      setLoading(false);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "bulk_jobs");
      setLoading(false);
    });
    return () => unsubscribe();
  }, [isSuperAdmin]);

  const handleCreateJob = async () => {
    setFormError("");
    if (!topicsText.trim()) {
      setFormError("Please enter at least one topic.");
      return;
    }

    const topics = topicsText.split("\n").map(t => t.trim()).filter(t => t.length > 0);
    if (topics.length === 0) {
      setFormError("Please enter at least one valid topic.");
      return;
    }

    try {
      const jobId = `bulk_${Date.now()}`;
      const newJob: BulkJob = {
        id: jobId,
        userId: auth.currentUser?.uid || "",
        topics,
        status: "pending",
        progress: 0,
        results: [],
        personaId: selectedPersonaId || undefined,
        generationOptions,
        estimatedCost: 0,
        createdAt: Date.now()
      };

      await setDoc(doc(db, "bulk_jobs", jobId), sanitizeForFirestore(newJob));
      await logActivity("bulk_job_create", `Created bulk job with ${topics.length} topics (${getPurposeLabel(generationOptions.purpose)}, ~${generationOptions.targetWordCount} words)`);
      
      setIsAdding(false);
      setTopicsText("");
      
      // Start processing (client-side for this demo)
      processJob(newJob);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, "bulk_jobs");
    }
  };

  const processJob = async (job: BulkJob) => {
    if (processing) return;
    setProcessing(true);

    const persona = personas.find(p => p.id === job.personaId);
    const personaInstructions = persona?.instructions;

    try {
      try {
        await setDoc(doc(db, "bulk_jobs", job.id), { status: "processing" }, { merge: true });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `bulk_jobs/${job.id}`);
        throw error;
      }

      const results: { topic: string; draftId?: string; error?: string }[] = [];
      let totalJobCost = 0;
      let runningDrafts = [...drafts];
      
      for (let i = 0; i < job.topics.length; i++) {
        const topic = job.topics[i];
        
        try {
          // Update progress
          const progress = Math.round(((i) / job.topics.length) * 100);
          try {
            await setDoc(doc(db, "bulk_jobs", job.id), { progress, results, estimatedCost: totalJobCost }, { merge: true });
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, `bulk_jobs/${job.id}`);
            // Don't throw here, just continue
          }

          // Generate Article with selected length/purpose/evergreen options
          const jobOpts = job.generationOptions || generationOptions;
          const article = await generateEducationArticle(topic, personaInstructions, optimization, jobOpts);
          
          if (article) {
            // Estimate cost for this single article
            const isPro = optimization?.level === "quality";
            const inputRate = isPro ? 3.5 / 1000000 : 0.075 / 1000000;
            const outputRate = isPro ? 10.5 / 1000000 : 0.30 / 1000000;
            const estInput = 1500 + (jobOpts.evergreenResearch ? 1800 : 0);
            const estOutput = Math.round(jobOpts.targetWordCount * 1.45) + 400;
            const estArticleCost = (estInput * inputRate) + (estOutput * outputRate);
            totalJobCost += estArticleCost;
            const draftId = `draft_${Date.now()}_${i}`;
            const versionId = `v_${Date.now()}_${i}`;
            
            const newVersion: ArticleVersion = {
              id: versionId,
              draftId,
              userId: auth.currentUser?.uid || "",
              versionNumber: 1,
              title: article.title,
              seoTitle: article.seoTitle || null,
              urlSlug: article.urlSlug || null,
              siteName: article.siteName || jobOpts.siteName || "Teacher.co.ke",
              faqs: article.faqs || [],
              content: article.content,
              excerpt: article.excerpt,
              seoKeywords: article.seoKeywords,
              tags: article.tags,
              categories: article.categories,
              scores: article.scores,
              featuredImageUrl: article.featuredImageUrl,
              createdAt: Date.now(),
              status: "draft",
              publishedUrl: "",
              targetSiteId: "",
              wpPostId: "",
              scheduledAt: null,
              socialMediaSnippets: article.socialMediaSnippets || [],
              personaId: job.personaId || "",
              postPurpose: jobOpts.purpose,
              lengthPreset: jobOpts.lengthPreset,
              targetWordCount: jobOpts.targetWordCount,
              wordCount: countWordsFromHtml(article.content),
              isEvergreen: jobOpts.evergreenResearch,
            };

            const newDraft: ArticleDraft = {
              id: draftId,
              userId: auth.currentUser?.uid || "",
              activeVersionId: versionId,
              type: "article",
              status: "draft",
              versions: [newVersion],
              imageSuggestions: article.imageSuggestions,
              uploadedImages: [],
              createdAt: Date.now()
            };

            // Save Draft & Version to localforage and Firestore
            try {
              const draftToSave: ArticleDraft = {
                ...newDraft,
                versions: [newVersion as ArticleVersion]
              };
              
              runningDrafts = [...runningDrafts, draftToSave];
              setDrafts(runningDrafts);
              if (auth.currentUser) {
                saveDraftsLocally(auth.currentUser.uid, runningDrafts);
              }

              // Sync to Firestore
              const draftRef = doc(db, "drafts", draftToSave.id);
              await setDoc(draftRef, sanitizeForFirestore(draftToSave));
            } catch (error) {
              console.error("Failed to save bulk draft", error);
              handleFirestoreError(error, OperationType.WRITE, `drafts/${newDraft.id}`);
              throw error;
            }

            results.push({ topic, draftId });
          } else {
            results.push({ topic, error: "Generation failed" });
          }
        } catch (err) {
          console.error(`Error processing topic: ${topic}`, err);
          results.push({ topic, error: err instanceof Error ? err.message : "Unknown error" });
        }
      }

      try {
        await setDoc(doc(db, "bulk_jobs", job.id), { 
          status: "completed", 
          progress: 100, 
          results,
          estimatedCost: totalJobCost
        }, { merge: true });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `bulk_jobs/${job.id}`);
      }
      
      await logActivity("bulk_job_complete", `Completed bulk job: ${job.id}`);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `bulk_jobs/${job.id}`);
      try {
        await setDoc(doc(db, "bulk_jobs", job.id), { status: "failed" }, { merge: true });
      } catch (e) {
        // Ignore secondary error
      }
    } finally {
      setProcessing(false);
    }
  };

  const handleDeleteJob = async (id: string) => {
    try {
      await deleteDoc(doc(db, "bulk_jobs", id));
      setConfirmDeleteJobId(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `bulk_jobs/${id}`);
    }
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
          <h2 className="text-2xl font-bold text-foreground">Bulk Article Generator</h2>
          <p className="text-muted-foreground text-sm">Generate dozens of articles at once from a list of topics.</p>
        </div>
        {!isAdding && (
          <button
            onClick={() => setIsAdding(true)}
            className="flex items-center justify-center gap-2 bg-primary hover:bg-primary-hover text-white px-4 py-2 rounded-xl font-bold transition-all shadow-lg shrink-0"
          >
            <Plus className="w-4 h-4" />
            New Bulk Job
          </button>
        )}
      </div>

      {isAdding && (
        <div className="bg-card rounded-3xl shadow-xl border border-border p-8 mb-8 animate-in fade-in slide-in-from-top-4 duration-300">
          <div className="flex items-center justify-between mb-6">
            <h3 className="text-lg font-bold text-foreground">Configure Bulk Job</h3>
            <button 
              onClick={() => setIsAdding(false)}
              className="text-muted-foreground hover:text-muted-foreground"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">Topics List (One per line)</label>
                <textarea
                  value={topicsText}
                  onChange={(e) => { setTopicsText(e.target.value); if (formError) setFormError(""); }}
                  placeholder="e.g. Grade 9 CBC Math Syllabus&#10;TSC Promotion List 2026&#10;New KNEC Exam Guidelines"
                  rows={10}
                  className="w-full bg-background border border-border rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all font-sans text-sm leading-relaxed"
                />
                {formError && (
                  <p className="text-xs text-destructive font-medium mt-2 flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    {formError}
                  </p>
                )}
              </div>
            </div>

            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">Site Voice</label>
                  <select
                    value={generationOptions.siteName || "Teacher.co.ke"}
                    onChange={(e) => setGenerationOptions((prev) => ({ ...prev, siteName: e.target.value }))}
                    className="w-full bg-background border border-border rounded-xl px-4 py-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
                  >
                    {PUBLICATION_SITES.map((s) => (
                      <option key={s.id} value={s.id}>{s.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">Writing Persona</label>
                  <select
                    value={selectedPersonaId}
                    onChange={(e) => setSelectedPersonaId(e.target.value)}
                    className="w-full bg-background border border-border rounded-xl px-4 py-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
                  >
                    <option value="">Fred Too (EduAuto E-E-A-T)</option>
                    {personas.map(p => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">Post Purpose</label>
                  <select
                    value={generationOptions.purpose}
                    onChange={(e) => {
                      const purpose = e.target.value as ArticleGenerationOptions["purpose"];
                      const preset = POST_PURPOSE_PRESETS.find((p) => p.id === purpose);
                      setGenerationOptions((prev) => ({
                        ...prev,
                        purpose,
                        lengthPreset: preset ? preset.defaultLengthPreset : prev.lengthPreset,
                        targetWordCount: preset ? preset.defaultWords : prev.targetWordCount,
                        evergreenResearch: preset ? preset.recommendEvergreen : prev.evergreenResearch,
                      }));
                    }}
                    className="w-full bg-background border border-border rounded-xl px-4 py-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
                  >
                    {POST_PURPOSE_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">Word Length</label>
                  <select
                    value={generationOptions.lengthPreset}
                    onChange={(e) => {
                      const lengthPreset = e.target.value as ArticleGenerationOptions["lengthPreset"];
                      const preset = WORD_LENGTH_PRESETS.find((l) => l.id === lengthPreset);
                      setGenerationOptions((prev) => ({
                        ...prev,
                        lengthPreset,
                        targetWordCount: preset && lengthPreset !== "custom" ? preset.words : prev.targetWordCount,
                        evergreenResearch: preset && preset.words >= 1500 ? true : prev.evergreenResearch,
                      }));
                    }}
                    className="w-full bg-background border border-border rounded-xl px-4 py-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
                  >
                    {WORD_LENGTH_PRESETS.map((l) => (
                      <option key={l.id} value={l.id}>{l.label} ({l.rangeLabel})</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 p-3.5 bg-background border border-border rounded-xl">
                <div>
                  <p className="text-xs font-bold text-foreground">Evergreen Factual Research &amp; SEO Compile</p>
                  <p className="text-[11px] text-muted-foreground">Compiles verified facts, comparison tables, and FAQs ({generationOptions.targetWordCount.toLocaleString()} words target)</p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setGenerationOptions((prev) => ({
                      ...prev,
                      evergreenResearch: !prev.evergreenResearch,
                      ...(!prev.evergreenResearch && prev.targetWordCount < 1500
                        ? { lengthPreset: "detailed", targetWordCount: 1600 }
                        : {}),
                    }))
                  }
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition-all ${
                    generationOptions.evergreenResearch
                      ? "bg-emerald-600 text-white"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {generationOptions.evergreenResearch ? "Enabled" : "Disabled"}
                </button>
              </div>

              <div className="bg-warning/10 border border-warning/20 rounded-2xl p-4 flex gap-3">
                <AlertCircle className="w-5 h-5 text-warning shrink-0" />
                <div className="text-xs text-warning leading-relaxed">
                  <p className="font-bold mb-1">Important Note:</p>
                  Bulk generation can take several minutes depending on the number of topics. Do not close this tab while processing is active.
                </div>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-3 mt-8 pt-6 border-t border-border">
            <button
              onClick={() => setIsAdding(false)}
              className="px-6 py-2 rounded-xl font-bold text-muted-foreground hover:bg-background transition-all"
            >
              Cancel
            </button>
            <button
              onClick={handleCreateJob}
              disabled={processing}
              className="flex items-center gap-2 bg-emerald-500 hover:bg-emerald-600 text-white px-8 py-2 rounded-xl font-bold transition-all shadow-lg shadow-emerald-500/20 disabled:opacity-50"
            >
              {processing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
              Start Bulk Generation
            </button>
          </div>
        </div>
      )}

      <div className="space-y-4">
        {jobs.map((job) => (
          <div 
            key={job.id}
            className="bg-card rounded-2xl border border-border p-6 hover:shadow-md transition-all"
          >
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-4">
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                  job.status === "completed" ? "bg-emerald-100 text-emerald-600" :
                  job.status === "failed" ? "bg-destructive/10 text-destructive" :
                  "bg-muted text-muted-foreground"
                }`}>
                  {job.status === "completed" ? <CheckCircle2 className="w-5 h-5" /> :
                   job.status === "failed" ? <XCircle className="w-5 h-5" /> :
                   <Loader2 className={`w-5 h-5 ${job.status === "processing" ? "animate-spin" : ""}`} />}
                </div>
                <div>
                  <h4 className="font-bold text-foreground">Bulk Job: {new Date(job.createdAt).toLocaleDateString()}</h4>
                  <p className="text-xs text-muted-foreground">
                    {job.topics.length} topics • {job.status.toUpperCase()} • Est. Cost: ${job.estimatedCost?.toFixed(4) || "0.0000"}
                  </p>
                </div>
              </div>
              {confirmDeleteJobId === job.id ? (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleDeleteJob(job.id)}
                    className="px-2.5 py-1 bg-destructive text-white text-xs font-bold rounded-lg hover:bg-destructive/90 transition-colors"
                  >
                    Confirm
                  </button>
                  <button
                    onClick={() => setConfirmDeleteJobId(null)}
                    className="px-2.5 py-1 bg-muted text-muted-foreground text-xs font-bold rounded-lg hover:text-foreground transition-colors"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setConfirmDeleteJobId(job.id)}
                  className="p-2 text-muted-foreground hover:text-destructive transition-colors"
                  title="Delete Job Record"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="w-full bg-muted h-2 rounded-full overflow-hidden mb-4">
              <div 
                className={`h-full transition-all duration-500 ${
                  job.status === "failed" ? "bg-destructive" : "bg-emerald-500"
                }`}
                style={{ width: `${job.progress}%` }}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
              {job.results.map((res, idx) => (
                <div key={idx} className="flex items-center justify-between bg-background px-3 py-2 rounded-lg border border-border">
                  <span className="text-xs font-medium text-muted-foreground truncate flex-1 mr-2">{res.topic}</span>
                  {res.draftId ? (
                    <span className="text-[10px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded font-bold">READY</span>
                  ) : res.error ? (
                    <span className="text-[10px] bg-destructive/10 text-destructive px-1.5 py-0.5 rounded font-bold">ERROR</span>
                  ) : (
                    <span className="text-[10px] bg-muted-hover text-muted-foreground px-1.5 py-0.5 rounded font-bold italic">WAITING</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}

        {jobs.length === 0 && !isAdding && (
          <div className="py-20 text-center bg-card rounded-3xl border border-dashed border-border-dark">
            <div className="w-16 h-16 bg-background rounded-2xl flex items-center justify-center mx-auto mb-4">
              <FileText className="w-8 h-8 text-muted-foreground" />
            </div>
            <h3 className="text-lg font-bold text-foreground mb-1">No Bulk Jobs</h3>
            <p className="text-muted-foreground text-sm mb-6">Create a bulk job to generate multiple articles at once.</p>
            <button
              onClick={() => setIsAdding(true)}
              className="inline-flex items-center gap-2 text-emerald-500 font-bold hover:underline"
            >
              <Plus className="w-4 h-4" />
              Start New Job
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
