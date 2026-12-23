import { initializeApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  UserCredential,
} from "firebase/auth";
import {
  initializeFirestore,
  memoryLocalCache,
  doc,
  getDocFromServer,
  disableNetwork,
  enableNetwork,
  setLogLevel,
} from "firebase/firestore";
import { getStorage } from "firebase/storage";
import firebaseConfig from "../../firebase-applet-config.json";

// Suppress noisy internal SDK transient 10s offline/timeout console.error logs;
// real permission, quota, and query errors are surfaced via handleFirestoreError.
setLogLevel("silent");

// Best-effort cleanup of any legacy Firestore IndexedDB caches that can retain corrupt target state (ca9/b815)
if (typeof window !== "undefined" && typeof indexedDB !== "undefined") {
  try {
    const idbAny = indexedDB as IDBFactory & { databases?: () => Promise<Array<{ name?: string }>> };
    if (typeof idbAny.databases === "function") {
      idbAny.databases()
        .then((dbs) => {
          for (const entry of dbs || []) {
            if (entry?.name && entry.name.startsWith("firestore/")) {
              try {
                indexedDB.deleteDatabase(entry.name);
              } catch {
                // Ignore deletion failure
              }
            }
          }
        })
        .catch(() => {});
    }
  } catch {
    // Ignore unsupported indexedDB.databases()
  }
}

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
// Use memoryLocalCache to prevent IndexedDB WatchChangeAggregator TargetState assertions (ca9/b815);
// app drafts and settings are persisted separately via localforage/localStorage.
export const db = initializeFirestore(app, {
  experimentalAutoDetectLongPolling: true,
  localCache: memoryLocalCache(),
}, firebaseConfig.firestoreDatabaseId);
export const storage = getStorage(app);
export const googleProvider = new GoogleAuthProvider();

// In-memory OAuth access tokens only (never persisted to localStorage/sessionStorage)
let inMemoryGoogleDriveToken = "";
let inMemoryGscToken = "";

const LEGACY_DRIVE_TOKEN_KEY = "google_drive_token";
const LEGACY_GSC_TOKEN_KEY = "eduauto_gsc_token_session";

function scrubLegacyOAuthStorage() {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(LEGACY_DRIVE_TOKEN_KEY);
  } catch {}
  try {
    sessionStorage.removeItem(LEGACY_GSC_TOKEN_KEY);
  } catch {}
}

export function getGoogleDriveToken(): string {
  return inMemoryGoogleDriveToken;
}

export function setGoogleDriveToken(token: string) {
  inMemoryGoogleDriveToken = token || "";
  scrubLegacyOAuthStorage();
}

export function clearGoogleDriveToken() {
  inMemoryGoogleDriveToken = "";
  scrubLegacyOAuthStorage();
}

export function getGscToken(): string {
  return inMemoryGscToken;
}

export function setGscToken(token: string) {
  inMemoryGscToken = token || "";
  scrubLegacyOAuthStorage();
}

export function clearGscToken() {
  inMemoryGscToken = "";
  scrubLegacyOAuthStorage();
}

export function clearAllGoogleOAuthTokens() {
  inMemoryGoogleDriveToken = "";
  inMemoryGscToken = "";
  scrubLegacyOAuthStorage();
}

// Clear any legacy persisted tokens immediately and clear in-memory tokens on sign-out
if (typeof window !== "undefined") {
  scrubLegacyOAuthStorage();
  onAuthStateChanged(auth, (currentUser) => {
    if (!currentUser) {
      clearAllGoogleOAuthTokens();
    }
  });
}

// Guard against known @firebase/auth 12.10.0 _PopupOperation race where a late
// onAuthEvent fires after the 8s window-close poll or cancellation already cleared
// pendingPromise, throwing "INTERNAL ASSERTION FAILED: Pending promise was never set".
export function isFirebasePopupPendingPromiseBug(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || "");
  return msg.includes("Pending promise was never set");
}

if (typeof window !== "undefined") {
  window.addEventListener("unhandledrejection", (event) => {
    if (isFirebasePopupPendingPromiseBug(event.reason)) {
      event.preventDefault();
      console.warn(
        "Ignored late Firebase Auth popup event after popup closed/cancelled."
      );
    }
  });
}

// Global mutex preventing concurrent signInWithPopup calls from cancelling each other's
// internal _PopupOperation state and triggering Firebase Auth assertion failures.
let activePopupPromise: Promise<UserCredential> | null = null;
let lastPopupSettledAt = 0;
const POPUP_COOLDOWN_MS = 400;

export function isGooglePopupInFlight(): boolean {
  return activePopupPromise !== null;
}

export async function signInWithGooglePopupSafe(
  provider: GoogleAuthProvider = googleProvider
): Promise<UserCredential> {
  if (activePopupPromise) {
    const inFlightErr = new Error(
      "A Google sign-in window is already open. Please finish or close it first."
    ) as Error & { code?: string };
    inFlightErr.code = "auth/popup-in-progress";
    throw inFlightErr;
  }

  const elapsed = Date.now() - lastPopupSettledAt;
  if (elapsed < POPUP_COOLDOWN_MS) {
    await new Promise((resolve) => setTimeout(resolve, POPUP_COOLDOWN_MS - elapsed));
  }

  const popupPromise = signInWithPopup(auth, provider);
  activePopupPromise = popupPromise;

  try {
    return await popupPromise;
  } catch (err) {
    if (isFirebasePopupPendingPromiseBug(err)) {
      const friendly = new Error(
        "Sign-in took too long to finish after the popup closed. Please check your connection and try again."
      ) as Error & { code?: string };
      friendly.code = "auth/popup-timeout-race";
      throw friendly;
    }
    throw err;
  } finally {
    activePopupPromise = null;
    lastPopupSettledAt = Date.now();
  }
}

// Pause Firestore network retries cleanly only on actual offline/online transitions
if (typeof window !== "undefined") {
  let isNetworkPaused = false;
  const pauseNetwork = () => {
    if (isNetworkPaused) return;
    isNetworkPaused = true;
    disableNetwork(db).catch(() => {});
  };
  const resumeNetwork = () => {
    if (!isNetworkPaused) return;
    isNetworkPaused = false;
    enableNetwork(db).catch(() => {});
  };

  if (!navigator.onLine) {
    pauseNetwork();
  }
  window.addEventListener("offline", pauseNetwork);
  window.addEventListener("online", resumeNetwork);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && navigator.onLine && isNetworkPaused) {
      resumeNetwork();
    }
  });
}

async function testConnection() {
  try {
    await auth.authStateReady();
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      return;
    }
    await getDocFromServer(doc(db, "test", "connection"));
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes("the client is offline") ||
        error.message.includes("auth/network-request-failed") ||
        error.message.includes("Could not reach Cloud Firestore backend") ||
        error.message.includes("Backend didn't respond") ||
        error.message.includes("unavailable"))
    ) {
      console.warn("Firestore connection check: client appears offline or unreachable.");
    }
  }
}
testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  }
}

// Helper to remove undefined values before saving to Firestore
export const sanitizeForFirestore = (obj: any): any => {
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

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const message = error instanceof Error ? error.message : String(error);
  const isOffline =
    (typeof navigator !== "undefined" && !navigator.onLine) ||
    message.includes("auth/network-request-failed") ||
    message.includes("the client is offline") ||
    message.includes("Could not reach Cloud Firestore backend") ||
    message.includes("Backend didn't respond") ||
    message.includes("code=unavailable");

  const errInfo: FirestoreErrorInfo = {
    error: isOffline ? "Your device appears to be offline or network was interrupted. Firestore will sync when you reconnect." : message,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  }

  if (message.toLowerCase().includes("quota") || message.toLowerCase().includes("limit exceeded")) {
    if (typeof window !== "undefined") {
      localStorage.setItem("eduauto_firestore_quota_exceeded", "true");
      disableNetwork(db).catch(() => {});
    }
    errInfo.error = "Firebase Quota exceeded. Operating in resilient local storage mode.";
  }

  if (isOffline) {
    console.warn('Firestore Offline Notice: ', JSON.stringify(errInfo));
    return;
  }

  console.error('Firestore Error: ', JSON.stringify(errInfo));
  // We don't throw here to avoid crashing the app, but we log it clearly
}
