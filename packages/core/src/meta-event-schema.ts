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
