/*
 * ASR's service worker: makes the team app installable and gives it an offline screen. It never stores
 * account data: pages and API answers always come from the network. Only Next's fingerprinted build files
 * (/_next/static/, which never change) and the app icons are cached, so an installed app opens quickly.
 * Voice typing keeps its speech model in its own "asr-voice-…" cache (src/lib/voice-typing/voice-worker.ts): left alone here.
 * Clients' published pages, forms, checkouts and portals are left completely alone.
 * It also shows push notifications (docs/PUSH.md) and opens the app at the notification's link when tapped.
 */
// Bump to drop the old cache on every installed phone (asr-v2: ASR Media Pro's icon instead of the placeholder).
const VERSION = "asr-v2";
const STATIC = `${VERSION}-static`;
const OFFLINE = "/offline.html";
// ASR Media Pro's icon beside each notification, and its mark alone for the status bar (Android uses only the
// badge's shape, so it's the white mark on transparent). A push about a white-label agency's screens brings that
// agency's own icon (`icon`, an /api/app-icon path) and leaves the badge to the browser.
const ICON = "/icon-192.png";
const BADGE = "/brand/push-badge.png";
const APP_PATHS = /^\/(?:$|s\/|agency\/|account(?:\/|$)|admin(?:\/|$)|workspaces(?:\/|$)|login(?:\/|$))/;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC).then((c) => c.addAll([OFFLINE, ICON, BADGE, "/icon.svg"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION) && !k.startsWith("asr-voice-")).map((k) => caches.delete(k))))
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

// Push notifications (docs/PUSH.md): { title, body, link, tag, kind, topic, icon }. A tag replaces the earlier notification for
// the same conversation instead of stacking them. Calls (docs/COMM-HUB.md "Calls"): "call" rings (Answer / Decline,
// vibration, stays on screen; sent again every 2 s while it rings, each one alerting again), "missed-call" replaces it
// with a normal notification, "call-ended" replaces it quietly and closes it. Chat and DM messages carry their topic:
// every device gets them, and this one skips showing it only while one of its own windows is visible, focused and on
// that very topic (docs/COMM-HUB.md "Push").
const TOPIC_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Safari ends a push subscription after a few pushes that showed nothing, so there a skipped one is shown silently and
// closed at once instead.
const MUST_SHOW = (() => {
  const ua = (self.navigator && self.navigator.userAgent) || "";
  return /AppleWebKit/.test(ua) && !/(Chrome|Chromium|CriOS|Edg|Android)/.test(ua);
})();

/** Which topic an open window shows (its chat answers; anything that doesn't answer within 300 ms shows nothing). */
function askShowing(win) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    try {
      const channel = new MessageChannel();
      channel.port1.onmessage = (e) => finish(e.data || null);
      win.postMessage({ type: "asr-showing-topic" }, [channel.port2]);
    } catch {
      finish(null);
    }
    setTimeout(() => finish(null), 300);
  });
}

/** True only when this device has a visible, focused window of the app showing `topic`. When unsure: false (show it). */
function showingHere(topic) {
  if (!topic || !TOPIC_ID.test(topic)) return Promise.resolve(false);
  return self.clients
    .matchAll({ type: "window", includeUncontrolled: true })
    .then((wins) => {
      const open = wins.filter((w) => w.visibilityState === "visible" && w.focused && new URL(w.url).origin === self.location.origin);
      return Promise.all(open.map(askShowing));
    })
    .then((answers) => answers.some((a) => a && a.topic === topic && a.visible === true && a.focused === true))
    .catch(() => false);
}

function showSkipped() {
  if (!MUST_SHOW) return Promise.resolve();
  return self.registration
    .showNotification("ASR", { tag: "asr-seen", silent: true, data: { link: "/" } })
    .then(() => self.registration.getNotifications({ tag: "asr-seen" }))
    .then((list) => list.forEach((n) => n.close()));
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  // Only a path in this app ("//host" or "/\\host" would leave it).
  const link = typeof data.link === "string" && /^\/(?![\/\\])/.test(data.link) ? data.link : "/";
  const tag = data.tag ? String(data.tag) : undefined;
  const kind = data.kind === "call" || data.kind === "missed-call" || data.kind === "call-ended" ? data.kind : null;
  const ringing = kind === "call" || (!kind && typeof tag === "string" && tag.startsWith("call-"));
  const callId = tag && tag.startsWith("call-") ? tag.slice(5) : null;
  // The agency's own icon: only a path in this app, like the link.
  const ownIcon = typeof data.icon === "string" && data.icon.length <= 600 && /^\/(?![\/\\])\S*$/.test(data.icon) ? data.icon : null;
  const options = {
    body: String(data.body || ""),
    icon: ownIcon || ICON,
    badge: ownIcon ? undefined : BADGE,
    tag,
    renotify: Boolean(tag) && kind !== "call-ended",
    silent: kind === "call-ended",
    // An incoming call stays on screen until it's answered or dismissed.
    requireInteraction: ringing,
    data: { link, kind, callId },
  };
  if (ringing) {
    options.vibrate = [700, 300, 700, 300, 700];
    options.actions = [
      { action: "decline", title: "Decline" },
      { action: "answer", title: "Answer" },
    ];
  }
  const show = () => {
    const shown = self.registration.showNotification(String(data.title || "ASR"), options);
    return kind === "call-ended"
      ? shown
          .then(() => new Promise((resolve) => setTimeout(resolve, 3000)))
          .then(() => self.registration.getNotifications({ tag }))
          .then((list) => list.forEach((n) => n.data && n.data.kind === "call-ended" && n.close()))
      : shown;
  };
  const topic = !kind && typeof data.topic === "string" ? data.topic : null;
  event.waitUntil((topic ? showingHere(topic).then((here) => (here ? showSkipped() : show())) : show()).then(updateBadge));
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
  const data = event.notification.data || {};
  // "Decline" on a ringing call: ends it without opening the app (only while it still rings for this person).
  if (event.action === "decline" && data.callId) {
    event.waitUntil(
      fetch(`/api/comm-calls/${encodeURIComponent(data.callId)}/decline`, { method: "POST", credentials: "same-origin" })
        .catch(() => undefined)
        .then(updateBadge),
    );
    return;
  }
  const link = data.link || "/";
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
