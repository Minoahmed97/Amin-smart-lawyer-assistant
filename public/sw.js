const CACHE_NAME = "ameen-pwa-v3";
const APP_SHELL = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/pwa-icon.svg",
];

// Only these request destinations represent static application resources.
// API/data requests are intentionally excluded from the Service Worker cache.
const STATIC_DESTINATIONS = new Set([
  "script",
  "style",
  "image",
  "font",
  "manifest",
  "worker",
  "sharedworker",
]);

const API_PREFIXES = ["/api", "/api/"];

function isCacheableRequest(request) {
  if (request.method !== "GET") return false;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;

  // Never cache application/API responses or other dynamic endpoints.
  if (API_PREFIXES.some((prefix) => url.pathname.startsWith(prefix)))
    return false;

  // The SPA shell is explicitly cacheable for offline navigation.
  if (APP_SHELL.includes(url.pathname)) return true;

  // Cache only requests that the browser identifies as static resources.
  return STATIC_DESTINATIONS.has(request.destination);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (!isCacheableRequest(event.request)) return;

  const request = event.request;
  event.respondWith(
    fetch(request)
      .then((response) => {
        const contentType = response.headers.get("content-type") || "";
        const isModuleRequest = request.destination === "script" || request.destination === "worker" || request.destination === "sharedworker";
        // Never cache an HTML fallback under a JavaScript/worker asset URL.
        if (response && response.ok && !(isModuleRequest && contentType.includes("text/html"))) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) {
          const contentType = cached.headers.get("content-type") || "";
          const isModuleRequest = request.destination === "script" || request.destination === "worker" || request.destination === "sharedworker";
          if (!isModuleRequest || !contentType.includes("text/html")) return cached;
        }

        // The application shell is only a valid fallback for page navigation.
        // Returning index.html for a missing JS chunk breaks dynamic imports.
        if (request.mode === "navigate") {
          const appShell = await caches.match("/index.html");
          if (appShell) return appShell;
        }
        return Response.error();
      })
  );
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = String(data.title || "اكتملت المهمة القانونية");
  const options = {
    body: String(data.body || "افتح التطبيق للاطلاع على النتيجة."),
    icon: "/pwa-icon-192.png",
    badge: "/pwa-icon-192.png",
    data: {
      url:
        typeof data.url === "string" && data.url.startsWith("/")
          ? data.url
          : "/",
    },
    // Keep each completed operation visible instead of replacing the previous one.
    tag: typeof data.tag === "string" && data.tag
      ? data.tag
      : `amin-ai-${Date.now()}`,
    renotify: true,
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = new URL(
    event.notification.data?.url || "/",
    self.location.origin
  ).href;
  event.waitUntil(
    (async () => {
      const clientsList = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of clientsList) {
        if (client.url.startsWith(self.location.origin) && "focus" in client) {
          await client.focus();
          if ("navigate" in client) await client.navigate(targetUrl);
          return;
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(targetUrl);
    })()
  );
});
