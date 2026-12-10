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
  device: "Device",
  fbclid: "Facebook click id (fbclid)",
  gclid: "Google click id (gclid)",
  msclkid: "Microsoft click id (msclkid)",
};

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
  ...TOUCH_KEYS.map((k) => ({ key: `first_${k}`, label: `First ${TOUCH_LABELS[k].replace(/^(Campaign|Ad|Placement|Device)\b/, (w) => w.toLowerCase())}`, type: "text" as const, rule: "once" as const, max: TOUCH_MAX })),
  // Set by the database from the first visitor_id it gets (0848).
  { key: "first_visitor_id", label: "First visitor id", type: "text", rule: "once", max: 64 },
];

export const TRACKING_KEYS: readonly string[] = TRACKING_FIELDS.map((f) => f.key);
const BY_KEY = new Map(TRACKING_FIELDS.map((f) => [f.key, f]));
export const trackingField = (key: string) => BY_KEY.get(key);
export const isTrackingKey = (key: string) => BY_KEY.has(key);

/** The key of a contact's first-touch field for a touch key (utm_source → first_utm_source). */
export const firstKey = (k: TouchKey) => `first_${k}` as const;
