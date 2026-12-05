// Meta event names (no zod, so the visitor tracker on public pages stays small); meta-event-schema.ts re-exports them.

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
