const CACHE = "printsetu-customer-v12";
const ASSETS = [
  "./",
  "./manifest.webmanifest",
  "./assets/vendor/qrcode.min.js",
  "./realtime-client.js",
  "./image-studio.js",
  "./tools-id-scanner.js",
  "./tools-passport.js",
  "./tools-pdf.js",
  "./tools-templates.js",
  "./assets/brand/printsetu-favicon-192.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || e.request.url.includes("/api/") || e.request.url.includes("/functions/v1/")) return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
