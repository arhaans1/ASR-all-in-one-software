import { z } from "zod";

/**
 * Meta event names and sources, safe to import in the browser (the workflow builder uses them).
 * Sending lives in meta-capi.ts (server only).
 */

/** Meta's standard events, in the order the builder lists them. */
export const STANDARD_META_EVENTS = [
  "Lead",
  "Purchase",
  "CompleteRegistration",
  "Schedule",
  "SubmitApplication",
  "Contact",
  "InitiateCheckout",
  "AddToCart",
  "AddPaymentInfo",
  "ViewContent",
  "Subscribe",
  "StartTrial",
  "Search",
  "AddToWishlist",
  "CustomizeProduct",
  "Donate",
  "FindLocation",
] as const;
export type StandardMetaEvent = (typeof STANDARD_META_EVENTS)[number];
export const isStandardMetaEvent = (v: string): v is StandardMetaEvent => (STANDARD_META_EVENTS as readonly string[]).includes(v);

/** A custom event name: a letter, then letters, digits or underscores, at most 40 characters. */
export const CUSTOM_EVENT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

/** A valid event name for the Conversions API: a standard event or a custom name. */
export const isValidMetaEventName = (v: string) => isStandardMetaEvent(v) || CUSTOM_EVENT_NAME.test(v);

/**
 * The standard event a custom name looks like ("lead", "complete_registration", "Add To Cart"), so
 * the builder can say "Use the standard event Lead instead": Meta treats them as different events.
 */
export function standardLookalike(name: string): StandardMetaEvent | null {
  const key = name.toLowerCase().replace(/[^a-z]/g, "");
  if (!key) return null;
  const hit = STANDARD_META_EVENTS.find((e) => e.toLowerCase() === key);
  return hit && hit !== name ? hit : null;
}

export const META_ACTION_SOURCES = {
  website: "Website",
  system_generated: "System generated",
  email: "Email",
  app: "App",
  phone_call: "Phone call",
  chat: "Chat",
  physical_store: "Physical store",
  business_messaging: "Business messaging",
  other: "Other",
} as const;
export type MetaActionSource = keyof typeof META_ACTION_SOURCES;

/** Triggers where the person acted on a page (form, booking, checkout, webinar sign-up): "website". Others are "system_generated". */
const WEBSITE_TRIGGERS = new Set([
  "form_submitted",
  "form_started",
  "website_form_submitted",
  "appointment_booked",
  "order_paid",
  "subscription_trial_started",
  "webinar_registered",
  "webinar_offer_clicked",
  "trigger_link_clicked",
]);
export function defaultActionSource(triggerType: string): MetaActionSource {
  return WEBSITE_TRIGGERS.has(triggerType) ? "website" : "system_generated";
}

/** Customer information a step can map by hand (the automatic mapping fills all of these). */
export const META_IDENTITY_KEYS = {
  em: "Email",
  ph: "Phone",
  fn: "First name",
  ln: "Last name",
  ct: "City",
  st: "State",
  zp: "PIN / ZIP code",
  country: "Country",
  external_id: "External id",
  fbc: "Meta click cookie (fbc)",
  fbp: "Meta browser cookie (fbp)",
  fbclid: "Facebook click id (fbclid)",
} as const;
export type MetaIdentityKey = keyof typeof META_IDENTITY_KEYS;

// ── Automatic events (T7) ───────────────────────────────────────────────────────────────────

/**
 * Events the app sends by itself (Conversions API, no workflow needed) when a funnel or the site
 * has a Meta dataset. Each has a switch on the funnel's Tracking tab and on Pages → Tracking (for
 * things outside funnels); a switch nobody has touched is on when there's a dataset.
 */
export const AUTO_META_EVENTS = {
  lead: { label: "Lead on form submit", events: "Lead (or the form's own event name)", triggers: ["form_submitted", "website_form_submitted"] },
  schedule: { label: "Schedule on booking", events: "Schedule", triggers: ["appointment_booked"] },
  purchase: { label: "Purchase on paid order", events: "Purchase (event id = the order id)", triggers: ["order_paid"] },
  subscription: { label: "Subscribe / StartTrial for subscriptions", events: "Subscribe on the first payment, StartTrial when a free trial starts", triggers: ["subscription_trial_started"] },
  registration: {
    label: "CompleteRegistration on webinar registration",
    events: "CompleteRegistration (registration page and the tracked join link /w/join)",
    triggers: ["webinar_registered"],
  },
} as const;
export type AutoMetaEvent = keyof typeof AUTO_META_EVENTS;
export const AUTO_META_EVENT_KEYS = Object.keys(AUTO_META_EVENTS) as AutoMetaEvent[];

/** The switches as stored (a missing key: on when there's a dataset). `viewContent` is browser only (the Pixel). */
export type AutoMetaSettings = Partial<Record<AutoMetaEvent | "viewContent", boolean>>;

export function cleanAutoMetaSettings(raw: unknown): AutoMetaSettings {
  const out: AutoMetaSettings = {};
  if (!raw || typeof raw !== "object") return out;
  for (const k of [...AUTO_META_EVENT_KEYS, "viewContent"] as const) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === "boolean") out[k] = v;
  }
  return out;
}

const optBool = z.boolean().optional().catch(undefined);
/** The stored switches (unknown keys and non-booleans dropped). */
export const autoMetaSettingsSchema = z
  .object({ lead: optBool, schedule: optBool, purchase: optBool, subscription: optBool, registration: optBool, viewContent: optBool })
  .catch({})
  .default({})
  .transform(cleanAutoMetaSettings);

/** Whether an automatic event is on: its switch, or (untouched) whether there's a dataset. ViewContent is off unless switched on. */
export function autoMetaEventOn(settings: AutoMetaSettings | null | undefined, kind: AutoMetaEvent | "viewContent", hasDataset: boolean): boolean {
  if (!hasDataset) return false;
  const v = settings?.[kind];
  return typeof v === "boolean" ? v : kind !== "viewContent";
}

/** The automatic event a workflow trigger overlaps with (the builder warns: both send, Meta counts one). */
export function autoMetaEventForTrigger(triggerType: string): AutoMetaEvent | null {
  for (const k of AUTO_META_EVENT_KEYS) if ((AUTO_META_EVENTS[k].triggers as readonly string[]).includes(triggerType)) return k;
  return null;
}
