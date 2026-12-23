import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import App from "./App.tsx";
import ErrorBoundary from "./components/CrashGuard.tsx";
import "./index.css";

if (typeof window !== "undefined" && "serviceWorker" in navigator) {
  if (import.meta.env.PROD) {
    try {
      registerSW({
        immediate: true,
        onOfflineReady() {
          console.log("EduAuto Post is ready for offline use.");
        },
        onRegisterError(error) {
          console.warn("Service worker registration skipped:", error);
        },
      });
    } catch (error) {
      console.warn("Service worker initialization skipped:", error);
    }
  } else {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) =>
        Promise.all(
          regs
            .filter((r) => {
              const scriptUrl = r.active?.scriptURL || r.waiting?.scriptURL || r.installing?.scriptURL || "";
              return !scriptUrl.endsWith("/sw.js") && !scriptUrl.includes("/api/upload-sync-sw.js");
            })
            .map((r) => r.unregister())
        )
      )
      .catch(() => {});
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
