// Mini apps' runtime (docs/COMMUNITY.md "Mini apps"): the document a member's browser runs in a sandboxed iframe
// (scripts only: no same-origin, so the app never sees the portal's cookies, storage or pages), and the small bridge
// (`window.asrApp`) it talks to the portal through with postMessage. No database code here: the portal's client
// component imports it.

import type { StudentEngagement } from "./community-points";

export const APP_STATUSES = ["draft", "published", "archived"] as const;
export type AppStatus = (typeof APP_STATUSES)[number];
export const APP_PLACEMENTS = ["community", "courses"] as const;
export type AppPlacement = (typeof APP_PLACEMENTS)[number];
/** The event that checks the member in for the day (once a day across apps, check-in posts and the button). */
export const APP_CHECKIN_EVENT = "checkin";

export const APP_LIMITS = {
  html: 200_000,
  css: 100_000,
  js: 200_000,
  events: 50,
  stateValue: 16_384,
  stateKeys: 100,
  payload: 4_000,
  eventsPerDay: 500,
} as const;
export const APP_SLUG = /^[a-z0-9][a-z0-9-]{1,59}$/;
export const APP_EVENT_KEY = /^[a-z0-9_.:-]{1,60}$/;
export const APP_STATE_KEY = /^[A-Za-z0-9_.:-]{1,80}$/;

/** Iframe sandbox: scripts, forms, new tabs and alerts; never same-origin or top navigation. */
export const APP_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals";

/** What the app gets about where it runs and who's using it. */
export type AppBoot = {
  app: { id: string; slug: string; name: string; version: number };
  member: { firstName: string | null };
  state: Record<string, unknown>;
  allowedEvents: string[];
  checkinsEnabled: boolean;
  placement: AppPlacement;
  /** The portal's brand colour, as `--brand` in the app. */
  brand?: string | null;
  /** A team member's "Preview as member": nothing is saved. */
  preview?: boolean;
};

/** What `asrApp.getProgress()` gives an app: the signed-in member's own numbers, never anyone else's. */
export type AppProgress = {
  points: number;
  thisWeek: number;
  level: { number: number; name: string; imageUrl: string | null };
  /** null: they're on the last level. */
  nextLevel: { number: number; name: string; pointsToGo: number } | null;
  /** Days in a row: `current` and `longest` for any activity, `checkin` for daily check-ins. */
  streak: { current: number; longest: number; checkin: number };
  /** The badges they've earned, newest first. */
  badges: { id: string; name: string; description: string | null; icon: string | null; color: string | null; image_url: string | null; awarded_at: string | null }[];
};

/** What the editor's preview answers getProgress() with. */
export const SAMPLE_PROGRESS: AppProgress = {
  points: 42,
  thisWeek: 12,
  level: { number: 3, name: "Contributor", imageUrl: null },
  nextLevel: { number: 4, name: "Regular", pointsToGo: 23 },
  streak: { current: 7, longest: 12, checkin: 5 },
  badges: [{ id: "sample-streak-7", name: "7-day streak", description: "Active 7 days in a row", icon: "flame", color: null, image_url: null, awarded_at: "2026-01-07T09:00:00.000Z" }],
};

/** The member's own engagement (app.student_engagement) as an app gets it: only these fields. */
export function appProgress(e: StudentEngagement): AppProgress {
  const next = e.next_level;
  return {
    points: e.points,
    thisWeek: e.this_week,
    level: { number: e.level, name: e.level_name?.trim() || `Level ${e.level}`, imageUrl: e.level_badge_image_url ?? null },
    nextLevel: next ? { number: next.level, name: next.name, pointsToGo: Math.max(0, next.at - e.points) } : null,
    streak: {
      current: e.streaks.activity?.current ?? 0,
      longest: Math.max(e.streaks.activity?.longest ?? 0, e.streaks.checkin?.longest ?? 0),
      checkin: e.streaks.checkin?.current ?? 0,
    },
    badges: e.badges.map((b) => ({ id: b.id, name: b.name, description: b.description, icon: b.icon, color: b.color, image_url: b.image_url, awarded_at: b.awarded_at ?? null })),
  };
}

/** Messages between the app and the portal. */
export type AppRequest =
  | { __asrApp: 1; id: number; op: "getProgress" }
  | { __asrApp: 1; id: number; op: "setState"; key: string; value: unknown }
  | { __asrApp: 1; id: number; op: "getState" }
  | { __asrApp: 1; id: number; op: "event"; key: string; payload?: unknown };
export type AppResize = { __asrApp: 1; op: "resize"; height: number };
export type AppReply = { __asrApp: 1; id: number; ok: boolean; result?: unknown; error?: string };

/** The portal tells a frame it's listening: apps in the page's own HTML start before the portal's code does. */
export const APP_HELLO = { __asrApp: 1, op: "hello" } as const;

/** Safe inside a <script> element: no "</script>", "<!--" or line separators can end it early. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
const inScript = (code: string) => code.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
const inStyle = (code: string) => code.replace(/<\/(style)/gi, "<\\/$1");

/**
 * The bridge, run before the app's own code. `asrApp.getState(key?)` is synchronous (the member's saved state came
 * with the page); `setState(key, value)` (null removes), `reloadState()`, `getProgress()` (the member's own points, level,
 * streak and badges), `track(event, payload?)` and `checkin(payload?)` return promises. `asrApp.ready(fn)` runs fn once the page has loaded.
 */
const BRIDGE = `(function () {
  var boot = window.__ASR_APP_BOOT__ || {};
  var state = boot.state || {};
  // Not from 1: a frame that loads again must not reuse ids the portal already answered.
  var seq = Math.floor(Math.random() * 1e9), waiting = {};
  var last = 0;
  var copy = function (v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); };
  function send(op, data) {
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      var msg = { __asrApp: 1, id: id, op: op };
      for (var k in data || {}) msg[k] = data[k];
      waiting[id] = { resolve: resolve, reject: reject, msg: msg };
      parent.postMessage(msg, "*");
      setTimeout(function () { if (waiting[id]) { delete waiting[id]; reject(new Error("The portal didn't answer. Check your connection.")); } }, 20000);
    });
  }
  window.addEventListener("message", function (e) {
    if (e.source !== parent) return;
    var d = e.data;
    if (d && d.__asrApp === 1 && d.op === "hello") {
      // The portal just started listening: what the app asked for before that never reached it. It skips repeats by id.
      for (var id in waiting) parent.postMessage(waiting[id].msg, "*");
      last = 0; size();
      return;
    }
    if (!d || d.__asrApp !== 1 || typeof d.id !== "number" || !waiting[d.id]) return;
    var w = waiting[d.id]; delete waiting[d.id];
    if (d.ok) w.resolve(d.result); else w.reject(new Error(d.error || "That didn't work. Try again."));
  });
  var api = {
    app: boot.app, member: boot.member, placement: boot.placement, allowedEvents: boot.allowedEvents || [],
    checkinsEnabled: !!boot.checkinsEnabled, preview: !!boot.preview,
    getState: function (key) { return key === undefined ? copy(state) : (Object.prototype.hasOwnProperty.call(state, key) ? copy(state[key]) : null); },
    setState: function (key, value) {
      var v = value === undefined ? null : copy(value);
      return send("setState", { key: key, value: v }).then(function () { if (v === null) delete state[key]; else state[key] = v; return true; });
    },
    removeState: function (key) { return api.setState(key, null); },
    reloadState: function () { return send("getState").then(function (s) { state = s || {}; return copy(state); }); },
    getProgress: function () { return send("getProgress"); },
    track: function (eventKey, payload) { return send("event", { key: eventKey, payload: payload || {} }); },
    checkin: function (payload) { return send("event", { key: "${APP_CHECKIN_EVENT}", payload: payload || {} }).then(function (r) { return (r && r.checkin) || null; }); },
    ready: function (fn) { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { fn(api); }); else fn(api); },
  };
  window.asrApp = api;
  function size() {
    var h = Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0));
    if (h !== last) { last = h; parent.postMessage({ __asrApp: 1, op: "resize", height: h }, "*"); }
  }
  window.addEventListener("load", size);
  document.addEventListener("DOMContentLoaded", function () {
    size();
    if (window.ResizeObserver) new ResizeObserver(size).observe(document.body);
  });
})();`;

/** The policy inside the app: its own inline code, https resources, nothing from the portal's origin by cookie. */
export const APP_CSP =
  "default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src https: data: blob:; media-src https: data: blob:; font-src https: data:; connect-src https:; frame-src https:; form-action 'none'; base-uri 'none'";

const BASE_CSS = `*,*::before,*::after{box-sizing:border-box}html{-webkit-text-size-adjust:100%}body{margin:0;padding:16px;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#0b0b10;background:transparent;overflow-wrap:anywhere}img,video{max-width:100%;height:auto}button,input,select,textarea{font:inherit}`;

/** The whole document the iframe runs (`srcdoc`): the team's HTML, CSS and JS, with the bridge in front. */
export function appDocument(code: { html: string; css: string; js: string }, boot: AppBoot): string {
  const brand = boot.brand && /^#[0-9a-f]{3,8}$/i.test(boot.brand) ? boot.brand : "#4f46e5";
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${APP_CSP}">`,
    `<style>:root{--brand:${brand}}${BASE_CSS}</style>`,
    code.css ? `<style>${inStyle(code.css)}</style>` : "",
    `<script>window.__ASR_APP_BOOT__=${scriptJson(boot)};</script>`,
    `<script>${BRIDGE}</script>`,
    "</head><body>",
    code.html,
    code.js ? `<script>${inScript(code.js)}</script>` : "",
    "</body></html>",
  ].join("");
}

/** A request from an app, checked before it goes anywhere (null: not one of ours, or malformed). */
export function parseAppRequest(data: unknown): AppRequest | AppResize | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.__asrApp !== 1) return null;
  if (d.op === "resize") return typeof d.height === "number" && Number.isFinite(d.height) ? { __asrApp: 1, op: "resize", height: d.height } : null;
  if (typeof d.id !== "number" || !Number.isInteger(d.id)) return null;
  if (d.op === "getState") return { __asrApp: 1, id: d.id, op: "getState" };
  // Always the signed-in member's: anything else the app sends with it (someone's id, say) is dropped here.
  if (d.op === "getProgress") return { __asrApp: 1, id: d.id, op: "getProgress" };
  if (d.op === "setState" && typeof d.key === "string") return { __asrApp: 1, id: d.id, op: "setState", key: d.key, value: d.value };
  if (d.op === "event" && typeof d.key === "string") return { __asrApp: 1, id: d.id, op: "event", key: d.key, payload: d.payload };
  return null;
}

/** Why a state value or event can't be saved, before a round trip (null: fine). */
export function appStateProblem(key: string, value: unknown): string | null {
  if (!APP_STATE_KEY.test(key)) return "State keys are 1-80 letters, digits, _ . : or -.";
  if (value === null || value === undefined) return null;
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    return "Save plain JSON (text, numbers, lists and objects).";
  }
  if (text === undefined) return "Save plain JSON (text, numbers, lists and objects).";
  if (text.length > APP_LIMITS.stateValue) return "That's more than 16 KB for one key. Split it across keys.";
  return null;
}
export function appEventProblem(key: string, payload: unknown, allowed: string[]): string | null {
  if (!APP_EVENT_KEY.test(key) || !allowed.includes(key)) return `This app can't send "${key.slice(0, 60)}". Add it to the app's allowed events.`;
  if (payload !== undefined && payload !== null && (typeof payload !== "object" || Array.isArray(payload))) return "An event's details are one object, like { habit: 'water' }.";
  if (payload && JSON.stringify(payload).length > APP_LIMITS.payload) return "An event's details are at most 4,000 characters.";
  return null;
}

/** What members' apps are told when the portal refuses something. */
export const APP_REASONS: Record<string, string> = {
  not_found: "This app isn't available.",
  locked: "This app is for members of a higher tier.",
  bad_key: "State keys are 1-80 letters, digits, _ . : or -.",
  too_big: "That's more than 16 KB for one key.",
  too_many: "This app already saved 100 keys for you. Remove some first.",
  not_allowed: "This app can't send that event.",
  bad_payload: "An event's details are one object of at most 4,000 characters.",
  limit: "That's the most this app can record for you today.",
};

/** A short guide to the bridge, for the editor and MCP. */
export const APP_BRIDGE_GUIDE = `Your HTML, CSS and JS run in a sandboxed frame (no access to the portal's pages, cookies or storage). Use window.asrApp:
- asrApp.member.firstName, asrApp.app.{id,slug,name,version}, asrApp.placement ("community" or "courses"), asrApp.preview (true in a team preview: nothing is saved)
- asrApp.getState(key?) → the member's saved value (or all of it), synchronously
- await asrApp.setState(key, value) → saves JSON for this member (16 KB a key, 100 keys; null removes)
- await asrApp.reloadState()
- await asrApp.getProgress() → the signed-in member's own progress, read only: { points, thisWeek, level: { number, name, imageUrl }, nextLevel: { number, name, pointsToGo } or null, streak: { current, longest, checkin }, badges: [{ id, name, description, icon, color, image_url, awarded_at }] } (badges they've earned; image_url is the badge's picture or null). It takes no arguments: an app can't read another member's. Sample numbers in a team preview
- await asrApp.track(eventKey, details?) → records an allowed event (details: an object, 4,000 characters; 500 events a day)
- await asrApp.checkin(details?) → the daily check-in (add "checkin" to allowed events); returns { ok, new, points, streak } and counts once a day across apps, check-in posts and the button
- asrApp.ready(fn) runs fn once the page has loaded. The frame grows with your content; --brand is the portal's colour. https images, fonts and fetches work.`;

/** A small working app to start from: a daily check-in with a streak note. */
export const APP_STARTER = {
  html: `<main class="card">
  <h1>Daily check-in</h1>
  <p id="hello">Hi! How are you showing up today?</p>
  <textarea id="note" rows="3" placeholder="One line about today (optional)"></textarea>
  <button id="go">Check in</button>
  <p id="status" role="status"></p>
</main>`,
  css: `.card{max-width:520px;margin:0 auto;padding:20px;border-radius:16px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{margin:0 0 8px;font-size:22px}
textarea{width:100%;margin:12px 0;padding:10px;border:1px solid #d0d5dd;border-radius:12px}
button{width:100%;min-height:44px;border:0;border-radius:12px;background:var(--brand);color:#fff;font-weight:600;cursor:pointer}
button:disabled{opacity:.6}`,
  js: `asrApp.ready(function (app) {
  var name = app.member.firstName;
  if (name) document.getElementById("hello").textContent = "Hi " + name + "! How are you showing up today?";
  var last = app.getState("last_note");
  if (last) document.getElementById("status").textContent = "Last time: " + last;
  document.getElementById("go").addEventListener("click", async function () {
    var btn = this; btn.disabled = true;
    var note = document.getElementById("note").value.trim();
    try {
      var r = await app.checkin(note ? { note: note } : {});
      if (note) await app.setState("last_note", note);
      document.getElementById("status").textContent = r && r.new ? "Checked in! +" + r.points + (r.points === 1 ? " point" : " points") + " · streak " + r.streak : "You're already checked in today.";
    } catch (e) {
      document.getElementById("status").textContent = e.message;
    }
    btn.disabled = false;
  });
});`,
  allowedEvents: [APP_CHECKIN_EVENT],
};
