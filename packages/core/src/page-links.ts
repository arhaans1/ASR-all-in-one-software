// Page helpers the visitor's browser needs (links, button events, the popup link, countdowns). No zod here, so
// published pages don't download the schema library; page-schema.ts re-exports all of it.

/**
 * "Track click as Meta event" on a section's buttons: button key ("ctaLabel", "secondaryCtaLabel",
 * "plans.0.ctaLabel") → event name. A click fires window.asrTracking.event(name), which goes to the
 * Pixel and, through the page's signed token, to the Conversions API with the same event id.
 */
/** A button's click event: the event name, or the name with a value and currency (e.g. AddToCart worth 1999 INR). */
export type ButtonEvent = string | { name: string; value?: number; currency?: string };
export type ButtonEvents = Record<string, ButtonEvent>;
const EVENT_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
/** The name, value and currency of a stored button event (either form), or null when it isn't valid. */
export function buttonEventOf(v: unknown): { name: string; value?: number; currency?: string } | null {
  if (typeof v === "string") return EVENT_NAME_RE.test(v.trim()) ? { name: v.trim() } : null;
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (!EVENT_NAME_RE.test(name)) return null;
  const out: { name: string; value?: number; currency?: string } = { name };
  const value = typeof o.value === "number" ? o.value : typeof o.value === "string" && o.value.trim() ? Number(o.value.replace(/[,₹\s]/g, "")) : NaN;
  if (Number.isFinite(value) && value >= 0 && value < 1e9) {
    out.value = Math.round(value * 100) / 100;
    const currency = typeof o.currency === "string" ? o.currency.trim().toUpperCase() : "";
    out.currency = /^[A-Z]{3}$/.test(currency) ? currency : "INR";
  }
  return out;
}
/** Invalid keys or names are dropped (never fail a save); at most 20 per section. A name alone is stored as a plain string. */
export function cleanButtonEvents(raw: unknown): ButtonEvents | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: ButtonEvents = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= 20) break;
    if (!/^[A-Za-z0-9_.]{1,40}$/.test(k)) continue;
    const e = buttonEventOf(v);
    if (e) out[k] = e.value === undefined ? e.name : e;
  }
  return Object.keys(out).length ? out : undefined;
}

/** The link that opens a page's popup form from any button. */
export const POPUP_HREF = "#popup";

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Only links that can't run script: http(s), mailto, tel, in-page anchors and relative paths. */
export function safeHref(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  if (v.startsWith("#") || (v.startsWith("/") && !v.startsWith("//"))) return v;
  if (/^(mailto:|tel:)/i.test(v)) return v;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Where a countdown's "Go to another page" sends the visitor: a path on this site or an http(s) link (not #anchors, the pop-up, mail or phone). */
export function countdownRedirect(href: string | null | undefined): string | null {
  const safe = safeHref(href);
  return safe && !safe.startsWith("#") && !/^(mailto:|tel:)/i.test(safe) ? safe : null;
}

export function safeImageUrl(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Longest evergreen timer: 30 days. */
export const EVERGREEN_MAX_MINUTES = 43_200;

/**
 * An evergreen countdown's length in minutes: a countdown's `endsAt` of "evergreen:90" runs for 90 minutes from each
 * visitor's first visit (kept in their browser). Null for a date-time (or anything else).
 */
export function evergreenMinutes(endsAt: string): number | null {
  const m = /^evergreen:(\d{1,5})$/.exec(endsAt.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= EVERGREEN_MAX_MINUTES ? n : null;
}

/** Days, hours, minutes and seconds left until a date-time (all 0 once passed; null if unreadable). */
export function timeLeft(endsAt: string, now = Date.now()): { days: number; hours: number; minutes: number; seconds: number; done: boolean } | null {
  // Evergreen timers aren't dates (the browser's lenient date parser would read "evergreen:90" as one).
  const t = /^evergreen:/i.test(endsAt.trim()) ? NaN : Date.parse(endsAt.trim());
  if (!endsAt.trim() || Number.isNaN(t)) return null;
  const left = Math.max(0, Math.floor((t - now) / 1000));
  return { days: Math.floor(left / 86_400), hours: Math.floor((left % 86_400) / 3600), minutes: Math.floor((left % 3600) / 60), seconds: left % 60, done: left === 0 };
}

/** Google's public map embed and a directions link for an address (no key needed). Null without an address. */
export function mapLinks(address: string, zoom: number): { embed: string; directions: string } | null {
  const q = address.trim();
  if (!q) return null;
  const z = Math.min(20, Math.max(3, Math.round(zoom) || 15));
  return {
    embed: `https://www.google.com/maps?q=${encodeURIComponent(q)}&z=${z}&output=embed`,
    directions: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(q)}`,
  };
}
