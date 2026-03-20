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
import { BulkJob, Persona, ArticleDraft, ArticleVersion, ApiOptimizationSettings } from "../types";
import { logActivity } from "../lib/activity";
import { generateEducationArticle } from "../lib/gemini";

interface BulkGeneratorProps {
  isSuperAdmin: boolean;
  personas: Persona[];
  optimization?: ApiOptimizationSettings;
}

export default function BulkGenerator({ isSuperAdmin, personas, optimization }: BulkGeneratorProps) {
  const [jobs, setJobs] = useState<BulkJob[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  
  const [topicsText, setTopicsText] = useState("");
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>("");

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
    if (!topicsText.trim()) {
      alert("Please enter at least one topic.");
      return;
    }

    const topics = topicsText.split("\n").map(t => t.trim()).filter(t => t.length > 0);
    if (topics.length === 0) return;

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
        createdAt: Date.now()
      };

      await setDoc(doc(db, "bulk_jobs", jobId), newJob);
      await logActivity("bulk_job_create", `Created bulk job with ${topics.length} topics`);
      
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
      
      for (let i = 0; i < job.topics.length; i++) {
        const topic = job.topics[i];
        
        try {
          // Update progress
          const progress = Math.round(((i) / job.topics.length) * 100);
          try {
            await setDoc(doc(db, "bulk_jobs", job.id), { progress, results }, { merge: true });
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, `bulk_jobs/${job.id}`);
            // Don't throw here, just continue
          }

          // Generate Article
          const article = await generateEducationArticle(topic, personaInstructions, optimization);
          
          if (article) {
            const draftId = `draft_${Date.now()}_${i}`;
            const versionId = `v_${Date.now()}_${i}`;
            
            const newVersion: ArticleVersion = {
              id: versionId,
              draftId,
              userId: auth.currentUser?.uid || "",
              versionNumber: 1,
              title: article.title,
              content: article.content,
              excerpt: article.excerpt,
              seoKeywords: article.seoKeywords,
              tags: article.tags,
              categories: article.categories,
              scores: article.scores,
              featuredImageUrl: article.featuredImageUrl,
              createdAt: Date.now()
            };

            const newDraft: ArticleDraft = {
              id: draftId,
              userId: auth.currentUser?.uid || "",
              activeVersionId: versionId,
              versions: [newVersion],
              imageSuggestions: article.imageSuggestions,
              uploadedImages: [],
              status: "draft",
              createdAt: Date.now()
            };

            // Save Draft & Version
            try {
              await setDoc(doc(db, "drafts", draftId), {
                id: newDraft.id,
                userId: newDraft.userId,
                activeVersionId: newDraft.activeVersionId,
                status: newDraft.status,
                createdAt: newDraft.createdAt
              });
              await setDoc(doc(db, "drafts", draftId, "versions", versionId), newVersion);
            } catch (error) {
              handleFirestoreError(error, OperationType.WRITE, `drafts/${draftId}`);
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
          results 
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
    if (!window.confirm("Delete this job record?")) return;
    try {
      await deleteDoc(doc(db, "bulk_jobs", id));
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
          <h2 className="text-2xl font-bold text-slate-900">Bulk Article Generator</h2>
          <p className="text-slate-500 text-sm">Generate dozens of articles at once from a list of topics.</p>
        </div>
        {!isAdding && (
          <button
            onClick={() => setIsAdding(true)}
            className="flex items-center justify-center gap-2 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-xl font-bold transition-all shadow-lg shrink-0"
          >
            <Plus className="w-4 h-4" />
            New Bulk Job
          </button>
        )}
      </div>

      {isAdding && (
        <div className="bg-white rounded-3xl shadow-xl border border-slate-200 p-8 mb-8 animate-in fade-in slide-in-from-top-4 duration-300">
          <div className="flex items-center justify-between mb-6">
            <h3 className="text-lg font-bold text-slate-900">Configure Bulk Job</h3>
            <button 
              onClick={() => setIsAdding(false)}
              className="text-slate-400 hover:text-slate-600"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-widest mb-2">Topics List (One per line)</label>
                <textarea
                  value={topicsText}
                  onChange={(e) => setTopicsText(e.target.value)}
                  placeholder="e.g. Grade 9 CBC Math Syllabus&#10;TSC Promotion List 2026&#10;New KNEC Exam Guidelines"
                  rows={10}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all font-sans text-sm leading-relaxed"
                />
              </div>
            </div>

            <div className="space-y-6">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-widest mb-2">Select Writing Persona</label>
                <select
                  value={selectedPersonaId}
                  onChange={(e) => setSelectedPersonaId(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
                >
                  <option value="">Default (Professional Journalist)</option>
                  {personas.map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>

              <div className="bg-amber-50 border border-amber-100 rounded-2xl p-4 flex gap-3">
                <AlertCircle className="w-5 h-5 text-amber-500 shrink-0" />
                <div className="text-xs text-amber-800 leading-relaxed">
                  <p className="font-bold mb-1">Important Note:</p>
                  Bulk generation can take several minutes depending on the number of topics. Do not close this tab while processing is active.
                </div>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-3 mt-8 pt-6 border-t border-slate-100">
            <button
              onClick={() => setIsAdding(false)}
              className="px-6 py-2 rounded-xl font-bold text-slate-500 hover:bg-slate-50 transition-all"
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
            className="bg-white rounded-2xl border border-slate-200 p-6 hover:shadow-md transition-all"
          >
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-4">
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                  job.status === "completed" ? "bg-emerald-100 text-emerald-600" :
                  job.status === "failed" ? "bg-red-100 text-red-600" :
                  "bg-slate-100 text-slate-600"
                }`}>
                  {job.status === "completed" ? <CheckCircle2 className="w-5 h-5" /> :
                   job.status === "failed" ? <XCircle className="w-5 h-5" /> :
                   <Loader2 className={`w-5 h-5 ${job.status === "processing" ? "animate-spin" : ""}`} />}
                </div>
                <div>
                  <h4 className="font-bold text-slate-900">Bulk Job: {new Date(job.createdAt).toLocaleDateString()}</h4>
                  <p className="text-xs text-slate-500">{job.topics.length} topics • {job.status.toUpperCase()}</p>
                </div>
              </div>
              <button
                onClick={() => handleDeleteJob(job.id)}
                className="p-2 text-slate-400 hover:text-red-500 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>

            <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden mb-4">
              <div 
                className={`h-full transition-all duration-500 ${
                  job.status === "failed" ? "bg-red-500" : "bg-emerald-500"
                }`}
                style={{ width: `${job.progress}%` }}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
              {job.results.map((res, idx) => (
                <div key={idx} className="flex items-center justify-between bg-slate-50 px-3 py-2 rounded-lg border border-slate-100">
                  <span className="text-xs font-medium text-slate-700 truncate flex-1 mr-2">{res.topic}</span>
                  {res.draftId ? (
                    <span className="text-[10px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded font-bold">READY</span>
                  ) : res.error ? (
                    <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded font-bold">ERROR</span>
                  ) : (
                    <span className="text-[10px] bg-slate-200 text-slate-500 px-1.5 py-0.5 rounded font-bold italic">WAITING</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}

        {jobs.length === 0 && !isAdding && (
          <div className="py-20 text-center bg-white rounded-3xl border border-dashed border-slate-300">
            <div className="w-16 h-16 bg-slate-50 rounded-2xl flex items-center justify-center mx-auto mb-4">
              <FileText className="w-8 h-8 text-slate-300" />
            </div>
            <h3 className="text-lg font-bold text-slate-900 mb-1">No Bulk Jobs</h3>
            <p className="text-slate-500 text-sm mb-6">Create a bulk job to generate multiple articles at once.</p>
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
