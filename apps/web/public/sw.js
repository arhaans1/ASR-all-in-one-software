/*
 * ASR's service worker: makes the team app installable and gives it an offline screen. It never stores
 * account data: pages and API answers always come from the network. Only Next's fingerprinted build files
 * (/_next/static/, which never change) and the app icons are cached, so an installed app opens quickly.
 * Clients' published pages, forms, checkouts and portals are left completely alone.
 */
const VERSION = "asr-v1";
const STATIC = `${VERSION}-static`;
const OFFLINE = "/offline.html";
const APP_PATHS = /^\/(?:$|s\/|agency\/|account(?:\/|$)|admin(?:\/|$)|workspaces(?:\/|$)|login(?:\/|$))/;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC).then((c) => c.addAll([OFFLINE, "/icon-192.png", "/icon.svg"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Build files: cache first (their names change with every deploy).
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.open(STATIC).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }
  // The app's own screens: always the network; the offline screen only when there's no connection.
  if (req.mode === "navigate" && APP_PATHS.test(url.pathname)) {
    event.respondWith(fetch(req).catch(() => caches.match(OFFLINE).then((r) => r || Response.error())));
  }
});
