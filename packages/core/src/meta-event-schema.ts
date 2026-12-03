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

/**
 * Meta's standard custom_data parameters a step can add (besides value and currency, which have
 * their own fields). `list`: sent as an array (comma-separated in the builder); `number`: a number.
 */
export const META_CONTENT_PARAMS = {
  content_name: { label: "Content name", kind: "text", hint: "The product, page or offer, e.g. Vastu course" },
  content_category: { label: "Content category", kind: "text", hint: "e.g. Courses" },
  content_ids: { label: "Content ids", kind: "list", hint: "Product ids or SKUs, separated by commas" },
  content_type: { label: "Content type", kind: "text", hint: "product or product_group" },
  num_items: { label: "Number of items", kind: "number", hint: "How many items, e.g. 1" },
  search_string: { label: "Search text", kind: "text", hint: "What the person searched for" },
  status: { label: "Status", kind: "text", hint: "Registration status, e.g. completed" },
  predicted_ltv: { label: "Predicted lifetime value", kind: "number", hint: "Expected value of a subscriber, e.g. 12000" },
  delivery_category: { label: "Delivery category", kind: "text", hint: "in_store, curbside or home_delivery" },
} as const;
export type MetaContentParam = keyof typeof META_CONTENT_PARAMS;

/** The parameters Meta documents for each standard event (the builder suggests these). */
const PARAMS_BY_EVENT: Partial<Record<StandardMetaEvent, MetaContentParam[]>> = {
  AddPaymentInfo: ["content_ids", "content_category"],
  AddToCart: ["content_ids", "content_name", "content_type", "num_items"],
  AddToWishlist: ["content_ids", "content_name", "content_category"],
  CompleteRegistration: ["content_name", "status"],
  InitiateCheckout: ["content_ids", "content_category", "num_items"],
  Lead: ["content_name", "content_category"],
  Purchase: ["content_ids", "content_name", "content_type", "num_items", "delivery_category"],
  Search: ["search_string", "content_ids", "content_category"],
  StartTrial: ["predicted_ltv"],
  Subscribe: ["predicted_ltv"],
  ViewContent: ["content_ids", "content_name", "content_type", "content_category"],
  SubmitApplication: ["content_name"],
  Schedule: ["content_name"],
  Contact: ["content_name"],
};
/** Suggested parameters for an event (custom events: the general ones). */
export function metaParamsForEvent(event: string): MetaContentParam[] {
  return isStandardMetaEvent(event) ? (PARAMS_BY_EVENT[event] ?? []) : ["content_name", "content_category"];
}

/** A custom_data value in the type Meta expects: content_ids as a list, counts and amounts as numbers, the rest as text. */
export function coerceMetaParam(key: string, raw: string): string | number | string[] | null {
  const v = raw.trim();
  if (!v) return null;
  const kind = (META_CONTENT_PARAMS as Record<string, { kind: string }>)[key]?.kind;
  if (kind === "list") {
    const ids = v.split(",").map((x) => x.trim().slice(0, 100)).filter(Boolean).slice(0, 50);
    return ids.length ? ids : null;
  }
  if (kind === "number") {
    const n = Number(v.replace(/[,₹\s]/g, ""));
    return Number.isFinite(n) && n >= 0 ? (key === "num_items" ? Math.round(n) : Math.round(n * 100) / 100) : null;
  }
  return v.slice(0, 500);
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

/** Automatic events that can be sent under another name (per switch), keyed by their default name. Lead uses the form's own event. */
export const RENAMABLE_AUTO_EVENTS = { schedule: ["Schedule"], purchase: ["Purchase"], subscription: ["Subscribe", "StartTrial"], registration: ["CompleteRegistration"] } as const;
export type RenamableAutoEvent = (typeof RENAMABLE_AUTO_EVENTS)[keyof typeof RENAMABLE_AUTO_EVENTS][number];
export const RENAMABLE_AUTO_EVENT_NAMES = Object.values(RENAMABLE_AUTO_EVENTS).flat() as RenamableAutoEvent[];

/**
 * The switches as stored (a missing key: on when there's a dataset). `viewContent` is browser only (the Pixel).
 * `names`: the name an automatic event is sent with instead of its default (only valid names, only when different).
 */
export type AutoMetaSettings = Partial<Record<AutoMetaEvent | "viewContent", boolean>> & { names?: Partial<Record<RenamableAutoEvent, string>> };

/** Valid renames only (a blank or the default itself is dropped). */
export function cleanAutoEventNames(raw: unknown): Partial<Record<RenamableAutoEvent, string>> {
  const out: Partial<Record<RenamableAutoEvent, string>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const d of RENAMABLE_AUTO_EVENT_NAMES) {
    const v = (raw as Record<string, unknown>)[d];
    if (typeof v !== "string") continue;
    const name = v.trim();
    if (name && name !== d && isValidMetaEventName(name)) out[d] = name;
  }
  return out;
}

export function cleanAutoMetaSettings(raw: unknown): AutoMetaSettings {
  const out: AutoMetaSettings = {};
  if (!raw || typeof raw !== "object") return out;
  for (const k of [...AUTO_META_EVENT_KEYS, "viewContent"] as const) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === "boolean") out[k] = v;
  }
  const names = cleanAutoEventNames((raw as Record<string, unknown>).names);
  if (Object.keys(names).length) out.names = names;
  return out;
}

const optBool = z.boolean().optional().catch(undefined);
/** The stored switches and names (unknown keys, non-booleans and invalid names dropped). */
export const autoMetaSettingsSchema = z
  .object({ lead: optBool, schedule: optBool, purchase: optBool, subscription: optBool, registration: optBool, viewContent: optBool, names: z.unknown().optional() })
  .catch({})
  .default({})
  .transform(cleanAutoMetaSettings);

/** The name an automatic event is sent with: its rename, else the default. */
export function autoMetaEventName(settings: AutoMetaSettings | null | undefined, defaultName: RenamableAutoEvent): string {
  const v = settings?.names?.[defaultName];
  return v && isValidMetaEventName(v) ? v : defaultName;
}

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
