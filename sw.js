// Offline support: the app shell is cached on install; the libraries in vendor/ are cached the first time they
// are used, and carried over to the new cache on an update. ffmpeg's core comes from jsDelivr and is kept by the page itself (Cache API, see app.js), not here.
const CACHE = "file-converter-v12";
const SHELL = ["./", "index.html", "app.js", "core.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => {
        const old = keys.filter((k) => k !== CACHE && k.startsWith("file-converter-v"));
        // vendor/ is cached the first time it is used, not on install: carry it over, or HEIC, PDF and video stop working offline after every update
        return caches.open(CACHE)
          .then((cache) => Promise.all(old.map((k) => caches.open(k).then((o) => o.keys().then((reqs) => Promise.all(reqs
            .filter((r) => r.url.includes("/vendor/"))
            .map((r) => cache.match(r).then((have) => have || o.match(r).then((res) => res && cache.put(r, res))))))))))
          .catch(() => {})
          .then(() => Promise.all(old.map((k) => caches.delete(k))));
      })
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;   // jsDelivr goes straight to the network
  // Network first, skipping the browser's HTTP cache, so updates show up right away; the cache when offline,
  // or when the network hasn't answered in 3 seconds. Only a 2xx is cached or shown while a cached copy exists.
  const net = fetch(e.request, { cache: "no-store" })
    .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return res; });
  const cached = () => caches.match(e.request).then((r) => r || (e.request.mode === "navigate" ? caches.match("index.html") : undefined));
  e.waitUntil(net.catch(() => {}));
  e.respondWith(
    Promise.race([net, new Promise((r) => setTimeout(r, 3000))])
      .then((res) => (res && res.ok ? res : cached().then((r) => r || res || net)))
      .catch(() => cached().then((r) => r || Response.error()))
  );
});
