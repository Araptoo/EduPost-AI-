import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import {
  GscCachedPageRow,
  GscPageQueryCacheDoc,
  RefreshSnapshot,
  SyncedWpContentItem,
} from "../types";
import { db, handleFirestoreError, OperationType, sanitizeForFirestore } from "./firebase";

export const GSC_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const LOCAL_GSC_CACHE_KEY = "eduauto_gsc_cache_v1";
const LOCAL_WP_SYNC_CACHE_KEY = "eduauto_rank_refresh_wp_sync_v1";
const LOCAL_SNAPSHOTS_KEY = "eduauto_refresh_snapshots_v1";

function isFirestoreQuotaBlocked(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem("eduauto_firestore_quota_exceeded") === "true";
  } catch {
    return false;
  }
}

export function buildGscCacheDocId(userId: string, siteId: string, periodDays: 28 | 90): string {
  const raw = `gsc_${userId}_${siteId}_${periodDays}d`;
  return raw.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
}

function readLocalMap<T>(key: string): Record<string, T> {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalMap<T>(key: string, map: Record<string, T>): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // Ignore localStorage quota saturation gracefully
  }
}

export function saveWpSyncCacheLocally(siteId: string, items: SyncedWpContentItem[]): void {
  const existing = readLocalMap<{ syncedAt: number; items: SyncedWpContentItem[] }>(
    LOCAL_WP_SYNC_CACHE_KEY
  );
  // Keep latest 4 sites in localStorage to stay comfortably under 5MB
  const next: Record<string, { syncedAt: number; items: SyncedWpContentItem[] }> = {
    [siteId]: { syncedAt: Date.now(), items: items.slice(0, 1200) },
  };
  for (const [k, v] of Object.entries(existing)) {
    if (k !== siteId && Object.keys(next).length < 4) {
      next[k] = v;
    }
  }
  writeLocalMap(LOCAL_WP_SYNC_CACHE_KEY, next);
}

export function loadWpSyncCacheLocally(
  siteId: string
): { syncedAt: number; items: SyncedWpContentItem[] } | null {
  const map = readLocalMap<{ syncedAt: number; items: SyncedWpContentItem[] }>(
    LOCAL_WP_SYNC_CACHE_KEY
  );
  return map[siteId] || null;
}

function trimGscPagesForFirestore(
  baseDoc: Omit<GscPageQueryCacheDoc, "pages" | "pagesCount">,
  pages: GscCachedPageRow[]
): GscPageQueryCacheDoc {
  let candidate = pages.slice(0, 1500).map((p) => ({
    ...p,
    topQueries: (p.topQueries || []).slice(0, 6),
  }));

  // Ensure serialized JSON stays safely under Firestore's 1MB document limit
  while (candidate.length > 50) {
    const docObj: GscPageQueryCacheDoc = {
      ...baseDoc,
      pagesCount: candidate.length,
      pages: candidate,
    };
    if (JSON.stringify(docObj).length <= 820_000) {
      return docObj;
    }
    candidate = candidate.slice(0, Math.floor(candidate.length * 0.75));
  }

  return {
    ...baseDoc,
    pagesCount: candidate.length,
    pages: candidate,
  };
}

export async function loadCachedGscPageData(params: {
  userId: string;
  siteId: string;
  periodDays: 28 | 90;
}): Promise<GscPageQueryCacheDoc | null> {
  const docId = buildGscCacheDocId(params.userId, params.siteId, params.periodDays);
  const now = Date.now();

  const localMap = readLocalMap<GscPageQueryCacheDoc>(LOCAL_GSC_CACHE_KEY);
  const localHit = localMap[docId];
  if (localHit && localHit.expiresAt > now) {
    return localHit;
  }

  if (!params.userId || isFirestoreQuotaBlocked()) {
    return localHit || null;
  }

  try {
    const snap = await getDoc(doc(db, "gsc_cache", docId));
    if (snap.exists()) {
      const data = snap.data() as GscPageQueryCacheDoc;
      if (data && data.expiresAt > now) {
        localMap[docId] = data;
        writeLocalMap(LOCAL_GSC_CACHE_KEY, localMap);
        return data;
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `gsc_cache/${docId}`);
  }

  return localHit || null;
}

export async function saveCachedGscPageData(params: {
  userId: string;
  siteId: string;
  siteUrl: string;
  periodDays: 28 | 90;
  source: "gsc_api" | "csv_upload";
  totalClicks: number;
  totalImpressions: number;
  pages: GscCachedPageRow[];
}): Promise<GscPageQueryCacheDoc> {
  const id = buildGscCacheDocId(params.userId, params.siteId, params.periodDays);
  const cachedAt = Date.now();
  const expiresAt = cachedAt + GSC_CACHE_TTL_MS;

  const bounded = trimGscPagesForFirestore(
    {
      id,
      userId: params.userId,
      siteId: params.siteId,
      siteUrl: params.siteUrl.slice(0, 500),
      periodDays: params.periodDays,
      source: params.source,
      totalClicks: Math.max(0, Number(params.totalClicks || 0)),
      totalImpressions: Math.max(0, Number(params.totalImpressions || 0)),
      cachedAt,
      expiresAt,
    },
    params.pages
  );

  // Mirror locally first
  const localMap = readLocalMap<GscPageQueryCacheDoc>(LOCAL_GSC_CACHE_KEY);
  const nextLocal: Record<string, GscPageQueryCacheDoc> = { [id]: bounded };
  for (const [k, v] of Object.entries(localMap)) {
    if (k !== id && Object.keys(nextLocal).length < 4) {
      nextLocal[k] = v;
    }
  }
  writeLocalMap(LOCAL_GSC_CACHE_KEY, nextLocal);

  if (params.userId && !isFirestoreQuotaBlocked()) {
    try {
      await setDoc(doc(db, "gsc_cache", id), sanitizeForFirestore(bounded));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `gsc_cache/${id}`);
    }
  }

  return bounded;
}

export async function saveRefreshSnapshot(snapshot: RefreshSnapshot): Promise<RefreshSnapshot> {
  const normalizedId = snapshot.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
  const bounded: RefreshSnapshot = {
    id: normalizedId,
    batchId: snapshot.batchId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100),
    userId: snapshot.userId.slice(0, 128),
    siteId: snapshot.siteId.slice(0, 128),
    wpPostId: String(snapshot.wpPostId).slice(0, 64),
    endpointBase: snapshot.endpointBase,
    slug: String(snapshot.slug || "").slice(0, 240),
    url: String(snapshot.url || "").slice(0, 1000),
    title: String(snapshot.title || "").slice(0, 500),
    excerpt: String(snapshot.excerpt || "").slice(0, 4000),
    content: String(snapshot.content || "").slice(0, 900_000),
    status: String(snapshot.status || "publish").slice(0, 40),
    capturedAt: snapshot.capturedAt || Date.now(),
    rolledBackAt: snapshot.rolledBackAt ?? null,
  };

  const localMap = readLocalMap<RefreshSnapshot>(LOCAL_SNAPSHOTS_KEY);
  localMap[normalizedId] = bounded;
  // Keep latest 40 snapshots locally
  const sortedEntries = Object.entries(localMap)
    .sort((a, b) => (b[1].capturedAt || 0) - (a[1].capturedAt || 0))
    .slice(0, 40);
  writeLocalMap(LOCAL_SNAPSHOTS_KEY, Object.fromEntries(sortedEntries));

  if (bounded.userId && !isFirestoreQuotaBlocked()) {
    try {
      await setDoc(doc(db, "refresh_snapshots", normalizedId), sanitizeForFirestore(bounded));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `refresh_snapshots/${normalizedId}`);
    }
  }

  return bounded;
}

export async function markSnapshotRolledBack(
  snapshotId: string,
  rolledBackAt = Date.now()
): Promise<void> {
  const normalizedId = snapshotId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
  const localMap = readLocalMap<RefreshSnapshot>(LOCAL_SNAPSHOTS_KEY);
  if (localMap[normalizedId]) {
    localMap[normalizedId] = {
      ...localMap[normalizedId],
      rolledBackAt,
    };
    writeLocalMap(LOCAL_SNAPSHOTS_KEY, localMap);
  }

  if (!isFirestoreQuotaBlocked()) {
    try {
      await updateDoc(doc(db, "refresh_snapshots", normalizedId), {
        rolledBackAt,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `refresh_snapshots/${normalizedId}`);
    }
  }
}

export async function loadRefreshSnapshots(
  userId: string,
  siteId?: string
): Promise<RefreshSnapshot[]> {
  const localMap = readLocalMap<RefreshSnapshot>(LOCAL_SNAPSHOTS_KEY);
  const byId = new Map<string, RefreshSnapshot>();
  for (const snap of Object.values(localMap)) {
    if (snap && (!siteId || snap.siteId === siteId)) {
      byId.set(snap.id, snap);
    }
  }

  if (userId && !isFirestoreQuotaBlocked()) {
    try {
      const q = query(
        collection(db, "refresh_snapshots"),
        where("userId", "==", userId),
        limit(50)
      );
      const snap = await getDocs(q);
      for (const d of snap.docs) {
        const data = d.data() as RefreshSnapshot;
        if (!siteId || data.siteId === siteId) {
          byId.set(data.id, data);
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, "refresh_snapshots");
    }
  }

  return Array.from(byId.values()).sort((a, b) => (b.capturedAt || 0) - (a.capturedAt || 0));
}
