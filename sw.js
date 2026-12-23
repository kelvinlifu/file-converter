// Offline support: the app shell is cached on install. The libraries in vendor/ (HEIC, PDF, the ffmpeg wrapper) are cached the first time
// they are used, in their own cache LIBS, and served from it from then on: they only change when vendor/README.md's versions do, and then LIBS is bumped.
// ffmpeg's core comes from jsDelivr and is kept by the page itself (Cache API, see app.js), not here.
const CACHE = "file-converter-v19";
const LIBS = "file-converter-libs-1";
const SHELL = ["./", "index.html", "app.js", "core.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => {
        const old = keys.filter((k) => (k !== CACHE && k.startsWith("file-converter-v")) || (k !== LIBS && k.startsWith("file-converter-libs-")));
        // Up to file-converter-v12, vendor/ was kept in the app's own cache: move those copies to LIBS once (they are the versions LIBS 1 holds),
        // or HEIC, PDF and video stop working offline right after this update. A newer LIBS starts empty, so no old library is carried into it.
        const had = LIBS === "file-converter-libs-1" ? old.filter((k) => /^file-converter-v\d+$/.test(k) && +k.slice(16) <= 12) : [];
        return caches.open(LIBS)
          .then((libs) => Promise.all(had.map((k) => caches.open(k).then((o) => o.keys().then((reqs) => Promise.all(reqs
            .filter((r) => r.url.includes("/vendor/"))
            .map((r) => libs.match(r).then((have) => have || o.match(r).then((res) => res && libs.put(r, res))))))))))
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
  if (url.pathname.includes("/vendor/")) {
    // Cache first: the libraries are large (HEIC 0.8 MB, PDF.js 0.5 MB, pdf-lib 0.2 MB compressed) and don't change between app updates,
    // so they are downloaded once instead of each time they are used, and start right away on a slow connection
    e.respondWith(caches.open(LIBS).then((libs) => libs.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); libs.put(e.request, copy); }
      return res;
    }))));
    return;
  }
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
