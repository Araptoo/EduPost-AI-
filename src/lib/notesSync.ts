import { doc, setDoc } from "firebase/firestore";
import { db, handleFirestoreError, OperationType, sanitizeForFirestore } from "./firebase";
import {
  ArticleDraft,
  ArticleVersion,
  NotesCurriculumHierarchy,
  NotesExtractionSession,
  NotesGenerationJob,
  NotesPublishDestinationConfig,
  NotesSplitMode,
  UploadedImageMetadata,
  WPSite,
} from "../types";
import { countWordsFromHtml } from "./articlePresets";
import { normalizeContentScores } from "./editorialConfig";
import { recordPublishedUrlInCatalog } from "./publishedCatalog";
import { saveDraftsLocally } from "./storage";

async function parseApiJson(res: Response): Promise<any> {
  const raw = await res.text().catch(() => "");
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { _nonJsonError: raw.slice(0, 200) };
  }
}

export async function extractNotesDocumentApi(params: {
  userId: string;
  file: File;
  levelOverride?: string;
  subjectOverride?: string;
  resourceTypeOverride?: string;
  schoolLevelOverride?: string;
  splitMode?: NotesSplitMode;
  autoMergeShortUnits?: boolean;
  autoMergeMinWords?: number;
}): Promise<NotesExtractionSession> {
  const form = new FormData();
  form.append("file", params.file);
  form.append("userId", params.userId);
  if (params.levelOverride?.trim()) form.append("level", params.levelOverride.trim());
  if (params.subjectOverride?.trim()) form.append("subject", params.subjectOverride.trim());
  if (params.resourceTypeOverride?.trim()) form.append("resourceType", params.resourceTypeOverride.trim());
  if (params.schoolLevelOverride?.trim()) form.append("schoolLevel", params.schoolLevelOverride.trim());
  if (params.splitMode) form.append("splitMode", params.splitMode);
  if (typeof params.autoMergeShortUnits === "boolean") {
    form.append("autoMergeShortUnits", params.autoMergeShortUnits ? "true" : "false");
  }
  if (typeof params.autoMergeMinWords === "number") {
    form.append("autoMergeMinWords", String(params.autoMergeMinWords));
  }

  const res = await fetch("/api/notes/extract", {
    method: "POST",
    body: form,
  });
  const data = await parseApiJson(res);
  if (!res.ok) {
    throw new Error(data?.error || "Failed to extract document notes.");
  }
  if (!data?.session?.id) {
    throw new Error("Server returned an incomplete extraction session.");
  }
  return data.session as NotesExtractionSession;
}

export async function listNotesSessionsApi(
  userId: string,
  isSuperAdmin = false
): Promise<NotesExtractionSession[]> {
  if (!userId) return [];
  const res = await fetch(
    `/api/notes/sessions?userId=${encodeURIComponent(userId)}&all=${isSuperAdmin ? "true" : "false"}`
  );
  if (!res.ok) return [];
  const data = await parseApiJson(res);
  return Array.isArray(data?.sessions)
    ? data.sessions.filter((s: any): s is NotesExtractionSession => Boolean(s && s.id))
    : [];
}

export async function updateNotesSessionApi(params: {
  sessionId: string;
  userId: string;
  isSuperAdmin?: boolean;
  level?: string;
  subject?: string;
  hierarchy?: Partial<NotesCurriculumHierarchy>;
  units?: {
    id: string;
    title?: string;
    slug?: string;
    strandTitle?: string;
    menuOrder?: number;
    selected?: boolean;
  }[];
  mergeUnitIdWithPrevious?: string;
  autoMergeMinWords?: number;
}): Promise<NotesExtractionSession> {
  const res = await fetch(`/api/notes/sessions/${encodeURIComponent(params.sessionId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Failed to update notes outline.");
  if (!data?.session?.id) {
    throw new Error("Server returned an incomplete session update.");
  }
  return data.session as NotesExtractionSession;
}

export async function fetchNotesJobsApi(
  userId: string,
  isSuperAdmin = false
): Promise<NotesGenerationJob[]> {
  if (!userId) return [];
  const res = await fetch(
    `/api/notes-jobs?userId=${encodeURIComponent(userId)}&all=${isSuperAdmin ? "true" : "false"}`
  );
  if (!res.ok) return [];
  const data = await parseApiJson(res);
  return Array.isArray(data?.jobs)
    ? data.jobs.filter((j: any): j is NotesGenerationJob => Boolean(j && j.id))
    : [];
}

export async function createNotesJobApi(payload: {
  userId: string;
  sessionId: string;
  siteName: string;
  targetSiteId?: string;
  urlBasePrefix?: string;
  destination?: NotesPublishDestinationConfig;
  hierarchy?: NotesCurriculumHierarchy;
  publishMode?: "draft" | "publish";
  publisherId?: string;
  publisherProfile?: any;
  personaId?: string;
  personaInstructions?: string;
  modelMode?: "balanced" | "quality" | "cost";
  optimization?: any;
}): Promise<NotesGenerationJob> {
  const res = await fetch("/api/notes-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await parseApiJson(res);
  if (!res.ok) throw new Error(data?.error || "Failed to start Notes-to-Posts generation job.");
  if (!data?.job?.id) {
    throw new Error("Server returned an incomplete job record.");
  }
  return data.job as NotesGenerationJob;
}

export async function cancelNotesJobApi(
  jobId: string,
  userId: string,
  isSuperAdmin = false
): Promise<NotesGenerationJob | null> {
  const res = await fetch(`/api/notes-jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, isSuperAdmin }),
  });
  if (!res.ok) return null;
  const data = await parseApiJson(res);
  return data?.job?.id ? (data.job as NotesGenerationJob) : null;
}

export async function deleteNotesJobApi(
  jobId: string,
  userId: string,
  isSuperAdmin = false
): Promise<boolean> {
  const res = await fetch(
    `/api/notes-jobs/${encodeURIComponent(jobId)}?userId=${encodeURIComponent(userId)}&isSuperAdmin=${isSuperAdmin ? "true" : "false"}`,
    { method: "DELETE" }
  );
  return res.ok;
}

export async function publishNotesSeriesToWpApi(params: {
  jobId: string;
  userId: string;
  wpSite: WPSite;
  publishStatus: "draft" | "publish";
  unitIds?: string[];
  destinationOverride?: Partial<NotesPublishDestinationConfig>;
  hierarchyOverride?: Partial<NotesCurriculumHierarchy>;
  isSuperAdmin?: boolean;
}): Promise<{
  job: NotesGenerationJob;
  publishedCount: number;
  failedCount: number;
  errors: string[];
}> {
  const res = await fetch(`/api/notes-jobs/${encodeURIComponent(params.jobId)}/publish-wp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      userId: params.userId,
      wpSite: params.wpSite,
      publishStatus: params.publishStatus,
      unitIds: params.unitIds,
      destinationOverride: params.destinationOverride,
      hierarchyOverride: params.hierarchyOverride,
      isSuperAdmin: params.isSuperAdmin,
    }),
  });
  const data = await parseApiJson(res);
  if (!res.ok) {
    throw new Error(
      data?.error ||
        (res.status === 504 || res.status === 502
          ? "WordPress publishing timed out on the gateway, though posts may still be saving on the server. Refreshing batch status..."
          : `Failed to publish curriculum series to WordPress (HTTP ${res.status}).`)
    );
  }
  let resolvedJob: NotesGenerationJob | undefined = data?.job?.id ? data.job : undefined;
  if (!resolvedJob) {
    const latestJobs = await fetchNotesJobsApi(params.userId, Boolean(params.isSuperAdmin));
    resolvedJob = latestJobs.find((j) => j.id === params.jobId);
  }
  if (!resolvedJob) {
    throw new Error("WordPress publish finished, but the updated job payload was missing.");
  }
  return {
    job: resolvedJob,
    publishedCount: Number(data?.publishedCount ?? 0),
    failedCount: Number(data?.failedCount ?? 0),
    errors: Array.isArray(data?.errors) ? data.errors : [],
  };
}

let inFlightNotesSync: Promise<{ jobs: NotesGenerationJob[]; newlySyncedCount: number }> | null = null;

/**
 * Idempotently syncs completed Notes-to-Posts units into Firestore drafts + localforage
 * so each generated sub-strand lesson can be reviewed/edited in ArticleEditor or tracked in Dashboard.
 */
export async function syncNotesJobsToDrafts(params: {
  userId: string;
  isSuperAdmin?: boolean;
  currentDrafts: ArticleDraft[];
  onDraftsUpdated?: (nextDrafts: ArticleDraft[]) => void;
  onMergeDrafts?: (newDrafts: ArticleDraft[]) => void;
}): Promise<{ jobs: NotesGenerationJob[]; newlySyncedCount: number }> {
  if (inFlightNotesSync) return inFlightNotesSync;

  inFlightNotesSync = (async () => {
    const { userId, isSuperAdmin = false, currentDrafts, onDraftsUpdated, onMergeDrafts } = params;
    const jobs = await fetchNotesJobsApi(userId, isSuperAdmin);
    if (jobs.length === 0) return { jobs, newlySyncedCount: 0 };

    let workingDrafts = [...currentDrafts];
    const newlyChangedDrafts: ArticleDraft[] = [];
    const updatedJobs = [...jobs];

    for (let jIdx = 0; jIdx < updatedJobs.length; jIdx++) {
      const job = updatedJobs[jIdx];
      if (job.userId !== userId && !isSuperAdmin) continue;

      const toMark: { unitId: string; draftId: string }[] = [];

      for (const item of job.results || []) {
        if (item.status !== "done" || !item.contentHtml) continue;

        const deterministicDraftId = `ndraft_${job.id}_${item.index}`.slice(0, 90);
        const existing = workingDrafts.find((d) => d.id === deterministicDraftId);

        const isLivePermalink = Boolean(
          item.publishedUrl &&
            !item.publishedUrl.includes("?p=") &&
            !item.publishedUrl.includes("&p=") &&
            !item.publishedUrl.includes("&preview=true")
        );
        const draftStatus: "draft" | "published" = isLivePermalink ? "published" : "draft";

        const existingActiveVer = existing
          ? (existing.versions || []).find((v) => v.id === existing.activeVersionId) ||
            (existing.versions || [])[0]
          : undefined;
        const serverSyncVersionTs = item.lastWpSyncAt || 0;
        const contentUpdatedOnServer = Boolean(
          serverSyncVersionTs > 0 &&
            existingActiveVer &&
            (existingActiveVer.createdAt || 0) < serverSyncVersionTs
        );

        const needsUpdate =
          !existing ||
          !item.syncedDraftId ||
          existing.status !== draftStatus ||
          contentUpdatedOnServer ||
          (item.publishedUrl && existing.publishedUrl !== item.publishedUrl) ||
          (item.wpPostId && existing.wpPostId !== item.wpPostId);

        if (!needsUpdate) continue;

        const now = Date.now();
        const versionId = `nv_${job.id}_${item.index}`.slice(0, 90);
        const categories = Array.from(
          new Set(
            (item.hierarchyChain && item.hierarchyChain.length > 0
              ? item.hierarchyChain
              : [item.primaryCategory, ...(item.secondaryCategories || [])]
            ).filter((c): c is string => typeof c === "string" && c.trim().length > 0)
          )
        );

        const uploadedImages: UploadedImageMetadata[] = (item.mediaPlacements || [])
          .slice(0, 45)
          .map((mp) => ({
            id: mp.mediaId,
            url: mp.wpMediaUrl || mp.url,
            name: mp.seoFileName,
            alt: mp.altText,
            caption: mp.caption,
            seoFileName: mp.seoFileName,
            optimized: true,
            mimeType: "image/webp",
          }));

        const version: ArticleVersion = {
          id: existing?.activeVersionId || versionId,
          draftId: deterministicDraftId,
          userId: job.userId,
          versionNumber: 1,
          title: item.title.slice(0, 480),
          seoTitle: item.seoTitle || null,
          urlSlug: item.slug,
          siteName: job.siteName || "Teacher.co.ke",
          faqs: item.faqs || [],
          content: item.contentHtml,
          publisherId: job.publisherId || null,
          publisherName: job.publisherName || null,
          excerpt: item.metaDescription || item.excerpt || "",
          seoKeywords: item.seoKeywords || [],
          tags: item.tags || [],
          categories,
          scores: normalizeContentScores(item.scores),
          featuredImageUrl: item.featuredImageUrl || null,
          createdAt: item.lastWpSyncAt || item.completedAt || now,
          status: draftStatus,
          publishedUrl: item.publishedUrl || "",
          targetSiteId: item.wpSiteId || job.targetSiteId || "",
          wpPostId: item.wpPostId || "",
          scheduledAt: null,
          personaId: job.personaId || "",
          postPurpose: "evergreen_pillar",
          wordCount: item.wordCount || countWordsFromHtml(item.contentHtml),
          isEvergreen: true,
        };

        const draftToPersist: ArticleDraft = {
          id: deterministicDraftId,
          userId: job.userId,
          activeVersionId: version.id,
          type: "article",
          status: draftStatus,
          targetSiteId: item.wpSiteId || job.targetSiteId || null,
          wpPostId: item.wpPostId || null,
          publishedUrl: item.publishedUrl || null,
          versions: [version],
          imageSuggestions: [],
          uploadedImages,
          createdAt: existing?.createdAt || item.completedAt || now,
          generationSource: "notes_pipeline",
          sourceTopic: `${item.subStrandCode} ${item.title}`,
          notesJobId: job.id,
          notesSessionId: job.sessionId,
          notesUnitSlug: item.slug,
          ...(job.destination ? { notesDestination: job.destination } : {}),
          ...(job.hierarchy ? { notesHierarchy: job.hierarchy } : {}),
          ...(typeof item.menuOrder === "number" ? { notesMenuOrder: item.menuOrder } : {}),
        };

        try {
          await setDoc(
            doc(db, "drafts", deterministicDraftId),
            sanitizeForFirestore(draftToPersist)
          );
          if (isLivePermalink && item.publishedUrl) {
            recordPublishedUrlInCatalog({
              userId: job.userId,
              siteId: item.wpSiteId || job.targetSiteId || "",
              siteName: job.siteName || "WordPress",
              siteUrl: item.wpSiteUrl || item.publishedUrl,
              wpPostId: item.wpPostId || null,
              postType:
                item.destinationType === "docs"
                  ? "doc"
                  : item.destinationType === "pages"
                  ? "page"
                  : "post",
              title: item.title,
              url: item.publishedUrl,
              excerpt: item.metaDescription || item.excerpt || "",
              categories,
              tags: item.tags || [],
              grade: job.hierarchy?.grade || job.level,
              source: "notes_pipeline",
            }).catch(() => {});
          }
          if (existing) {
            workingDrafts = workingDrafts.map((d) =>
              d.id === deterministicDraftId ? draftToPersist : d
            );
          } else {
            workingDrafts = [...workingDrafts, draftToPersist];
          }
          newlyChangedDrafts.push(draftToPersist);
          if (!item.syncedDraftId) {
            toMark.push({ unitId: item.unitId, draftId: deterministicDraftId });
          }
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, `drafts/${deterministicDraftId}`);
        }
      }

      if (toMark.length > 0) {
        try {
          const res = await fetch(`/api/notes-jobs/${encodeURIComponent(job.id)}/mark-synced`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ userId, syncedItems: toMark, isSuperAdmin }),
          });
          if (res.ok) {
            const data = await res.json().catch(() => ({}));
            if (data.job) updatedJobs[jIdx] = data.job;
          }
        } catch {
          // retry on next poll
        }
      }
    }

    if (newlyChangedDrafts.length > 0) {
      if (onMergeDrafts) {
        onMergeDrafts(newlyChangedDrafts);
      } else {
        saveDraftsLocally(userId, workingDrafts);
        onDraftsUpdated?.(workingDrafts);
      }
    }

    return { jobs: updatedJobs, newlySyncedCount: newlyChangedDrafts.length };
  })().finally(() => {
    inFlightNotesSync = null;
  });

  return inFlightNotesSync;
}
