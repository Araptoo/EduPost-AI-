import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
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

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = initializeFirestore(app, {
  experimentalAutoDetectLongPolling: true,
  localCache: persistentLocalCache({
    tabManager: persistentMultipleTabManager()
  })
}, firebaseConfig.firestoreDatabaseId);
export const storage = getStorage(app);
export const googleProvider = new GoogleAuthProvider();

// Pause Firestore network retries cleanly when browser goes offline to prevent auth/network-request-failed spam
if (typeof window !== "undefined") {
  if (!navigator.onLine) {
    disableNetwork(db).catch(() => {});
  }
  window.addEventListener("offline", () => {
    disableNetwork(db).catch(() => {});
  });
  window.addEventListener("online", () => {
    enableNetwork(db).catch(() => {});
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && navigator.onLine) {
      enableNetwork(db).catch(() => {});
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
    errInfo.error = "Firebase Quota exceeded. This usually means the free tier limits for your project have been reached for today. Please enable billing or wait for the quota to reset tomorrow.";
  }

  if (isOffline) {
    console.warn('Firestore Offline Notice: ', JSON.stringify(errInfo));
    return;
  }

  console.error('Firestore Error: ', JSON.stringify(errInfo));
  // We don't throw here to avoid crashing the app, but we log it clearly
}
