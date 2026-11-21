import React, { useState } from "react";
import { Download, Smartphone, Tablet, Monitor, Share, PlusSquare, X, CheckCircle2 } from "lucide-react";
import { usePWAInstall } from "../hooks/usePWAInstall";

interface PWAInstallButtonProps {
  variant?: "sidebar" | "header" | "settings";
  collapsed?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = "sidebar",
  collapsed = false,
}) => {
  const { isInstallable, isInstalled, isIOS, platformLabel, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  if (isInstalled && variant !== "settings") {
    return null;
  }

  const handleAction = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuideModal(true);
  };

  const renderModal = () =>
    showGuideModal && (
      <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
        <div className="w-full max-w-md rounded-2xl bg-card text-foreground border border-border p-6 shadow-2xl">
          <div className="flex items-start justify-between gap-3 mb-4">
            <div className="flex items-center gap-3">
              <img src="/pwa-192x192.png" alt="EduAuto Post icon" className="w-12 h-12 rounded-xl shadow-md" />
              <div>
                <h3 className="text-base font-bold text-foreground">Install EduAuto Post App</h3>
                <p className="text-xs text-muted-foreground">Works on phones, tablets, and computers</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowGuideModal(false)}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {isIOS ? (
            <div className="space-y-3 text-sm text-foreground bg-muted/60 rounded-xl p-4 border border-border">
              <p className="font-bold flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-primary" /> iPhone / iPad (Safari):
              </p>
              <ol className="space-y-2 text-xs text-muted-foreground list-decimal list-inside">
                <li>
                  Tap the <strong className="text-foreground inline-flex items-center gap-1"><Share className="w-3.5 h-3.5" /> Share</strong> button in Safari&apos;s toolbar.
                </li>
                <li>
                  Scroll down and tap <strong className="text-foreground inline-flex items-center gap-1"><PlusSquare className="w-3.5 h-3.5" /> Add to Home Screen</strong>.
                </li>
                <li>Tap <strong className="text-foreground">Add</strong> to install EduAuto Post with its app icon.</li>
              </ol>
            </div>
          ) : (
            <div className="space-y-3 text-xs text-muted-foreground bg-muted/60 rounded-xl p-4 border border-border">
              <p className="font-bold text-foreground flex items-center gap-2 text-sm">
                {platformLabel === "desktop" ? (
                  <Monitor className="w-4 h-4 text-primary" />
                ) : platformLabel === "tablet" ? (
                  <Tablet className="w-4 h-4 text-primary" />
                ) : (
                  <Smartphone className="w-4 h-4 text-primary" />
                )}
                Install on Your Device:
              </p>
              <ul className="space-y-2 list-disc list-inside">
                <li>
                  <strong className="text-foreground">Android (Chrome / Edge):</strong> Open browser menu (&#8942;) and tap <strong className="text-foreground">Install app</strong> or <strong className="text-foreground">Add to Home screen</strong>.
                </li>
                <li>
                  <strong className="text-foreground">Windows / macOS / Linux (Chrome / Edge):</strong> Click the <strong className="text-foreground">Install</strong> icon in the right side of the address bar or open browser menu &rarr; <strong className="text-foreground">Save and share / Apps &rarr; Install EduAuto Post</strong>.
                </li>
                <li>
                  <strong className="text-foreground">iPhone / iPad (Safari):</strong> Tap <strong className="text-foreground">Share</strong> &rarr; <strong className="text-foreground">Add to Home Screen</strong>.
                </li>
              </ul>
              <p className="text-[11px] text-muted-foreground pt-1">
                Tip: If you are viewing inside an embedded preview, open the app directly in its standalone browser tab first for one-click install.
              </p>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowGuideModal(false)}
            className="mt-4 w-full rounded-xl bg-primary hover:bg-primary-hover py-2.5 text-sm font-bold text-white transition-colors"
          >
            Got It
          </button>
        </div>
      </div>
    );

  if (variant === "settings") {
    return (
      <>
        <div className="p-4 rounded-xl bg-background border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img src="/pwa-192x192.png" alt="EduAuto Post icon" className="w-11 h-11 rounded-xl shadow-sm shrink-0" />
            <div>
              <p className="text-sm font-bold text-foreground">
                {isInstalled ? "EduAuto Post is Installed" : "Install EduAuto Post App (PWA)"}
              </p>
              <p className="text-xs text-muted-foreground">
                {isInstalled
                  ? "Running in standalone app mode with offline cache enabled."
                  : "Download onto Android, iPhone, iPad, Windows, Mac, or Chromebook with updated icons."}
              </p>
            </div>
          </div>
          {isInstalled ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-xs font-bold shrink-0">
              <CheckCircle2 className="w-4 h-4" /> Installed
            </span>
          ) : (
            <button
              type="button"
              onClick={handleAction}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-bold transition-all shadow-sm shrink-0"
            >
              <Download className="w-4 h-4" />
              {isInstallable ? "Install App Now" : isIOS ? "iOS Install Guide" : "Install App"}
            </button>
          )}
        </div>
        {renderModal()}
      </>
    );
  }

  if (variant === "header") {
    return (
      <>
        <button
          type="button"
          onClick={handleAction}
          title={isInstallable ? "Install EduAuto Post App" : "How to install EduAuto Post"}
          className="px-2.5 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5 transition-colors"
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden xs:inline">Install</span>
        </button>
        {renderModal()}
      </>
    );
  }

  // Sidebar variant
  if (collapsed) {
    return (
      <>
        <button
          type="button"
          onClick={handleAction}
          title={isInstallable ? "Install EduAuto Post App" : "Install App on Device"}
          className="w-full flex items-center justify-center p-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white transition-all shadow-md"
        >
          <Download className="w-4 h-4" />
        </button>
        {renderModal()}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={handleAction}
        className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold transition-all shadow-md"
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span>{isInstallable ? "Install EduAuto App" : isIOS ? "Install on iPhone / iPad" : "Download / Install App"}</span>
      </button>
      {renderModal()}
    </>
  );
};

export default PWAInstallButton;
