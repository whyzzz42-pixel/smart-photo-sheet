// Change the version on each deployment. Only cache the fixed app shell.
const prefix = "photo-sheet:" + self.registration.scope + ":",
  version = prefix + "1.0.0";
const paths = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "db.js",
  "pdf.js",
  "manifest.json",
  "assets/icons.js",
  "assets/logo.svg",
  "assets/papers.svg",
  "assets/icon-180.png",
  "assets/icon-192.png",
  "assets/icon-512.png",
  "libs/pdf-lib.min.js",
  "libs/fontkit.umd.min.js",
  "fonts/SheetSansKR.ttf",
];
const files = new Set(paths.map((f) => new URL(f, self.registration.scope).href));
self.addEventListener("install", (e) =>
  e.waitUntil(
    caches
      .open(version)
      .then((cache) =>
        cache.addAll([...files].map((url) => new Request(url, { cache: "reload" }))),
      ),
  ),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith(prefix) && key !== version) await caches.delete(key);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("message", (e) => {
  if (e.data === "apply") self.skipWaiting();
});
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  u.search = "";
  u.hash = "";
  if (e.request.method === "GET" && files.has(u.href))
    e.respondWith(
      caches.open(version).then(async (cache) => (await cache.match(u.href)) || fetch(e.request)),
    );
});
