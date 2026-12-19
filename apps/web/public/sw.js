/*
 * ASR's service worker: makes the team app installable and gives it an offline screen. It never stores
 * account data: pages and API answers always come from the network. Only Next's fingerprinted build files
 * (/_next/static/, which never change) and the app icons are cached, so an installed app opens quickly.
 * Clients' published pages, forms, checkouts and portals are left completely alone.
 * It also shows push notifications (docs/PUSH.md) and opens the app at the notification's link when tapped.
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

// Push notifications (docs/PUSH.md): { title, body, link, tag } from the every-minute tick. A tag replaces the earlier
// notification for the same conversation instead of stacking them.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  // Only a path in this app ("//host" or "/\\host" would leave it).
  const link = typeof data.link === "string" && /^\/(?![\/\\])/.test(data.link) ? data.link : "/";
  event.waitUntil(
    self.registration
      .showNotification(String(data.title || "ASR"), {
        body: String(data.body || ""),
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        tag: data.tag ? String(data.tag) : undefined,
        renotify: Boolean(data.tag),
        // An incoming call stays on screen until it's answered or dismissed (docs/COMM-HUB.md "Calls").
        requireInteraction: typeof data.tag === "string" && data.tag.startsWith("call-"),
        data: { link },
      })
      .then(updateBadge),
  );
});

// The installed app's icon shows how many notifications are waiting (where the system supports app badges).
function updateBadge() {
  if (!("setAppBadge" in self.navigator)) return undefined;
  return self.registration.getNotifications().then((list) => (list.length ? self.navigator.setAppBadge(list.length) : self.navigator.clearAppBadge())).catch(() => undefined);
}
self.addEventListener("notificationclose", (event) => event.waitUntil(Promise.resolve(updateBadge())));

function openInPage(win, url) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    try {
      const channel = new MessageChannel();
      channel.port1.onmessage = (e) => finish(Boolean(e.data && e.data.handled));
      win.postMessage({ type: "asr-open", url }, [channel.port2]);
    } catch {
      finish(false);
    }
    setTimeout(() => finish(false), 500);
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const link = (event.notification.data && event.notification.data.link) || "/";
  const target = new URL(link, self.location.origin).href;
  event.waitUntil(
    Promise.resolve(updateBadge()).then(() => self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      const open = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (!open) return self.clients.openWindow(target);
      // An open app page takes the link itself (answers a call in place, or moves there without reloading), so a call
      // that's already on isn't cut off by a reload. Pages that don't answer within half a second are sent there.
      return open.focus().then((w) => openInPage(w || open, target)).then((handled) => {
        if (handled) return null;
        return "navigate" in open ? open.navigate(target) : self.clients.openWindow(target);
      });
    })),
  );
});
