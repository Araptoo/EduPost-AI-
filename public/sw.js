// Lightweight EduAuto Post Notification Service Worker (zero fetch caching)
self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  const data = event && event.data;
  if (!data || data.type !== "EDUAUTO_NOTIFY") return;
  const title = String(data.title || "EduAuto Post Complete");
  const options = {
    body: String(data.body || "Your curriculum notes are ready to download."),
    icon: "/pwa-192x192.png",
    badge: "/pwa-192x192.png",
    tag: String(data.tag || "eduauto-notes-complete"),
    renotify: true,
    data: { url: String(data.url || "/") },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ("focus" in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
