import { auth, db, sanitizeForFirestore } from "../lib/firebase";
import { collection, query, where, getDocs, doc, collectionGroup } from "firebase/firestore";

export const handleExportDatabase = async (
  isSuperAdmin: boolean,
  setIsExportingDb: (val: boolean) => void,
  setExportDbStatus: (val: string) => void
) => {
  setIsExportingDb(true);
  setExportDbStatus("Initializing database extraction...");
  try {
    const collectionsToExport = [
      { name: "users", path: "users" },
      { name: "settings", path: "settings" },
      { name: "sites", path: "sites" },
      { name: "personas", path: "personas" },
      { name: "drafts", path: "drafts" },
      { name: "activity_logs", path: "activity_logs" },
      { name: "api_usage", path: "api_usage" },
      { name: "bulk_jobs", path: "bulk_jobs" },
      { name: "branded_images", path: "branded_images" }
    ];

    const exportData: any = {
      exportedAt: new Date().toISOString(),
      exportedBy: auth.currentUser?.email || "anonymous",
      userId: auth.currentUser?.uid || "",
      collections: {}
    };

    for (const col of collectionsToExport) {
      setExportDbStatus(`Extracting collection: ${col.name}...`);
      try {
        const colRef = collection(db, col.path);
        let q = query(colRef);

        const isSuper = isSuperAdmin || auth.currentUser?.email === "fredaraptoo@gmail.com";
        if (!isSuper) {
          if (["drafts", "settings", "branded_images", "activity_logs", "api_usage", "bulk_jobs"].includes(col.name)) {
            q = query(colRef, where("userId", "==", auth.currentUser?.uid || ""));
          } else if (col.name === "users") {
            q = query(colRef, where("id", "==", auth.currentUser?.uid || ""));
          }
        }

        const snap = await getDocs(q);
        exportData.collections[col.name] = snap.docs.map(doc => ({
          id: doc.id,
          ...doc.data()
        }));
      } catch (colErr: any) {
        console.warn(`Could not export collection ${col.name}:`, colErr);
        exportData.collections[col.name] = { error: colErr.message || "Access denied or empty" };
      }
    }

    setExportDbStatus("Extracting draft versions...");
    try {
      const versionsRef = collectionGroup(db, "versions");
      let qVersions = query(versionsRef);
      
      const isSuper = isSuperAdmin || auth.currentUser?.email === "fredaraptoo@gmail.com";
      if (!isSuper) {
        qVersions = query(versionsRef, where("userId", "==", auth.currentUser?.uid || ""));
      }
      
      const versionsSnap = await getDocs(qVersions);
      exportData.collections["versions"] = versionsSnap.docs.map(doc => ({
        id: doc.id,
        parentDraftId: doc.ref.parent?.parent?.id || null,
        ...doc.data()
      }));
    } catch (verErr: any) {
      console.warn("Could not export collection group versions:", verErr);
      exportData.collections["versions"] = { error: verErr.message || "Access denied or empty" };
    }

    setExportDbStatus("Packaging backup package...");
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `eduauto-db-export-all-${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    
    setExportDbStatus("Export completed successfully!");
    setTimeout(() => setExportDbStatus(""), 4000);
  } catch (err: any) {
    console.error("Database Export Error:", err);
    alert("Failed to export entire database: " + err.message);
    setExportDbStatus("");
  } finally {
    setIsExportingDb(false);
  }
};
