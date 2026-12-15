import { createHash } from "node:crypto";
import { coerceMetaParam, isValidMetaEventName, type MetaActionSource } from "./meta-event-schema";
import { buildFbc, isValidFbc, isValidFbp, isValidIp } from "./tracking";

/**
 * Meta Conversions API: sending server events to a dataset (pixel). One event per call, as Meta
 * recommends for clean error reporting. The access token travels in the JSON body (never in the
 * URL, so it can't end up in access logs) and is never logged or returned: errors are reduced to
 * Meta's message and code, with anything token-shaped masked.
 */

export const META_PARTNER_AGENT = "asr-all-in-one";
const GRAPH_HOST = "graph.facebook.com";

export function graphVersion(env: Record<string, string | undefined> = process.env) {
  const v = env.META_GRAPH_VERSION ?? "";
  return /^v\d{2}\.\d$/.test(v) ? v : "v27.0";
}

/** The events endpoint for a pixel. The host is fixed; only digits are accepted as the pixel id. */
export function capiEndpoint(pixelId: string, env: Record<string, string | undefined> = process.env) {
  if (!/^[0-9]{5,20}$/.test(pixelId)) throw new Error("invalid pixel id");
  return `https://${GRAPH_HOST}/${graphVersion(env)}/${pixelId}/events`;
}

export type CapiServerEvent = {
  event_name: string;
  event_time: number;
  action_source: "website" | "email" | "app" | "phone_call" | "chat" | "physical_store" | "system_generated" | "business_messaging" | "other";
  event_id?: string;
  event_source_url?: string;
  user_data: Record<string, unknown>;
  custom_data?: Record<string, unknown>;
};

export type CapiResult =
  | { ok: true; status: number; eventsReceived: number; fbtraceId: string | null; messages: string[] }
  | { ok: false; status: number; error: string; code: number | null; subcode: number | null; fbtraceId: string | null; retryable: boolean; messages?: string[] };

/** Meta's code when the token is invalid, expired or revoked (OAuthException); also any 401 / 403. */
export const META_TOKEN_ERROR_CODES = [190, 102, 463, 467] as const;
export function isTokenRejected(r: { status?: number | null; code?: number | null }): boolean {
  return r.status === 401 || r.status === 403 || (r.code !== null && r.code !== undefined && (META_TOKEN_ERROR_CODES as readonly number[]).includes(r.code));
}

export type CapiDeps = { fetch?: typeof fetch; timeoutMs?: number; env?: Record<string, string | undefined> };

/** Removes anything that looks like a token from text we keep or show. */
export function maskSecrets(text: string, token?: string) {
  let out = text;
  if (token && token.length >= 8) out = out.split(token).join("[token]");
  return out.replace(/\bEA[A-Za-z0-9]{20,}\b/g, "[token]").replace(/access_token=[^&\s"]+/g, "access_token=[token]").slice(0, 500);
}

/**
 * Sends one event. `testEventCode` routes it to Events Manager → Test events (it still counts in
 * production, as Meta notes).
 */
export async function sendCapiEvent(
  input: { pixelId: string; token: string; event: CapiServerEvent; testEventCode?: string | null },
  deps: CapiDeps = {},
): Promise<CapiResult> {
  const doFetch = deps.fetch ?? fetch;
  const url = capiEndpoint(input.pixelId, deps.env);
  const body: Record<string, unknown> = { data: [input.event], partner_agent: META_PARTNER_AGENT, access_token: input.token };
  if (input.testEventCode) body.test_event_code = input.testEventCode;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 10_000);
  try {
    const res = await doFetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: controller.signal, redirect: "error" });
    const text = await res.text().catch(() => "");
    let json: { events_received?: unknown; messages?: unknown[]; fbtrace_id?: string; error?: { message?: string; code?: number; error_subcode?: number; fbtrace_id?: string; error_user_msg?: string } } = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    const messages = (Array.isArray(json.messages) ? json.messages : []).slice(0, 10).map((m) => maskSecrets(typeof m === "string" ? m : JSON.stringify(m), input.token));
    if (res.ok && !json.error) {
      const received = typeof json.events_received === "number" ? json.events_received : null;
      // Meta answered 200 but took nothing (or didn't say): not sent. Its messages say why.
      if (!received) {
        return { ok: false, status: res.status, error: received === 0 ? "Meta received 0 events" + (messages[0] ? `: ${messages[0]}` : ".") : "Meta's reply didn't confirm the event (no events_received).", code: null, subcode: null, fbtraceId: json.fbtrace_id ?? null, retryable: false, messages };
      }
      return { ok: true, status: res.status, eventsReceived: received, fbtraceId: json.fbtrace_id ?? null, messages };
    }
    const e = json.error ?? {};
    const message = maskSecrets(e.error_user_msg || e.message || `Meta answered ${res.status}`, input.token);
    return { ok: false, status: res.status, error: message, code: e.code ?? null, subcode: e.error_subcode ?? null, fbtraceId: e.fbtrace_id ?? json.fbtrace_id ?? null, retryable: res.status >= 500 || res.status === 429 || e.code === 1 || e.code === 2 || e.code === 4 || e.code === 17 || e.code === 613, messages };
  } catch (error) {
    const aborted = (error as { name?: string }).name === "AbortError";
    return { ok: false, status: 0, error: aborted ? "Meta didn't answer within 10 seconds." : "Couldn't reach Meta.", code: null, subcode: null, fbtraceId: null, retryable: true };
  } finally {
    clearTimeout(timer);
  }
}

/** A harmless event for "Send test event": a PageView from the app, sent with the dataset's test event code. */
export function testCapiEvent(now = new Date(), url = "https://example.com/asr-test"): CapiServerEvent {
  return {
    event_name: "PageView",
    event_time: Math.floor(now.getTime() / 1000),
    action_source: "website",
    event_id: `asr-test-${now.getTime()}`,
    event_source_url: url,
    // A fixed, anonymous visitor: Meta needs some customer information, and this matches nobody.
    user_data: { client_user_agent: "ASR All-in-One test event", client_ip_address: "203.0.113.10", external_id: [createHash("sha256").update("asr-test-visitor").digest("hex")] },
  };
}

// ── Building an event (pure) ────────────────────────────────────────────────────────────────

const sha256 = (v: string) => createHash("sha256").update(v, "utf8").digest("hex");
const HASHED = /^[0-9a-f]{64}$/;
/** Hashes a normalised value; a value that's already a SHA-256 hash is kept as it is. */
const hashOnce = (v: string) => (HASHED.test(v) ? v : sha256(v));

/** Emails: trimmed and lowercase. */
export function normalizeCapiEmail(v: string): string | null {
  const e = v.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

/**
 * Phones: digits only, with the country code. A number written with + or 00 keeps its own code; a
 * national number (10 digits or fewer, a leading 0 dropped) gets `defaultCountry` (e.g. "91", "1").
 */
export function normalizeCapiPhone(v: string, defaultCountry = "91"): string | null {
  const raw = v.trim();
  let d = raw.replace(/\D/g, "");
  if (!d) return null;
  if (raw.startsWith("+")) return d.length >= 8 && d.length <= 15 ? d : null;
  if (d.startsWith("00")) d = d.slice(2);
  else {
    d = d.replace(/^0+/, "");
    const cc = defaultCountry.replace(/\D/g, "");
    if (d.length <= 10 && cc) d = cc + d;
  }
  return d.length >= 8 && d.length <= 15 ? d : null;
}

/** Names, city, state: lowercase, no spaces, punctuation or symbols (letters in any language stay). */
export function normalizeText(v: string): string | null {
  const t = v.normalize("NFC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
  return t || null;
}

/** PIN / ZIP codes: lowercase, no spaces or dashes. */
export function normalizeZip(v: string): string | null {
  const z = v.toLowerCase().replace(/[\s-]/g, "");
  return /^[a-z0-9]{2,10}$/.test(z) ? z : null;
}

const COUNTRY_NAMES: Record<string, string> = { india: "in", bharat: "in", unitedstates: "us", usa: "us", unitedstatesofamerica: "us", unitedkingdom: "gb", uk: "gb", england: "gb", uae: "ae", unitedarabemirates: "ae", canada: "ca", australia: "au", singapore: "sg", nepal: "np", srilanka: "lk", bangladesh: "bd" };
/** Countries: the two-letter ISO code, lowercase ("India" becomes "in"). */
export function normalizeCountry(v: string): string | null {
  const t = v.toLowerCase().replace(/[^a-z]/g, "");
  if (/^[a-z]{2}$/.test(t)) return t;
  return COUNTRY_NAMES[t] ?? null;
}

/**
 * Calling codes that name one country, longest first ("1" is shared by the US and Canada and "7" by Russia and
 * Kazakhstan, so they name none).
 */
const CALLING_CODES: [string, string][] = (
  [
    ["971", "ae"], ["966", "sa"], ["974", "qa"], ["968", "om"], ["965", "kw"], ["973", "bh"], ["977", "np"], ["880", "bd"],
    ["960", "mv"], ["975", "bt"], ["234", "ng"], ["254", "ke"], ["27", "za"], ["44", "gb"], ["61", "au"], ["64", "nz"],
    ["65", "sg"], ["60", "my"], ["62", "id"], ["63", "ph"], ["66", "th"], ["94", "lk"], ["92", "pk"], ["49", "de"],
    ["33", "fr"], ["31", "nl"], ["39", "it"], ["34", "es"], ["81", "jp"], ["82", "kr"], ["86", "cn"], ["91", "in"],
  ] as [string, string][]
).sort((a, b) => b[0].length - a[0].length);

/** The country of a phone number in Meta's form (digits with the calling code, from normalizeCapiPhone): +91… is "in". */
export function countryFromPhone(normalized: string | null | undefined): string | null {
  if (!normalized || !/^\d{8,15}$/.test(normalized)) return null;
  return CALLING_CODES.find(([code]) => normalized.startsWith(code))?.[1] ?? null;
}

type Many = string | string[] | null | undefined;
const list = (v: Many) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => String(x)).filter((x) => x.trim());

/** Who the event is about. Hashed fields are normalised and hashed here; IP, browser, fbc and fbp never are. */
export type CapiIdentity = {
  email?: Many;
  phone?: Many;
  firstName?: string | null;
  lastName?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  country?: string | null;
  externalId?: Many;
  fbc?: string | null;
  fbp?: string | null;
  /** Used only when there's no fbc: fbc is rebuilt from the click id and when it was first seen (never "now"). */
  fbclid?: string | null;
  fbclidSeenMs?: number | null;
  ip?: string | null;
  userAgent?: string | null;
};

/** user_data for the Conversions API, and the names of the keys it carries (for the delivery log). */
export function buildUserData(id: CapiIdentity, defaultCountry = "91"): { userData: Record<string, unknown>; matchKeys: string[] } {
  const u: Record<string, unknown> = {};
  const many = (key: string, values: (string | null)[]) => {
    const hashed = [...new Set(values.filter((x): x is string => !!x).map(hashOnce))];
    if (hashed.length) u[key] = hashed;
  };
  const one = (key: string, value: string | null) => {
    if (value) u[key] = hashOnce(value);
  };
  many("em", list(id.email).map((e) => (HASHED.test(e.trim()) ? e.trim() : normalizeCapiEmail(e))));
  const phones = list(id.phone).map((p) => (HASHED.test(p.trim()) ? p.trim() : normalizeCapiPhone(p, defaultCountry)));
  many("ph", phones);
  one("fn", id.firstName ? normalizeText(id.firstName) : null);
  one("ln", id.lastName ? normalizeText(id.lastName) : null);
  one("ct", id.city ? normalizeText(id.city) : null);
  one("st", id.state ? normalizeText(id.state) : null);
  one("zp", id.zip ? normalizeZip(id.zip) : null);
  // No country given: the first phone's calling code names it (+91 is India), so Meta still gets one.
  one("country", (id.country ? normalizeCountry(id.country) : null) ?? phones.map((p) => (p && !HASHED.test(p) ? countryFromPhone(p) : null)).find(Boolean) ?? null);
  many("external_id", list(id.externalId).map((x) => x.trim().toLowerCase().slice(0, 200)));
  // Sent as they are (Meta's rule): IP, browser, fbc, fbp.
  if (id.ip && isValidIp(id.ip.trim())) u.client_ip_address = id.ip.trim();
  if (id.userAgent && id.userAgent.trim()) u.client_user_agent = id.userAgent.trim().slice(0, 500);
  const fbc = id.fbc?.trim();
  if (fbc && isValidFbc(fbc)) u.fbc = fbc;
  else if (id.fbclid && /^[A-Za-z0-9_-]{1,390}$/.test(id.fbclid) && id.fbclidSeenMs && id.fbclidSeenMs > 1e12) u.fbc = buildFbc(id.fbclid, id.fbclidSeenMs);
  const fbp = id.fbp?.trim();
  if (fbp && isValidFbp(fbp)) u.fbp = fbp;
  return { userData: u, matchKeys: Object.keys(u).sort() };
}

export type CapiEventInput = {
  eventName: string;
  /** When it happened (the trigger's time). */
  eventTime: Date;
  now: Date;
  actionSource: MetaActionSource;
  eventId: string;
  eventSourceUrl?: string | null;
  identity: CapiIdentity;
  /** Calling code for phone numbers written without one. */
  defaultCountry?: string;
  value?: number | null;
  currency?: string | null;
  orderId?: string | null;
  customData?: Record<string, string>;
};

export type BuiltCapiEvent = { ok: true; event: CapiServerEvent; matchKeys: string[] } | { ok: false; status: "skipped" | "failed"; reason: string };

export const MAX_EVENT_AGE_MS = 7 * 86_400_000;
const CUSTOM_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const RESERVED = new Set(["value", "currency", "order_id"]);

/** The deterministic event id when nothing upstream gave one: the same run of the same step always sends the same id. */
export const workflowEventId = (p: { workflowId: string; stepId: string; contactId: string; enrollmentId: string }) => `wf:${p.workflowId}:${p.stepId}:${p.contactId}:${p.enrollmentId}`;

/**
 * One Conversions API event, or why it isn't sent: older than 7 days or without enough customer
 * information (an email, a phone, or IP + browser) is skipped; a bad name or a Purchase without a
 * value and currency fails.
 */
export function buildCapiEvent(input: CapiEventInput): BuiltCapiEvent {
  if (!isValidMetaEventName(input.eventName)) return { ok: false, status: "failed", reason: `“${input.eventName.slice(0, 50)}” isn't a valid event name` };
  const nowMs = input.now.getTime();
  const at = Math.min(input.eventTime.getTime(), nowMs);
  if (!Number.isFinite(at)) return { ok: false, status: "failed", reason: "No event time" };
  if (nowMs - at > MAX_EVENT_AGE_MS) return { ok: false, status: "skipped", reason: "older than 7 days (Meta doesn't accept it)" };
  const currency = (input.currency ?? "").trim().toUpperCase();
  const value = typeof input.value === "number" && Number.isFinite(input.value) && input.value >= 0 ? Math.round(input.value * 100) / 100 : null;
  if (input.eventName === "Purchase" && (value === null || !/^[A-Z]{3}$/.test(currency))) return { ok: false, status: "failed", reason: "Purchase needs a value and a currency" };
  const { userData, matchKeys } = buildUserData(input.identity, input.defaultCountry);
  const enough = userData.em || userData.ph || (userData.client_ip_address && userData.client_user_agent);
  if (!enough) return { ok: false, status: "skipped", reason: "not enough customer information (needs an email, a phone, or IP and browser)" };

  const custom: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input.customData ?? {})) {
    if (!CUSTOM_KEY.test(k) || RESERVED.has(k)) continue;
    // Standard parameters in Meta's types (content_ids a list, num_items a number); others as text.
    const c = coerceMetaParam(k, String(v ?? ""));
    if (c !== null) custom[k] = c;
  }
  if (value !== null && /^[A-Z]{3}$/.test(currency)) {
    custom.value = value;
    custom.currency = currency;
  }
  if (input.orderId) custom.order_id = String(input.orderId).slice(0, 100);

  const event: CapiServerEvent = {
    event_name: input.eventName,
    event_time: Math.floor(at / 1000),
    action_source: input.actionSource,
    event_id: input.eventId.slice(0, 200),
    user_data: userData,
  };
  const url = input.eventSourceUrl?.trim();
  if (url && /^https?:\/\/[^\s]+$/i.test(url) && url.length <= 1000) event.event_source_url = url;
  if (Object.keys(custom).length) event.custom_data = custom;
  return { ok: true, event, matchKeys };
}
