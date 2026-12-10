import { doc, getDoc, setDoc } from "firebase/firestore";
import { db, handleFirestoreError, OperationType, sanitizeForFirestore } from "./firebase";
import {
  ArticleDraft,
  ArticleVersion,
  BackgroundBulkJob,
  CompetitorGapReport,
} from "../types";
import { countWordsFromHtml } from "./articlePresets";
import { normalizeContentScores } from "./editorialConfig";
import { saveDraftsLocally } from "./storage";

export async function fetchBackgroundBulkJobs(
  userId: string,
  isSuperAdmin = false
): Promise<BackgroundBulkJob[]> {
  if (!userId) return [];
  const res = await fetch(
    `/api/bulk-jobs?userId=${encodeURIComponent(userId)}&all=${isSuperAdmin ? "true" : "false"}`
  );
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.jobs) ? data.jobs : [];
}

/**
 * Marks matching topics in a saved Competitor Gap Report as "queued" ("In Bulk") once a Bulk Job is actually created.
 */
export async function markGapTopicsQueued(
  userId: string,
  reportId: string,
  topics: string[],
  bulkJobId?: string
): Promise<void> {
  if (!userId || !reportId || topics.length === 0) return;

  const normalizedSet = new Set(topics.map((t) => t.trim().toLowerCase()).filter(Boolean));
  const storageKey = `eduauto_gap_reports_${userId}`;

  const updateReport = (report: CompetitorGapReport): CompetitorGapReport => {
    let changed = false;
    const now = Date.now();
    const updatedGaps = report.gaps.map((g) => {
      if (normalizedSet.has(g.topic.trim().toLowerCase()) && g.status !== "addressed") {
        if (g.status !== "queued" || (bulkJobId && g.bulkJobId !== bulkJobId)) {
          changed = true;
          return {
            ...g,
            status: "queued" as const,
            bulkJobId: bulkJobId || g.bulkJobId,
            updatedAt: now,
          };
        }
      }
      return g;
    });
    return changed ? { ...report, gaps: updatedGaps, updatedAt: now } : report;
  };

  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const list = JSON.parse(raw) as CompetitorGapReport[];
      if (Array.isArray(list)) {
        const nextList = list.map((r) => (r.id === reportId ? updateReport(r) : r));
        localStorage.setItem(storageKey, JSON.stringify(nextList));
      }
    }
  } catch {
    // ignore local cache update errors
  }

  try {
    const reportRef = doc(db, "gap_reports", reportId);
    const snap = await getDoc(reportRef);
    if (snap.exists()) {
      const report = snap.data() as CompetitorGapReport;
      const updated = updateReport(report);
      if (updated !== report) {
        await setDoc(reportRef, sanitizeForFirestore(updated));
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `gap_reports/${reportId}`);
  }
}

/**
 * Marks matching topics in a saved Competitor Gap Report as addressed once their article is generated.
 */
export async function markGapTopicsAddressed(
  userId: string,
  reportId: string,
  matches: { topic: string; draftId?: string }[]
): Promise<void> {
  if (!userId || !reportId || matches.length === 0) return;

  const storageKey = `eduauto_gap_reports_${userId}`;
  const updateReport = (report: CompetitorGapReport): CompetitorGapReport => {
    let changed = false;
    const now = Date.now();
    const updatedGaps = report.gaps.map((g) => {
      const match = matches.find(
        (m) => m.topic.trim().toLowerCase() === g.topic.trim().toLowerCase()
      );
      if (match && (g.status !== "addressed" || (match.draftId && !g.draftId))) {
        changed = true;
        return {
          ...g,
          status: "addressed" as const,
          draftId: match.draftId || g.draftId,
          updatedAt: now,
        };
      }
      return g;
    });
    return changed ? { ...report, gaps: updatedGaps, updatedAt: now } : report;
  };

  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const list = JSON.parse(raw) as CompetitorGapReport[];
      if (Array.isArray(list)) {
        const nextList = list.map((r) => (r.id === reportId ? updateReport(r) : r));
        localStorage.setItem(storageKey, JSON.stringify(nextList));
      }
    }
  } catch {
    // ignore local cache update errors
  }

  try {
    const reportRef = doc(db, "gap_reports", reportId);
    const snap = await getDoc(reportRef);
    if (snap.exists()) {
      const report = snap.data() as CompetitorGapReport;
      const updated = updateReport(report);
      if (updated !== report) {
        await setDoc(reportRef, sanitizeForFirestore(updated));
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `gap_reports/${reportId}`);
  }
}

let inFlightSyncPromise: Promise<{ jobs: BackgroundBulkJob[]; newlySyncedCount: number }> | null = null;

/**
 * Idempotently syncs any completed server-side background bulk articles into localforage + Firestore drafts.
 */
export async function syncBackgroundJobsToDrafts(params: {
  userId: string;
  isSuperAdmin?: boolean;
  currentDrafts: ArticleDraft[];
  onDraftsUpdated?: (nextDrafts: ArticleDraft[]) => void;
  onMergeDrafts?: (newDrafts: ArticleDraft[]) => void;
}): Promise<{ jobs: BackgroundBulkJob[]; newlySyncedCount: number }> {
  if (inFlightSyncPromise) {
    return inFlightSyncPromise;
  }

  inFlightSyncPromise = (async () => {
    const { userId, isSuperAdmin = false, currentDrafts, onDraftsUpdated, onMergeDrafts } = params;
    const jobs = await fetchBackgroundBulkJobs(userId, isSuperAdmin);
    if (jobs.length === 0) return { jobs, newlySyncedCount: 0 };

    let workingDrafts = [...currentDrafts];
    const newlyCreatedDrafts: ArticleDraft[] = [];
    const updatedJobs: BackgroundBulkJob[] = [...jobs];

    for (let jIdx = 0; jIdx < updatedJobs.length; jIdx++) {
      const job = updatedJobs[jIdx];
      if (job.userId !== userId) continue;

      const toMark: { index: number; draftId: string }[] = [];
      const addressedMatches: { topic: string; draftId: string }[] = [];

      for (const item of job.results || []) {
        if (item.status !== "done" || item.syncedDraftId || !item.article) continue;

        const deterministicDraftId = `draft_${job.id}_${item.index}`;
        const existing = workingDrafts.find((d) => d.id === deterministicDraftId);
        let draftToPersist = existing;

        if (!draftToPersist) {
          const versionId = `v_${job.id}_${item.index}`;
          const art = item.article;
          const jobOpts = job.generationOptions;
          const batchItem = job.batchItems?.[item.index];
          const now = Date.now();
          const resolvedPostPurpose =
            batchItem?.postType === "news"
              ? "news_brief"
              : batchItem?.postType === "how_to"
                ? "how_to_guide"
                : batchItem?.postType === "evergreen"
                  ? "evergreen_pillar"
                  : jobOpts?.purpose || null;
          const resolvedStatus: "draft" | "scheduled" | "published" =
            item.wpStatus === "published"
              ? "published"
              : item.wpStatus === "scheduled"
                ? "scheduled"
                : "draft";
          const resolvedSiteId = batchItem?.targetSiteId || jobOpts?.targetSiteId || "";

          const newVersion: ArticleVersion = {
            id: versionId,
            draftId: deterministicDraftId,
            userId,
            versionNumber: 1,
            title: art.title,
            seoTitle: art.seoTitle || null,
            urlSlug: art.urlSlug || null,
            siteName: art.siteName || batchItem?.siteName || jobOpts?.siteName || "Teacher.co.ke",
            faqs: art.faqs || [],
            content: art.content,
            articleMarkdown: art.articleMarkdown || null,
            publisherId: art.publisherId || job.publisherId || null,
            publisherName: art.publisherName || null,
            excerpt: art.excerpt,
            seoKeywords: art.seoKeywords || [],
            tags: art.tags || [],
            categories: art.categories || [],
            scores: normalizeContentScores(art.scores),
            ...(item.liveAudit ? { liveAudit: item.liveAudit } : {}),
            featuredImageUrl: null,
            createdAt: now,
            status: resolvedStatus,
            publishedUrl: item.publishedUrl || "",
            targetSiteId: resolvedSiteId,
            wpPostId: item.wpPostId || "",
            scheduledAt: item.scheduledAtMs ?? batchItem?.scheduledAtMs ?? null,
            socialMediaSnippets: art.socialMediaSnippets || [],
            personaId: job.personaId || "",
            postPurpose: resolvedPostPurpose,
            lengthPreset: jobOpts?.lengthPreset || null,
            targetWordCount: batchItem?.targetWordCount || jobOpts?.targetWordCount || null,
            wordCount: art.wordCount || countWordsFromHtml(art.content),
            isEvergreen: Boolean(jobOpts?.evergreenResearch),
          };

          draftToPersist = {
            id: deterministicDraftId,
            userId,
            activeVersionId: versionId,
            type: "article",
            status: resolvedStatus,
            ...(item.publishedUrl ? { publishedUrl: item.publishedUrl } : {}),
            targetSiteId: resolvedSiteId || null,
            versions: [newVersion],
            imageSuggestions: art.imageSuggestions || [],
            uploadedImages: [],
            createdAt: now,
            bulkJobId: job.id,
            generationSource: "bulk_background",
            sourceTopic: item.topic,
            ...(job.sourceGapReportId ? { sourceGapReportId: job.sourceGapReportId } : {}),
          };

          workingDrafts = [...workingDrafts, draftToPersist];
          newlyCreatedDrafts.push(draftToPersist);
        }

        let firestorePersisted = false;
        try {
          await setDoc(
            doc(db, "drafts", deterministicDraftId),
            sanitizeForFirestore(draftToPersist)
          );
          firestorePersisted = true;
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, `drafts/${deterministicDraftId}`);
        }

        if (firestorePersisted) {
          toMark.push({ index: item.index, draftId: deterministicDraftId });
          addressedMatches.push({ topic: item.topic, draftId: deterministicDraftId });
        }
      }

      if (toMark.length > 0) {
        try {
          const res = await fetch(`/api/bulk-jobs/${encodeURIComponent(job.id)}/mark-synced`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ userId, syncedItems: toMark, isSuperAdmin }),
          });
          if (res.ok) {
            const data = await res.json().catch(() => ({}));
            if (data.job) {
              updatedJobs[jIdx] = data.job;
            }
          }
        } catch {
          // retry on next poll
        }

        if (job.sourceGapReportId && addressedMatches.length > 0) {
          await markGapTopicsAddressed(userId, job.sourceGapReportId, addressedMatches);
        }
      }
    }

    if (newlyCreatedDrafts.length > 0) {
      if (onMergeDrafts) {
        onMergeDrafts(newlyCreatedDrafts);
      } else {
        saveDraftsLocally(userId, workingDrafts);
        onDraftsUpdated?.(workingDrafts);
      }
    }

    return { jobs: updatedJobs, newlySyncedCount: newlyCreatedDrafts.length };
  })().finally(() => {
    inFlightSyncPromise = null;
  });

  return inFlightSyncPromise;
}
