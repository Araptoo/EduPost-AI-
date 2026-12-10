import React, { Component } from "react";
import { RefreshCw, Trash2, AlertTriangle } from "lucide-react";

interface ErrorBoundaryState {
  hasError: boolean;
  error: unknown;
}

export class ErrorBoundary extends Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error("Application ErrorBoundary caught error:", error, info);
  }

  private getErrorMessage(): string {
    const err = this.state.error;
    let raw = "Something went wrong.";
    if (err instanceof Error) {
      raw = err.message || err.name || raw;
    } else if (typeof err === "string") {
      raw = err;
    } else if (err && typeof err === "object") {
      try {
        raw = JSON.stringify(err);
      } catch {
        raw = String(err);
      }
    }

    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.error) {
        return `Firestore Error: ${String(parsed.error)} (${String(parsed.operationType || "op")} on ${String(parsed.path || "unknown")})`;
      }
    } catch {
      // raw is not JSON
    }

    return typeof raw === "string" ? raw : "Something went wrong.";
  }

  private handleClearCacheAndReload = async () => {
    try {
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if (typeof indexedDB !== "undefined") {
        const idbAny = indexedDB as IDBFactory & { databases?: () => Promise<Array<{ name?: string }>> };
        if (typeof idbAny.databases === "function") {
          const dbs = await idbAny.databases();
          for (const entry of dbs || []) {
            if (entry?.name && entry.name.startsWith("firestore/")) {
              indexedDB.deleteDatabase(entry.name);
            }
          }
        }
      }
    } catch {
      // Ignore cleanup failures
    } finally {
      window.location.reload();
    }
  };

  render() {
    if (this.state.hasError) {
      const errorMessage = this.getErrorMessage();
      return (
        <div className="min-h-screen w-full flex flex-col items-center justify-center bg-background p-6 text-center">
          <div className="max-w-md w-full bg-card rounded-3xl shadow-2xl border border-border p-8 space-y-5">
            <div className="w-16 h-16 bg-destructive/10 rounded-2xl flex items-center justify-center mx-auto">
              <AlertTriangle className="w-8 h-8 text-destructive" />
            </div>
            <div>
              <h2 className="text-2xl font-bold text-foreground mb-2">Application Error</h2>
              <p className="text-muted-foreground text-sm leading-relaxed break-words">
                {errorMessage}
              </p>
            </div>
            <div className="space-y-2.5 pt-2">
              <button
                onClick={() => window.location.reload()}
                className="w-full flex items-center justify-center gap-2 bg-primary hover:bg-primary-hover text-white py-3 rounded-xl font-bold transition-all"
              >
                <RefreshCw className="w-4 h-4" />
                Reload Application
              </button>
              <button
                onClick={this.handleClearCacheAndReload}
                className="w-full flex items-center justify-center gap-2 bg-muted hover:bg-muted-hover text-foreground py-2.5 rounded-xl text-xs font-bold transition-all"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear Offline Cache & Reload
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
