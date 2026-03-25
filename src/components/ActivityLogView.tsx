import React, { useState, useEffect } from "react";
import { collection, query, orderBy, limit, onSnapshot, where } from "firebase/firestore";
import { db, auth, handleFirestoreError, OperationType } from "../lib/firebase";
import { ActivityLog } from "../types";
import { History, Search, Filter, Calendar } from "lucide-react";

export default function ActivityLogView({ isSuperAdmin = false }: { isSuperAdmin?: boolean }) {
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;

    let q = query(
      collection(db, "activity_logs"),
      orderBy("timestamp", "desc"),
      limit(100)
    );

    if (!isSuperAdmin) {
      q = query(
        collection(db, "activity_logs"),
        where("userId", "==", user.uid),
        orderBy("timestamp", "desc"),
        limit(100)
      );
    }

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const logsData = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as ActivityLog[];
      setLogs(logsData);
      setLoading(loading => false);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "activity_logs");
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const filteredLogs = logs.filter(log => 
    log.userEmail.toLowerCase().includes(searchTerm.toLowerCase()) ||
    log.action.toLowerCase().includes(searchTerm.toLowerCase()) ||
    log.details.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="p-8 max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-3xl font-bold text-foreground flex items-center gap-3">
            <History className="w-8 h-8 text-emerald-500" />
            Activity Log
          </h1>
          <p className="text-muted-foreground mt-1">Track all user actions across the platform</p>
        </div>
      </div>

      <div className="bg-card rounded-3xl shadow-xl border border-border overflow-hidden">
        <div className="p-6 border-b border-border bg-background/50 flex flex-col md:flex-row gap-4">
          <div className="relative flex-1">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-primary-foreground/70" />
            <input
              type="text"
              placeholder="Search by user, action, or details..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-12 pr-4 py-3 bg-card border border-border rounded-2xl focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
            />
          </div>
          <div className="flex gap-2">
            <button className="flex items-center gap-2 px-4 py-3 bg-card border border-border rounded-2xl text-muted-foreground hover:bg-background transition-colors">
              <Filter className="w-4 h-4" />
              Filter
            </button>
            <button className="flex items-center gap-2 px-4 py-3 bg-card border border-border rounded-2xl text-muted-foreground hover:bg-background transition-colors">
              <Calendar className="w-4 h-4" />
              Date Range
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-background/50">
                <th className="px-6 py-4 text-xs font-bold text-primary-foreground/70 uppercase tracking-widest border-b border-border">Timestamp</th>
                <th className="px-6 py-4 text-xs font-bold text-primary-foreground/70 uppercase tracking-widest border-b border-border">User</th>
                <th className="px-6 py-4 text-xs font-bold text-primary-foreground/70 uppercase tracking-widest border-b border-border">Action</th>
                <th className="px-6 py-4 text-xs font-bold text-primary-foreground/70 uppercase tracking-widest border-b border-border">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredLogs.map((log) => (
                <tr key={log.id} className="hover:bg-background/50 transition-colors group">
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm text-muted-foreground">
                      {new Date(log.timestamp).toLocaleString()}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm font-medium text-foreground">{log.userEmail}</div>
                    <div className="text-[10px] text-primary-foreground/70 font-mono">{log.userId}</div>
                  </td>
                  <td className="px-6 py-4">
                    <span className="px-2 py-1 bg-emerald-50 text-emerald-600 rounded-lg text-xs font-bold uppercase tracking-wider">
                      {log.action}
                    </span>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm text-muted-foreground max-w-md truncate group-hover:whitespace-normal group-hover:overflow-visible group-hover:max-w-none transition-all">
                      {log.details}
                    </div>
                  </td>
                </tr>
              ))}
              {filteredLogs.length === 0 && !loading && (
                <tr>
                  <td colSpan={4} className="px-6 py-12 text-center text-primary-foreground/70">
                    No activity logs found matching your search.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
