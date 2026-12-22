/* Cadence — service worker : notifications (rappels de l'agenda).
   Pas de cache hors-ligne ici : l'app se charge toujours fraîche depuis le serveur. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  // nettoie les caches des anciennes versions (mode hors-ligne abandonné)
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).catch(() => {}).then(() => self.clients.claim()));
});

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "Cadence", {
    body: d.body || "",
    tag: d.tag || undefined,
    icon: "icon-192.png",
    badge: "icon-192.png",
    data: { url: d.url || "./?page=agenda" },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "./", self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if (c.url && c.url.indexOf(self.registration.scope) === 0 && "focus" in c) {
        c.postMessage({ type: "cadence:open", page: new URL(url).searchParams.get("page") || "agenda" });
        return c.focus();
      }
    }
    return self.clients.openWindow ? self.clients.openWindow(url) : undefined;
  }));
});
