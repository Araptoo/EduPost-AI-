import { collection, addDoc } from "firebase/firestore";
import { db, auth, handleFirestoreError, OperationType } from "./firebase";
import { ActivityLog } from "../types";

export async function logActivity(action: string, details: string) {
  const user = auth.currentUser;
  if (!user) return;

  try {
    const log: Omit<ActivityLog, "id"> = {
      userId: user.uid,
      userEmail: user.email || "unknown",
      action,
      details,
      timestamp: Date.now(),
    };
    await addDoc(collection(db, "activity_logs"), log);
  } catch (error) {
    console.warn("Non-critical background activity log write failed:", error);
  }
}
