/**
 * The tracking fields every client account has on its contacts (group "Tracking details"). They're
 * system fields: read-only, never deleted, filled by the native tracker (docs/FORMS.md "Tracking").
 * Single source of truth; migration 0165 seeds exactly this list (a test compares the two).
 * Safe to import in the browser.
 */

/** One ad click / campaign visit. Stored as a whole: a new touch replaces every key (empty ones too). */
export const TOUCH_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "utm_id",
  "utm_campaign_id",
  "utm_adset",
  "utm_adset_id",
  "utm_ad",
  "utm_ad_id",
  "placement",
  "site_source_name",
  "device",
  "fbclid",
  "gclid",
  "msclkid",
] as const;
export type TouchKey = (typeof TOUCH_KEYS)[number];

/**
 * How a new value is written to a contact that already has one:
 * - touch: the latest touch, replaced as a whole when a submission carries a touch;
 * - latest: overwritten when the new value isn't empty (identifiers, visitor, page, IP, browser);
 * - once: written only while the contact's value is empty (first touch, landing page, referrer, first visitor).
 */
export type TrackingRule = "touch" | "latest" | "once";

export type TrackingField = { key: string; label: string; type: "text" | "url"; rule: TrackingRule; max: number };

const TOUCH_LABELS: Record<TouchKey, string> = {
  utm_source: "UTM source",
  utm_medium: "UTM medium",
  utm_campaign: "UTM campaign",
  utm_content: "UTM content",
  utm_term: "UTM term",
  utm_id: "UTM id",
  utm_campaign_id: "Campaign id",
  utm_adset: "Ad set",
  utm_adset_id: "Ad set id",
  utm_ad: "Ad",
  utm_ad_id: "Ad id",
  placement: "Placement",
  site_source_name: "Site source",
  device: "Device",
  fbclid: "Facebook click id (fbclid)",
  gclid: "Google click id (gclid)",
  msclkid: "Microsoft click id (msclkid)",
};

/**
 * Other names ad platforms use for the same touch keys (Meta's own URL parameter names). Read only when the touch key
 * itself isn't in the address: `utm_campaign` beats `campaign_name`. Parameter names are matched ignoring case.
 */
export const TOUCH_ALIASES: Readonly<Record<string, TouchKey>> = {
  campaign_id: "utm_campaign_id",
  adset_id: "utm_adset_id",
  ad_id: "utm_ad_id",
  campaign_name: "utm_campaign",
  adset_name: "utm_adset",
  ad_name: "utm_ad",
};

/**
 * Meta's standard UTMs carry the ad set's name in `utm_term` and the ad's in `utm_content` (the ad builder's default too).
 * For a touch from Facebook or Instagram (its `utm_source`, or Meta's `site_source_name`) without `utm_adset` / `utm_ad`,
 * those are filled from them, so the contact shows the ad set and ad either way. Returns a new touch.
 */
export const META_SOURCE = /^(facebook|instagram|fb|ig|meta|messenger|audience_network)(?:$|[^a-z])/i;
export function fillMetaAdNames<T extends Partial<Record<TouchKey, string>>>(touch: T): T {
  const meta = META_SOURCE.test(touch.utm_source ?? "") || /^(fb|ig|msg|an)$/i.test(touch.site_source_name ?? "");
  if (!meta) return touch;
  const out = { ...touch };
  if (!out.utm_adset && out.utm_term) out.utm_adset = out.utm_term;
  if (!out.utm_ad && out.utm_content) out.utm_ad = out.utm_content;
  return out;
}

/** Longest value kept for a touch key (longer values are dropped as junk, never cut: ids must stay whole). */
export const TOUCH_MAX = 300;

export const TRACKING_FIELDS: readonly TrackingField[] = [
  ...TOUCH_KEYS.map((k) => ({ key: k, label: TOUCH_LABELS[k], type: "text" as const, rule: "touch" as const, max: TOUCH_MAX })),
  { key: "fbc", label: "Meta click cookie (fbc)", type: "text", rule: "latest", max: 400 },
  { key: "fbp", label: "Meta browser cookie (fbp)", type: "text", rule: "latest", max: 100 },
  { key: "landing_page_url", label: "Landing page", type: "url", rule: "once", max: 1000 },
  { key: "event_source_url", label: "Last page", type: "url", rule: "latest", max: 1000 },
  { key: "initial_referrer", label: "First referrer", type: "url", rule: "once", max: 1000 },
  { key: "visitor_id", label: "Visitor id", type: "text", rule: "latest", max: 64 },
  { key: "session_id", label: "Session id", type: "text", rule: "latest", max: 64 },
  { key: "user_agent", label: "Browser (user agent)", type: "text", rule: "latest", max: 500 },
  { key: "ip_address", label: "IP address", type: "text", rule: "latest", max: 45 },
  { key: "event_id", label: "Last event id", type: "text", rule: "latest", max: 100 },
  ...TOUCH_KEYS.map((k) => ({ key: `first_${k}`, label: `First ${TOUCH_LABELS[k].replace(/^(Campaign|Ad|Placement|Site|Device)\b/, (w) => w.toLowerCase())}`, type: "text" as const, rule: "once" as const, max: TOUCH_MAX })),
  // Set by the database from the first visitor_id it gets (0848).
  { key: "first_visitor_id", label: "First visitor id", type: "text", rule: "once", max: 64 },
];

export const TRACKING_KEYS: readonly string[] = TRACKING_FIELDS.map((f) => f.key);
const BY_KEY = new Map(TRACKING_FIELDS.map((f) => [f.key, f]));
export const trackingField = (key: string) => BY_KEY.get(key);
export const isTrackingKey = (key: string) => BY_KEY.has(key);

/** The key of a contact's first-touch field for a touch key (utm_source → first_utm_source). */
export const firstKey = (k: TouchKey) => `first_${k}` as const;

/**
 * A touch in plain words, for people (the contact page's Tracking details, Lead & source, MCP get_contact): where they
 * came from (UTM source / medium, else the ad network of a click id, else the referrer's site, else Direct), the
 * campaign and ad, and the page they arrived on. The raw values stay in the custom fields.
 */
export type TouchSummary = {
  /** "fb / cpc", "Google ad", "instagram.com", "Direct". */
  channel: string;
  source: string | null;
  medium: string | null;
  campaign: string | null;
  /** The ad's name (else the ad set's). */
  ad: string | null;
  /** Meta's ad set and ad names, the three ids and the placement, each on its own (the contact page always lists them). */
  adset: string | null;
  adName: string | null;
  campaignId: string | null;
  adsetId: string | null;
  adId: string | null;
  placement: string | null;
  /** First touch: the landing page; latest: the last page they were on. */
  page: string | null;
  /** First touch only: the site that sent them. */
  referrer: string | null;
};

const CLICK_NETWORKS: [TouchKey, string][] = [
  ["fbclid", "Facebook / Instagram ad"],
  ["gclid", "Google ad"],
  ["msclkid", "Microsoft ad"],
];

/** The first or the latest touch of a contact's custom fields, or null when there's nothing tracked for it. */
export function touchSummary(values: Record<string, unknown>, which: "first" | "latest"): TouchSummary | null {
  const get = (k: string) => {
    const v = values[k];
    return typeof v === "string" && v.trim() ? v.trim() : null;
  };
  const key = (k: TouchKey) => (which === "first" ? firstKey(k) : k);
  const source = get(key("utm_source"));
  const medium = get(key("utm_medium"));
  const campaign = get(key("utm_campaign"));
  const adset = get(key("utm_adset"));
  const adName = get(key("utm_ad"));
  const ad = adName ?? adset;
  const campaignId = get(key("utm_campaign_id")) ?? get(key("utm_id"));
  const adsetId = get(key("utm_adset_id"));
  const adId = get(key("utm_ad_id"));
  const placement = get(key("placement"));
  const page = get(which === "first" ? "landing_page_url" : "event_source_url");
  const referrer = which === "first" ? get("initial_referrer") : null;
  const network = CLICK_NETWORKS.find(([k]) => get(key(k)))?.[1] ?? null;
  if (!source && !medium && !campaign && !ad && !campaignId && !adsetId && !adId && !placement && !network && !page && !referrer) return null;
  const channel = source || medium ? [source, medium].filter(Boolean).join(" / ") : (network ?? (referrer ? siteOf(referrer) : "Direct"));
  return { channel, source, medium, campaign, ad, adset, adName, campaignId, adsetId, adId, placement, page, referrer };
}

/** A touch on one line, as in Lead & source: "fb / cpc / cam-webinar-oct". */
export const touchLine = (t: TouchSummary) => [t.channel, t.campaign].filter(Boolean).join(" / ");

/** "https://www.instagram.com/x" → "instagram.com" (the text itself when it isn't a link). */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** A page address without the scheme and with a short tail: "crm.asrmediapro.com/p/bpa-ads". */
export function shortPage(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "");
    return `${u.hostname.replace(/^www\./, "")}${path}`;
  } catch {
    return url;
  }
}
