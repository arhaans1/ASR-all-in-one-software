/**
 * The native first-party tracker (docs/FORMS.md "Tracking"). Pure functions, safe in the browser,
 * the proxy and the server. The server is the source of truth: the proxy keeps the visit in
 * first-party cookies set with HTTP headers, and form submissions add the IP and browser from the
 * request. The page address is never changed.
 */
import { STANDARD_META_EVENTS } from "./meta-event-names";
import { fillMetaAdNames, firstKey, TOUCH_ALIASES, TOUCH_KEYS, TOUCH_MAX, trackingField, TRACKING_FIELDS, type TouchKey } from "./tracking-fields";

export type Touch = Partial<Record<TouchKey, string>>;

/** What the `_asr_t` cookie holds: the first and latest touch, the landing page and the first referrer. */
export type TrackingState = { f?: Touch; l?: Touch; lp?: string; ir?: string };

/** The tracking fields as stored on a contact / submission (key → value, empty values left out). */
export type TrackingValues = Record<string, string>;

export const COOKIE = { fbc: "_fbc", fbp: "_fbp", visitor: "_asr_vid", session: "_asr_sid", state: "_asr_t" } as const;
export const DAY = 86_400;
export const COOKIE_MAX_AGE = { fbc: 90 * DAY, fbp: 90 * DAY, visitor: 365 * DAY, session: 30 * 60, state: 365 * DAY } as const;
/**
 * Which cookie holds the visit state for a page. On the shared app address every client account's pages live under
 * `/p/<account id>/…` (and `/site/<account id>/…`), so the state is kept per account there (`_asr_t_<id without
 * dashes>`): one visitor's first touch on one client's page never shows up on another client's lead. Everything else
 * (custom domains, which already have their own cookies, and hosted forms, booking and checkout pages) uses `_asr_t`.
 */
export function stateCookieFor(url: string | null | undefined): string {
  if (!url) return COOKIE.state;
  let path: string;
  try {
    path = new URL(url, "https://x.invalid").pathname;
  } catch {
    return COOKIE.state;
  }
  const m = /^\/(?:p|site)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i.exec(path);
  return m ? `${COOKIE.state}_${m[1]!.replace(/-/g, "").toLowerCase()}` : COOKIE.state;
}

/** The state cookie stays under this many bytes (values are dropped from the latest touch, then the first). */
export const STATE_MAX_BYTES = 3000;

/**
 * Whether an ad parameter's value is real. Empty, "undefined", "null" and unrendered merge tags
 * (`{{campaign.name}}`, which ad platforms sometimes send literally) are not. Over-long values are
 * junk: they're dropped, never cut (an id cut short is a wrong id).
 */
export function isValidValue(v: unknown, max = TOUCH_MAX): v is string {
  if (typeof v !== "string") return false;
  const s = v.trim();
  if (!s || s.length > max) return false;
  if (/^(undefined|null|none|nan)$/i.test(s)) return false;
  if (s.includes("{{") || s.includes("}}")) return false;
  // Control characters never belong in a parameter.
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\u007f]/.test(s);
}

function toUrl(url: string | URL): URL | null {
  try {
    return typeof url === "string" ? new URL(url) : url;
  } catch {
    return null;
  }
}

/**
 * The touch in a page address: the ad parameters it carries (utm_*, placement, site source, device and click ids), with
 * Meta's own names read too (`campaign_id` → `utm_campaign_id`…, TOUCH_ALIASES) and parameter names matched ignoring
 * case. A Facebook / Instagram touch gets its ad set and ad from `utm_term` / `utm_content` when it has none
 * (fillMetaAdNames). Null when it carries none (a direct or returning visit). Values keep their exact case.
 */
export function parseTouch(url: string | URL): Touch | null {
  const u = toUrl(url);
  if (!u) return null;
  // The first valid value of each name, names lowercased.
  const params = new Map<string, string>();
  u.searchParams.forEach((v, k) => {
    const key = k.trim().toLowerCase();
    if (!params.has(key) && isValidValue(v)) params.set(key, v.trim());
  });
  const touch: Touch = {};
  for (const k of TOUCH_KEYS) {
    const v = params.get(k);
    if (v) touch[k] = v;
  }
  for (const [alias, k] of Object.entries(TOUCH_ALIASES)) {
    const v = params.get(alias);
    if (v && !touch[k]) touch[k] = v;
  }
  return Object.keys(touch).length ? fillMetaAdNames(touch) : null;
}

// ── Meta browser ids ────────────────────────────────────────────────────────────────────────

const FBC = /^fb\.[0-2]\.(\d{10,16})\.([A-Za-z0-9_-]{1,390})$/;
const FBP = /^fb\.[0-2]\.(\d{10,16})\.(\d{1,20})$/;

/** Meta's click id format: fb.<subdomainIndex>.<creationTimeMs>.<fbclid>. Made on our side, the index is 1. */
export const buildFbc = (fbclid: string, ms: number) => `fb.1.${Math.floor(ms)}.${fbclid}`;
export const isValidFbc = (v: unknown): v is string => typeof v === "string" && FBC.test(v);
/** The fbclid inside an fbc value. */
export const fbcClickId = (fbc: string) => FBC.exec(fbc)?.[2] ?? null;
/** Meta's browser id: fb.1.<creationTimeMs>.<random digits>. */
export const buildFbp = (ms: number, rand: string) => `fb.1.${Math.floor(ms)}.${rand}`;
export const isValidFbp = (v: unknown): v is string => typeof v === "string" && FBP.test(v);

/**
 * The fbc to keep after a visit (Meta's rule): a new one only when the address carries an fbclid
 * that's new or different from the cookie's, otherwise the cookie as it is (never regenerated).
 */
export function nextFbc(current: string | undefined | null, fbclid: string | undefined, nowMs: number): string | null {
  const valid = isValidFbc(current) ? current : null;
  if (fbclid && /^[A-Za-z0-9_-]{1,390}$/.test(fbclid) && (!valid || fbcClickId(valid) !== fbclid)) return buildFbc(fbclid, nowMs);
  return valid;
}

/** Meta's click and browser ids carried to another domain in the address (next-step.ts, after paying). */
export const CARRY_FBC_PARAM = "asr_fbc";
export const CARRY_FBP_PARAM = "asr_fbp";

/** The carried fbc / fbp in an address, when valid. */
export function carriedMetaIds(url: string | URL): { fbc: string | null; fbp: string | null } {
  let u: URL;
  try {
    u = typeof url === "string" ? new URL(url) : url;
  } catch {
    return { fbc: null, fbp: null };
  }
  const fbc = u.searchParams.get(CARRY_FBC_PARAM);
  const fbp = u.searchParams.get(CARRY_FBP_PARAM);
  return { fbc: isValidFbc(fbc) ? fbc : null, fbp: isValidFbp(fbp) ? fbp : null };
}

/** Ten random digits (for a new fbp). */
export function randomDigits(n = 10): string {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => String(b % 10)).join("");
}

const ID = /^[A-Za-z0-9_-]{8,64}$/;
export const isValidId = (v: unknown): v is string => typeof v === "string" && ID.test(v);
export const newId = () => globalThis.crypto.randomUUID();
const EVENT_ID = /^[A-Za-z0-9_.:-]{8,100}$/;
export const isValidEventId = (v: unknown): v is string => typeof v === "string" && EVENT_ID.test(v);

// ── Merging visits ──────────────────────────────────────────────────────────────────────────

/** What forms.js adds to a pop-up's or embed's address (the page's look, the page's tracking): never stored. */
const INTERNAL_PARAMS = ["asr_trk", "asr_style", "asr_parent", "asr_popup"];

/** A page address as stored: http(s) only, without forms.js's internal parameters. */
const cleanUrl = (v: unknown, max = 1000): string | undefined => {
  if (typeof v !== "string") return undefined;
  const u = toUrl(v.trim());
  if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) return undefined;
  // Only touched when there's something to remove: deleting rewrites the whole query (%20 becomes +), and the address
  // is kept exactly as the visitor arrived otherwise.
  if (u.searchParams.has("asr_parent")) u.searchParams.delete("embed");
  for (const k of INTERNAL_PARAMS) if (u.searchParams.has(k)) u.searchParams.delete(k);
  if (/(^#|&)asr_trk=/.test(u.hash)) u.hash = "";
  return u.toString().slice(0, max);
};
export { cleanUrl as cleanPageUrl };

/** The first referrer of a visit that came from nowhere (typed, bookmarked, an app): like the original GHL script. */
export const DIRECT_REFERRER = "direct";
const cleanReferrer = (v: unknown, max = 1000): string | undefined => (v === DIRECT_REFERRER ? DIRECT_REFERRER : cleanUrl(v, max));

const sameTouch = (a: Touch | undefined, b: Touch | undefined) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

/**
 * Adds a visit to the state. A touch is atomic: when the address carries any ad parameter, the
 * whole latest touch is replaced (keys it lacks become empty), so two visits never mix. A visit
 * without one leaves the latest touch alone. First touch, landing page and first referrer are
 * written once. Returns the same object when nothing changed.
 */
const CLICK_ID_KEYS: readonly TouchKey[] = ["fbclid", "gclid", "msclkid"];
/** True when `touch` has only click ids (and the device), and each is the one `latest` already has. */
function sameClickOnly(latest: Touch | undefined, touch: Touch): boolean {
  if (!latest) return false;
  const keys = (Object.keys(touch) as TouchKey[]).filter((k) => touch[k] && k !== "device");
  return keys.length > 0 && keys.every((k) => CLICK_ID_KEYS.includes(k) && latest[k] === touch[k]);
}

export function mergeTracking(prev: TrackingState | null, visit: { touch: Touch | null; url?: string; referrer?: string | null; host?: string }): TrackingState {
  const state: TrackingState = { ...(prev ?? {}) };
  let changed = false;
  // A visit that carries only the click id the latest touch already has (a reload, a bookmark of the ad's page, a link
  // that dropped the UTMs) is the same ad click: the latest touch keeps its campaign, ad set and ad.
  if (visit.touch && !sameClickOnly(state.l, visit.touch)) {
    if (!sameTouch(state.l, visit.touch)) {
      state.l = { ...visit.touch };
      changed = true;
    }
    if (!state.f || !Object.keys(state.f).length) {
      state.f = { ...visit.touch };
      changed = true;
    }
  }
  if (!state.lp && visit.url) {
    const lp = cleanUrl(visit.url);
    if (lp) {
      state.lp = lp;
      changed = true;
    }
  }
  const firstVisit = !prev?.lp && !prev?.ir;
  if (!state.ir && visit.referrer) {
    const ref = cleanUrl(visit.referrer);
    // Our own pages linking to each other aren't a referrer.
    const refHost = ref ? toUrl(ref)?.hostname.toLowerCase() : undefined;
    if (ref && refHost && refHost !== (visit.host ?? "").toLowerCase()) {
      state.ir = ref;
      changed = true;
    }
  }
  // The first visit came from nowhere: say so, rather than leaving it blank.
  if (!state.ir && firstVisit && state.lp) {
    state.ir = DIRECT_REFERRER;
    changed = true;
  }
  return changed ? state : (prev ?? state);
}

// ── The state cookie ────────────────────────────────────────────────────────────────────────

function b64urlEncode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s: string): string | null {
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

function cleanTouch(t: unknown): Touch | undefined {
  if (!t || typeof t !== "object") return undefined;
  const out: Touch = {};
  for (const k of TOUCH_KEYS) {
    const v = (t as Record<string, unknown>)[k];
    if (isValidValue(v)) out[k] = v.trim();
  }
  return Object.keys(out).length ? out : undefined;
}

/** Reads the `_asr_t` cookie (anything malformed reads as no state). */
export function decodeState(raw: string | undefined | null): TrackingState | null {
  if (!raw || raw.length > STATE_MAX_BYTES * 2) return null;
  const json = b64urlDecode(raw);
  if (!json) return null;
  try {
    const o = JSON.parse(json) as Record<string, unknown>;
    if (!o || typeof o !== "object") return null;
    const state: TrackingState = {};
    const f = cleanTouch(o.f);
    const l = cleanTouch(o.l);
    if (f) state.f = f;
    if (l) state.l = l;
    const lp = cleanUrl(o.lp);
    const ir = cleanReferrer(o.ir);
    if (lp) state.lp = lp;
    if (ir) state.ir = ir;
    return state;
  } catch {
    return null;
  }
}

/** Writes the state for the cookie, under STATE_MAX_BYTES (long URLs are shortened first). */
export function encodeState(state: TrackingState): string {
  const s: TrackingState = { ...state };
  let out = b64urlEncode(JSON.stringify(s));
  for (const [key, max] of [["ir", 300], ["lp", 300], ["ir", 0], ["lp", 0]] as const) {
    if (out.length <= STATE_MAX_BYTES) break;
    if (s[key]) s[key] = max ? s[key]!.slice(0, max) : undefined;
    out = b64urlEncode(JSON.stringify(s));
  }
  if (out.length > STATE_MAX_BYTES) out = b64urlEncode(JSON.stringify({ f: s.f }));
  if (out.length > STATE_MAX_BYTES) out = "";
  return out;
}

// ── Values for contacts and submissions ─────────────────────────────────────────────────────

export type VisitIds = { fbc?: string | null; fbp?: string | null; visitorId?: string | null; sessionId?: string | null };

/** The tracking fields (TRACKING_FIELDS keys) for a state and the visitor's ids. */
export function trackingToFields(state: TrackingState | null, ids: VisitIds = {}): TrackingValues {
  const out: TrackingValues = {};
  for (const k of TOUCH_KEYS) {
    const last = state?.l?.[k];
    const first = state?.f?.[k];
    if (last) out[k] = last;
    if (first) out[firstKey(k)] = first;
  }
  if (state?.lp) out.landing_page_url = state.lp;
  if (state?.ir) out.initial_referrer = state.ir;
  if (isValidFbc(ids.fbc)) out.fbc = ids.fbc;
  if (isValidFbp(ids.fbp)) out.fbp = ids.fbp;
  if (isValidId(ids.visitorId)) out.visitor_id = ids.visitorId;
  if (isValidId(ids.sessionId)) out.session_id = ids.sessionId;
  return out;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9a-f:]{2,39}$/i;
/** A real IPv4 or IPv6 address (no ports, brackets or spaces). */
export function isValidIp(v: unknown): v is string {
  if (typeof v !== "string") return false;
  if (IPV4.test(v)) return true;
  return IPV6.test(v) && v.includes(":") && (v.match(/::/g)?.length ?? 0) <= 1;
}

/**
 * Anything the browser sends, cleaned: only tracking keys, each checked for its kind (ids, urls,
 * fbc / fbp formats) and length. The IP and browser are never taken from the browser.
 */
export function sanitizeIncoming(obj: unknown): TrackingValues {
  const out: TrackingValues = {};
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  const src = obj as Record<string, unknown>;
  for (const f of TRACKING_FIELDS) {
    const v = src[f.key];
    if (f.key === "ip_address" || f.key === "user_agent") continue;
    let clean: string | undefined;
    if (f.key === "fbc") clean = isValidFbc(v) ? v : undefined;
    else if (f.key === "fbp") clean = isValidFbp(v) ? v : undefined;
    else if (f.key === "visitor_id" || f.key === "session_id") clean = isValidId(v) ? v : undefined;
    else if (f.key === "event_id") clean = isValidEventId(v) ? v : undefined;
    else if (f.key === "initial_referrer") clean = cleanReferrer(v, f.max);
    else if (f.type === "url") clean = cleanUrl(v, f.max);
    else clean = isValidValue(v, f.max) ? v.trim() : undefined;
    if (clean) out[f.key] = clean;
  }
  return out;
}

const hasAny = (values: TrackingValues, keys: readonly string[]) => keys.some((k) => !!values[k]);
const FIRST_KEYS = TOUCH_KEYS.map(firstKey);

/**
 * Fills gaps in what the server knows (the cookies) with what the browser sent (an embedded form
 * on another site, a sandboxed website page). Touches stay whole: the browser's latest or first
 * touch is used only when the server has none of that touch.
 */
export function fillFromBrowser(server: TrackingValues, browser: TrackingValues): TrackingValues {
  const out: TrackingValues = { ...server };
  const useLast = !hasAny(server, TOUCH_KEYS);
  const useFirst = !hasAny(server, FIRST_KEYS);
  for (const [k, v] of Object.entries(browser)) {
    if (out[k]) continue;
    if ((TOUCH_KEYS as readonly string[]).includes(k) && !useLast) continue;
    if (FIRST_KEYS.includes(k as (typeof FIRST_KEYS)[number]) && !useFirst) continue;
    out[k] = v;
  }
  // A browser that only knew the latest touch: that's its first touch too.
  if (useFirst && !hasAny(out, FIRST_KEYS)) for (const k of TOUCH_KEYS) if (out[k]) out[firstKey(k)] = out[k]!;
  return out;
}

/**
 * The visitor's IP from the hosting headers. A client domain behind Cloudflare reaches us from Cloudflare's addresses, so
 * its cf-connecting-ip (the visitor) comes first; then x-real-ip and the first x-forwarded-for address (Vercel's).
 */
export function requestIp(headers: { get(name: string): string | null }): string | null {
  const candidates = [headers.get("cf-connecting-ip") ?? "", headers.get("x-real-ip") ?? "", ...(headers.get("x-forwarded-for") ?? "").split(",")].map((s) => s.trim()).filter(Boolean);
  const valid = candidates.filter(isValidIp);
  return valid[0] ?? null;
}

export type CookieReader = (name: string) => string | undefined;

/** fillMetaAdNames for a contact's latest and first touch (values from forms.js or older cookies have none yet). */
export function withMetaAdNames(values: TrackingValues): TrackingValues {
  const latest = fillMetaAdNames(Object.fromEntries(TOUCH_KEYS.flatMap((k) => (values[k] ? [[k, values[k]]] : []))) as Touch);
  const first = fillMetaAdNames(Object.fromEntries(TOUCH_KEYS.flatMap((k) => (values[firstKey(k)] ? [[k, values[firstKey(k)]]] : []))) as Touch);
  const out = { ...values };
  for (const k of TOUCH_KEYS) {
    if (latest[k] && !out[k]) out[k] = latest[k]!;
    if (first[k] && !out[firstKey(k)]) out[firstKey(k)] = first[k]!;
  }
  return out;
}

/**
 * What a form submission stores: the cookies (the proxy's visit state and Meta ids), gaps filled
 * from the browser's values, then the request's IP and browser, the page and a per-submission
 * event id (the browser's, when valid, so the Meta Pixel event can use the same one).
 */
export function captureRequestTracking(input: { headers: { get(name: string): string | null }; cookie: CookieReader; body: unknown; nowMs: number }): TrackingValues {
  const { headers, cookie, nowMs } = input;
  const browser = sanitizeIncoming(input.body);
  // A submission from a client account's page on the shared address reads that account's state (stateCookieFor).
  const scoped = stateCookieFor(headers.get("referer"));
  const state = decodeState((scoped !== COOKIE.state ? cookie(scoped) : undefined) ?? cookie(COOKIE.state));
  const server = trackingToFields(state, { fbc: cookie(COOKIE.fbc), fbp: cookie(COOKIE.fbp), visitorId: cookie(COOKIE.visitor), sessionId: cookie(COOKIE.session) });
  const out = withMetaAdNames(fillFromBrowser(server, browser));
  // An fbclid without an fbc: make one (we're the first to see it).
  if (!out.fbc && out.fbclid && /^[A-Za-z0-9_-]{1,390}$/.test(out.fbclid)) out.fbc = buildFbc(out.fbclid, nowMs);
  const ip = requestIp(headers);
  if (ip) out.ip_address = ip;
  const ua = (headers.get("user-agent") ?? "").trim();
  if (ua) out.user_agent = ua.slice(0, trackingField("user_agent")!.max);
  if (!out.event_source_url) {
    const ref = cleanUrl(headers.get("referer"));
    if (ref) out.event_source_url = ref;
  }
  if (!out.event_id) out.event_id = newId();
  return out;
}

/**
 * A trigger-link click from a message: the link's destination counts as a touch (its UTMs and click
 * ids), plus whatever first-party cookies this browser already has and the request's IP and browser.
 * Unlike a page view it never makes new ids (no cookie is set here). Robots and link scanners: nothing.
 */
export function linkClickTracking(input: { headers: { get(name: string): string | null }; cookie: CookieReader; destination: string; nowMs: number }): TrackingValues {
  if (!shouldTrack(input.headers)) return {};
  const { cookie, destination, nowMs } = input;
  const touch = parseTouch(destination);
  const prev = decodeState(cookie(COOKIE.state));
  let host: string | undefined;
  try {
    host = new URL(destination).host;
  } catch {
    host = undefined;
  }
  const state = touch ? mergeTracking(prev, { touch, url: destination, host }) : prev;
  const fbc = nextFbc(cookie(COOKIE.fbc), touch?.fbclid, nowMs);
  const fields = trackingToFields(state, { fbc, fbp: cookie(COOKIE.fbp), visitorId: cookie(COOKIE.visitor), sessionId: cookie(COOKIE.session) });
  return captureRequestTracking({ headers: input.headers, cookie: () => undefined, body: { ...fields, event_source_url: destination }, nowMs });
}

// ── The proxy: one page view ────────────────────────────────────────────────────────────────

export type CookieSpec = { name: string; value: string; maxAge: number; httpOnly: boolean };

// Headless browsers are not on the list: a headless Chrome runs the page like a person's browser (pop-ups, forms), and
// automated launch tests use one; they get a visit like anyone else. Our own cache warming (`ASR-cache-warm`) doesn't.
const BOT = /bot|crawl|spider|slurp|facebookexternalhit|facebookcatalog|whatsapp|telegram|preview|lighthouse|pingdom|monitor|curl|wget|python-requests|httpclient|cache-warm/i;

/** Prefetches and robots don't count as visits: no cookies for them. */
export function shouldTrack(headers: { get(name: string): string | null }): boolean {
  const purpose = `${headers.get("sec-purpose") ?? ""} ${headers.get("purpose") ?? ""} ${headers.get("x-purpose") ?? ""}`.toLowerCase();
  if (purpose.includes("prefetch") || purpose.includes("prerender") || headers.get("next-router-prefetch")) return false;
  const ua = headers.get("user-agent") ?? "";
  return !!ua && !BOT.test(ua);
}

/**
 * A page view: merges the address's touch into the visitor's state and says which first-party
 * cookies to set (Set-Cookie headers, never JS). `_fbc` only when the fbclid is new or different,
 * `_fbp` only when missing (the Pixel's own is reused), the visitor id once, the session rolling
 * (30 minutes), the state when it changed. No database calls.
 */
export function visitTracking(input: { url: string; cookie: CookieReader; referrer?: string | null; host?: string; nowMs: number; rand?: () => string; id?: () => string }) {
  const rand = input.rand ?? (() => randomDigits(10));
  const id = input.id ?? newId;
  const set: CookieSpec[] = [];
  const touch = parseTouch(input.url);
  // Meta's ids carried from another domain after paying (next-step.ts): kept when this domain has none of its own.
  const carried = carriedMetaIds(input.url);

  const stateCookie = stateCookieFor(input.url);
  const prevState = decodeState(input.cookie(stateCookie));
  const state = mergeTracking(prevState, { touch, url: input.url, referrer: input.referrer, host: input.host });
  if (state !== prevState) {
    const value = encodeState(state);
    if (value) set.push({ name: stateCookie, value, maxAge: COOKIE_MAX_AGE.state, httpOnly: true });
  }

  const oldFbc = input.cookie(COOKIE.fbc);
  const fbc = nextFbc(isValidFbc(oldFbc) ? oldFbc : (carried.fbc ?? oldFbc), touch?.fbclid, input.nowMs);
  if (fbc && fbc !== oldFbc) set.push({ name: COOKIE.fbc, value: fbc, maxAge: COOKIE_MAX_AGE.fbc, httpOnly: false });

  let fbp = input.cookie(COOKIE.fbp);
  if (!isValidFbp(fbp)) {
    fbp = carried.fbp ?? buildFbp(input.nowMs, rand());
    set.push({ name: COOKIE.fbp, value: fbp, maxAge: COOKIE_MAX_AGE.fbp, httpOnly: false });
  }

  let visitorId = input.cookie(COOKIE.visitor);
  if (!isValidId(visitorId)) {
    visitorId = id();
    set.push({ name: COOKIE.visitor, value: visitorId, maxAge: COOKIE_MAX_AGE.visitor, httpOnly: true });
  }

  let sessionId = input.cookie(COOKIE.session);
  if (!isValidId(sessionId)) sessionId = id();
  set.push({ name: COOKIE.session, value: sessionId, maxAge: COOKIE_MAX_AGE.session, httpOnly: true });

  return { set, state, fields: trackingToFields(state, { fbc, fbp, visitorId, sessionId }) };
}

/** The page's tracking values for its HTML (website pages, hosted forms): passed proxy → page in a request header. */
export const TRACKING_HEADER = "x-asr-trk";
/**
 * This page view's tracking for pages served from the edge cache (the same HTML for every visitor): the proxy sets it
 * (readable by the page, two minutes) and the tracker reads it, since the cached HTML can't carry it.
 */
export const PAGE_VISIT_COOKIE = "_asr_pv";
export const PAGE_VISIT_MAX_AGE = 120;
export const encodeFields = (v: TrackingValues) => b64urlEncode(JSON.stringify(v));
export function decodeFields(raw: string | null | undefined): TrackingValues {
  if (!raw || raw.length > 12_000) return {};
  const json = b64urlDecode(raw);
  if (!json) return {};
  try {
    return sanitizeIncoming(JSON.parse(json));
  } catch {
    return {};
  }
}

/** The server's last check before storing: only tracking keys, text values within each field's length. */
export function cleanTracking(values: TrackingValues): TrackingValues {
  const out: TrackingValues = {};
  for (const f of TRACKING_FIELDS) {
    const v = values[f.key];
    if (typeof v !== "string") continue;
    const s = v.trim();
    if (s && s.length <= f.max) out[f.key] = s;
  }
  return out;
}

// ── Pages: window.asrTracking and website forms ─────────────────────────────────────────────

/** JSON that's safe inside a <script> element. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/** Keys the page fills in (the server adds the IP and browser itself). */
export const PAGE_KEYS = TRACKING_FIELDS.map((f) => f.key).filter((k) => k !== "ip_address" && k !== "user_agent");

/**
 * The page's tracker: `window.asrTracking.get()` returns this visit's tracking (computed on the
 * server, from the cookies) with the current page and a fresh event id. With `autofill`, every
 * form posting to a website-form address gets hidden inputs for the tracking keys (added once, the
 * event id renewed on each submit), so pages need no tracking markup. Never touches the address bar.
 */
export function trackerScript(fields: TrackingValues, options: TrackerOptions = {}): string {
  return `<script data-asr-tracker>${trackerCode(fields, options)}</script>`;
}

/**
 * - `autofill`: website pages (fills their forms' tracking inputs and fires the Pixel Lead with the submission's event id).
 * - `pageToken`: the signed page token (meta-browser.ts) that lets `asrTracking.event` relay custom events to the
 *   Conversions API; without one, custom events go to the Pixel only.
 * - `lead`: false when the funnel / site turned off "Send Lead on form submit" (no browser Lead either).
 * - `names`: automatic events renamed on the funnel / site (default name → name); `asrTracking.name('Schedule')` gives
 *   the name to fire so the browser copy matches the server's.
 */
export type TrackerOptions = { autofill?: boolean; pageToken?: string | null; lead?: boolean; names?: Record<string, string> };

/**
 * Where a browser keeps a known visitor's hashed details and signed visitor key after a form (localStorage, this site
 * only), and for how long: `asrTracking.identify`, read by the Pixel's init (tracking-code.ts) and by relayed events.
 */
export const KNOWN_VISITOR_KEY = "asr_am";
export const KNOWN_VISITOR_DAYS = 90;

/** Where `asrTracking.event` relays custom events (public, rate limited). */
export const TRACK_EVENT_PATH = "/api/track/event";

/** Where a published page counts its view for funnel stats (docs/FUNNELS.md "Stats"; public, rate limited). */
export const TRACK_VIEW_PATH = "/api/track/view";

/** Where a published page counts its pop-ups opening and converting (docs/FUNNELS.md "Pop-up numbers"; public, rate limited). */
export const TRACK_POPUP_PATH = "/api/track/popup";

/**
 * Where an edge-cached page (the same HTML for every visitor) gets this visit's tracking and the visitor's first-party
 * cookies right after it loads (same origin; docs/FUNNELS.md "Speed (edge cache)").
 */
export const TRACK_VISIT_PATH = "/api/track/visit";

/**
 * The tracker's JavaScript (without the <script> element), for React pages.
 *
 * `asrTracking.track(name, data, eventId)` fires the Pixel only (standard names with track, others with trackCustom) and
 * does nothing when the page has no Pixel. `asrTracking.event(name, data)` also sends it to the server, which relays it
 * to the dataset of the page (from the signed token, never from the browser) with the same event id. `asrTracking.lead`
 * is what forms call after a submission.
 */
export function trackerCode(fields: TrackingValues, options: TrackerOptions = {}): string {
  const data: TrackingValues = {};
  for (const k of PAGE_KEYS) if (fields[k]) data[k] = fields[k]!;
  const token = typeof options.pageToken === "string" && /^[A-Za-z0-9._-]{10,120}$/.test(options.pageToken) ? options.pageToken : "";
  const names: Record<string, string> = {};
  for (const [d, n] of Object.entries(options.names ?? {})) if (/^[A-Za-z]{1,40}$/.test(d) && typeof n === "string" && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(n)) names[d] = n;
  const cfg = { s: STANDARD_META_EVENTS, k: token, u: TRACK_EVENT_PATH, p: TRACK_VIEW_PATH, o: TRACK_POPUP_PATH, V: TRACK_VISIT_PATH, l: options.lead !== false, n: names, K: PAGE_KEYS, C: PAGE_VISIT_COOKIE, A: KNOWN_VISITOR_KEY, D: KNOWN_VISITOR_DAYS * 86_400_000 };
  const core =
    // A contact link (asr_c) carried to this page after a form or a payment: kept for this tab and site, so forms and
    // booking forms on the next pages fill the person in (known-contact.ts; docs/PAYMENTS.md "After paying: the next step").
    "try{var ac=new URLSearchParams(location.search).get('asr_c');if(ac&&/^[0-9A-Za-z._-]{40,200}$/.test(ac))sessionStorage.setItem('asr_c',ac)}catch(x){}" +
    // A page from the edge cache has no visit inside: it's in the proxy's short-lived cookie. A form in a pop-up or embed
    // (forms.js) takes the page around it's tracking from #asr_trk: that's the visit that counts.
    "function rd(s){try{var b=atob(s.replace(/-/g,'+').replace(/_/g,'/')),u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);var o=JSON.parse(new TextDecoder().decode(u));return o&&typeof o==='object'?o:null}catch(x){return null}}" +
    "function put(o){if(!o)return;for(var i=0;i<c.K.length;i++){var v=o[c.K[i]];if(typeof v==='string'&&v.length<=2000)data[c.K[i]]=v}}" +
    "if(!data.visitor_id){try{var m=new RegExp('(?:^|; *)'+c.C+'=([A-Za-z0-9_-]+)').exec(d.cookie||'');if(m)put(rd(m[1]))}catch(x){}}" +
    // In a pop-up or embed the page that counts is the one around the frame (its address came with #asr_trk); anywhere
    // else this page, without forms.js's internal parameters.
    "var P=null;try{var h=/[#&]asr_trk=([A-Za-z0-9_-]+)/.exec(location.hash||'');if(h){var po=rd(h[1]);put(po);if(po&&typeof po.event_source_url==='string'&&/^https?:/.test(po.event_source_url))P=po.event_source_url}}catch(x){}" +
    // A custom page in its frame on the isolated pages host (docs/FUNNELS.md "The pages host") knows its own address.
    "function here(){if(w.asrFrame&&w.asrFrame.url)return w.asrFrame.url;try{var u=new URL(location.href),q=u.searchParams;if(q.has('asr_parent'))q.delete('embed');['asr_trk','asr_style','asr_parent','asr_popup'].forEach(function(k){if(q.has(k))q.delete(k)});if(/(^#|&)asr_trk=/.test(u.hash))u.hash='';return u.href}catch(x){return String(location.href)}}" +
    "function id(){try{return crypto.randomUUID()}catch(e){return 'e'+Date.now().toString(36)+Math.random().toString(36).slice(2,12)}}" +
    "var N=/^[A-Za-z][A-Za-z0-9_]{0,39}$/;" +
    // A visitor who sent a form here in the last 90 days (identify below).
    "function known(){try{var o=JSON.parse(localStorage.getItem(c.A)||'null');return o&&typeof o==='object'&&o.am&&Date.now()-o.at<c.D?o:null}catch(x){return null}}" +
    "function send(u,b){try{if(!(navigator.sendBeacon&&navigator.sendBeacon(u,new Blob([b],{type:'text/plain'}))))fetch(u,{method:'POST',body:b,keepalive:true,credentials:'omit',headers:{'content-type':'text/plain'}}).catch(function(){})}catch(x){}}" +
    "var t=w.asrTracking={data:data,get:function(){var o={};for(var k in data)o[k]=data[k];o.event_source_url=String(P||here()).slice(0,1000);o.event_id=id();return o}," +
    "track:function(n,v,e){if(typeof n!=='string'||!N.test(n)||typeof w.fbq!=='function')return;try{w.fbq(c.s.indexOf(n)>=0?'track':'trackCustom',n,v&&typeof v==='object'?v:{},e?{eventID:String(e)}:{})}catch(x){}}," +
    "lead:function(n,e){if(c.l&&e)t.track(n||'Lead',{},e)}," +
    "name:function(x){var v=c.n&&c.n[x];return typeof v==='string'&&N.test(v)?v:x}," +
    "event:function(n,v){if(typeof n!=='string'||!N.test(n))return null;var e=id();v=v&&typeof v==='object'?v:{};t.track(n,v,e);if(!c.k)return e;" +
    "var M=known(),b=JSON.stringify({t:c.k,name:n,data:v,event_id:e,tracking:t.get(),ak:M&&M.ak||undefined,at:Date.now()});" +
    "send(c.u,b);return e}," +
    // After a form: the person's hashed details (advanced matching) and signed visitor key, kept in this browser for
    // later pages and events. Every Pixel on the page is initialised again with them, so its events carry the same
    // person (and external_id) as the server's.
    "identify:function(am,ak){var o={};if(!am||typeof am!=='object')return;for(var k in am)if(/^(em|ph|fn|ln|ct|st|zp|country|external_id)$/.test(k)&&typeof am[k]==='string'&&/^[0-9a-f]{64}$/.test(am[k]))o[k]=am[k];" +
    "if(!Object.keys(o).length)return;var r={am:o,ak:typeof ak==='string'&&/^[A-Za-z0-9._-]{20,160}$/.test(ak)?ak:'',at:Date.now()};try{localStorage.setItem(c.A,JSON.stringify(r))}catch(x){}" +
    "if(typeof w.fbq==='function'){var ids=w.asrPixels||[];for(var i=0;i<ids.length;i++)try{w.fbq('init',ids[i],o)}catch(x){}}}};" +
    // A published page's pop-ups: 'open' when one opens, 'convert' when its form is sent or a call booked in it.
    "t.popup=function(i,e){if(c.k&&c.o&&typeof i==='string'&&/^(main|pp-[a-z0-9]{4,20})$/.test(i)&&(e==='open'||e==='convert')&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.visitor_id||''))send(c.o,JSON.stringify({t:c.k,v:data.visitor_id,p:i,e:e}))};" +
    // In a pop-up or embed the page around the frame may get its visit later (an edge-cached page asks the server after
    // it loads, and forms.js can load the frame before that): the page sends its tracking again ('asr:trk') when it has
    // it, and `sync` asks for it right before a submission (waits at most `ms`, then goes on with what it has). It also
    // sends its referrer (`t.referrer`), which the submission keeps as the page's referrer.
    "if(P&&w.parent&&w.parent!==w){var Q=[];w.addEventListener('message',function(e){var m=e.data;if(e.source!==w.parent||!m||m.type!=='asr:trk'||!m.trk||typeof m.trk!=='object')return;" +
    "put(m.trk);if(typeof m.trk.event_source_url==='string'&&/^https?:/.test(m.trk.event_source_url))P=m.trk.event_source_url.slice(0,1000);" +
    // The page's own referrer (inside the frame, document.referrer is the page itself): an http(s) address or 'direct'.
    "if(typeof m.ref==='string'&&(m.ref==='direct'||/^https?:/.test(m.ref)))t.referrer=m.ref.slice(0,300);var f=Q;Q=[];for(var i=0;i<f.length;i++)f[i]()});" +
    "t.sync=function(ms){return new Promise(function(r){var done=0,fin=function(){if(!done){done=1;r(t.get())}};Q.push(fin);setTimeout(fin,ms>0?ms:3000);try{w.parent.postMessage({type:'asr:trk:get'},'*')}catch(x){fin()}})}}" +
    // A published page (it has a token) counts one view per load for funnel stats.
    // (Reading document.cookie throws in a sandboxed iframe, e.g. an HTML page's preview, so it's guarded.)
    // The page's PageView / ViewContent (tracking-code.ts pushes them to asrPixelEvents with the Pixel's event ids):
    // relayed to the Conversions API with the same ids once the Pixel has set _fbp and this visit is known (at most
    // 3 seconds), or when the visitor leaves first. Each once.
    "function pq(){var q=w.asrPixelEvents;if(!c.k||!q||typeof q.length!=='number')return;for(var i=0;i<q.length;i++){var e=q[i];if(!e||e.s||typeof e[0]!=='string'||!N.test(e[0])||typeof e[1]!=='string')continue;e.s=1;" +
    "var M=known();send(c.u,JSON.stringify({t:c.k,name:e[0],data:{},event_id:e[1],tracking:t.get(),ak:M&&M.ak||undefined,at:typeof e[2]==='number'?e[2]:Date.now()}))}}" +
    "if(c.k){var pn=0,pg=function(){pn++;var fb=false;try{fb=/(?:^|; *)_fbp=/.test(d.cookie||'')}catch(x){}if((!t.pending&&fb)||pn>=12){pq();return}setTimeout(pg,250)};setTimeout(pg,250);try{w.addEventListener('pagehide',pq)}catch(x){}}" +
    "function view(){if(c.k&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.visitor_id||''))send(c.p,JSON.stringify({t:c.k,v:data.visitor_id}))}" +
    // An edge-cached page carries no visit (no proxy ran): the server sets this visit's cookies and sends its tracking back.
    // Scripts that need it can wait for the 'asr:tracking' event; forms get their inputs filled again.
    "if(!data.visitor_id&&!P&&c.V){t.pending=true;try{fetch(c.V,{method:'POST',credentials:'same-origin',headers:{'content-type':'text/plain'},body:JSON.stringify({u:here(),r:d.referrer||''})})" +
    ".then(function(r){return r.ok?r.json():null}).then(function(o){t.pending=false;if(!o||!o.fields)return;put(o.fields);view();if(t.refill)t.refill();try{w.dispatchEvent(new Event('asr:tracking'))}catch(x){}}).catch(function(){t.pending=false})}catch(x){t.pending=false;view()}}else view();";
  const fill = options.autofill
    ? "var keys=" + scriptJson(PAGE_KEYS) + ";" +
      "function ours(f){return (f.getAttribute('action')||'').indexOf('/api/forms/site/')>=0}" +
      "function fill(f,v){if(!ours(f))return false;for(var i=0;i<keys.length;i++){var k=keys[i],el=f.querySelector('input[name=\"'+k+'\"]');" +
      "if(!el){el=d.createElement('input');el.type='hidden';el.name=k;el.setAttribute('data-asr','');f.appendChild(el)}" +
      "if(el.hasAttribute('data-asr')||!el.value)el.value=v[k]||''}return true}" +
      "function all(){for(var i=0;i<d.forms.length;i++)fill(d.forms[i],data)}" +
      "d.addEventListener('submit',function(e){var f=e.target;if(!f||f.tagName!=='FORM'||e.defaultPrevented)return;var v=t.get();if(!fill(f,v))return;" +
      "var el=f.querySelector('input[name=\"event_id\"]');t.lead('Lead',el&&el.value||v.event_id)},true);" +
      "t.refill=all;if(d.readyState==='loading')d.addEventListener('DOMContentLoaded',all);else all();"
    : "";
  return `(function(w,d,data,c){${core}${fill}})(window,document,${scriptJson(data)},${scriptJson(cfg)});`;
}

/** Puts the tracker first in a website page: right after <head>, else after <html>, else at the top. */
export function injectTrackerIntoHtml(html: string, script: string): string {
  for (const re of [/<head\b[^>]*>/i, /<html\b[^>]*>/i]) {
    const m = re.exec(html);
    if (m && m.index !== undefined) {
      const at = m.index + m[0].length;
      return html.slice(0, at) + "\n" + script + html.slice(at);
    }
  }
  return script + "\n" + html;
}
