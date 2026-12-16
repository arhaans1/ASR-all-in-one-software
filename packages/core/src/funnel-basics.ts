/**
 * Browser-safe funnel basics without zod (the funnel screens' browser bundles stay small): the funnel and page step
 * types, room and WhatsApp choices, the Paid VSL delay helpers and placeholder marks. funnel-settings.ts (the settings
 * schema) re-exports them.
 */

export const FUNNEL_KINDS = {
  free_webinar: { label: "Free webinar", description: "Registration page, thank-you page with the WhatsApp group, webinar room and replay, offer. Reminders before, follow-ups after." },
  paid_webinar: { label: "Paid webinar", description: "Sales page with a low ticket price (₹19 by default), order bump and VIP upgrade, then the same reminders and follow-ups." },
  long_form_call: { label: "Long-form call booking", description: "Long sales page, application form with qualifying questions, booking page and call reminders." },
  paid_long_form_call: { label: "Paid long-form call booking", description: "Long sales letter, application form with qualifying questions, a checkout so they pay before the call (₹499 by default), then the booking page and call reminders." },
  vsl_call: { label: "VSL call booking", description: "Short page with a video sales letter, a button that appears after the video, application and booking." },
  cam: { label: "CAM", description: "Course sales page (₹699 by default), checkout, welcome page, buyer onboarding and an assessment call after module 3." },
  lead_magnet: { label: "Lead magnet", description: "Opt-in page for a free guide or video, delivery page and a 7-day nurture." },
  paid_vsl_call: { label: "Paid VSL call booking", description: "Page with a pop-up form and a small payment (₹99 by default), a locked video that can't be skipped, then a \"Book your call\" button after the minutes you set." },
  lead_gen: { label: "Lead generation", description: "Opt-in page with a name, email and phone form, a download page for your lead magnet, a pipeline stage and an optional delivery email." },
  blank: { label: "Start from scratch", description: "A blank funnel with no fixed steps. Add your own pages (opt-in, sales, order, upsell, thank-you, booking, webinar…), name and reorder them." },
} as const;
export type FunnelKind = keyof typeof FUNNEL_KINDS;
export const FUNNEL_KIND_KEYS = Object.keys(FUNNEL_KINDS) as FunnelKind[];
export const isFunnelKind = (v: unknown): v is FunnelKind => typeof v === "string" && v in FUNNEL_KINDS;

/**
 * Keys the funnel builder uses for its own types. Agency-defined
 * funnel types (projects) must not use them: theirs start with "agency_" (or are referenced by id), so a built-in type
 * added later never clashes with one an agency made.
 */
export const RESERVED_FUNNEL_KEYS = FUNNEL_KIND_KEYS;
export const AGENCY_FUNNEL_KEY_PREFIX = "agency_";
export const isReservedFunnelKey = (key: string) => (RESERVED_FUNNEL_KEYS as readonly string[]).includes(key);
/** A key an agency-defined funnel type may use: "agency_" and then lowercase letters, numbers or underscores. */
export const isAgencyFunnelKey = (key: string) => /^agency_[a-z0-9_]{1,60}$/.test(key) && !isReservedFunnelKey(key);

/**
 * What a page step is for (GHL's step types). Kept in the step's key ("<type>_<random>"), so it needs no column; steps
 * made before page types (key "custom_…") and template steps read as "custom" unless their key says otherwise.
 */
export const FUNNEL_PAGE_TYPES = {
  optin: { label: "Opt-in page", hint: "Collect name, email and phone for a free offer." },
  sales: { label: "Sales page", hint: "Sell the offer: promise, benefits, proof, price." },
  order: { label: "Checkout / order page", hint: "The price and a button to pay." },
  upsell: { label: "Upsell page", hint: "A one-time offer right after the purchase." },
  thank_you: { label: "Thank-you page", hint: "Confirm and say what happens next." },
  booking: { label: "Booking page", hint: "A calendar to book a call." },
  webinar_registration: { label: "Webinar registration", hint: "Date, time and a sign-up form." },
  watch: { label: "Watch page", hint: "A video and a button under it." },
  custom: { label: "Custom page", hint: "Anything else." },
} as const;
export type FunnelPageType = keyof typeof FUNNEL_PAGE_TYPES;
export const FUNNEL_PAGE_TYPE_KEYS = Object.keys(FUNNEL_PAGE_TYPES) as [FunnelPageType, ...FunnelPageType[]];

/** A page step's type, read from its key. */
export function funnelStepPageType(key: string): FunnelPageType {
  const m = /^([a-z_]+)_[0-9a-f]{8}$/.exec(key);
  if (m?.[1] && m[1] in FUNNEL_PAGE_TYPES) return m[1] as FunnelPageType;
  if (key in FUNNEL_PAGE_TYPES) return key as FunnelPageType;
  if (key === "thankyou" || key === "delivery") return "thank_you";
  if (key === "registration") return "webinar_registration";
  return "custom";
}

export const ROOM_KINDS = { in_app: "Our webinar room (YouTube Live)", zoom: "Zoom link", meet: "Google Meet link" } as const;
export const WHATSAPP_CHANNELS = { qr: "WhatsApp (QR, free text)", api: "WhatsApp official API (approved templates)", none: "No WhatsApp (email only)" } as const;


/**
 * Paid VSL "Book your call" delay typed by a person: minutes ("10", "0.5") or "m:ss" ("1:30"). Returns minutes in whole
 * seconds, or null when it isn't one or is over 600 minutes.
 */
export function parseWatchDelay(text: string): number | null {
  const t = text.trim();
  const mmss = /^(\d{1,3}):([0-5]\d)$/.exec(t);
  let seconds: number;
  if (mmss) seconds = Number(mmss[1]) * 60 + Number(mmss[2]);
  else if (/^\d{1,3}(\.\d+)?$/.test(t) || /^\.\d+$/.test(t)) seconds = Math.round(Number(t) * 60);
  else return null;
  return seconds > 36000 ? null : seconds / 60;
}

/** The delay for people: "30 sec", "1:30 min", "10 min". */
export function formatWatchDelay(minutes: number): string {
  const s = Math.max(0, Math.round(minutes * 60));
  if (s < 60) return `${s} sec`;
  return s % 60 === 0 ? `${s / 60} min` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} min`;
}

/** The delay as the settings form shows it: "10", "0:30", "1:30". */
export function watchDelayInput(minutes: number): string {
  const s = Math.max(0, Math.round(minutes * 60));
  return s % 60 === 0 ? String(s / 60) : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The custom values a funnel writes (so {{custom_values.*}} tags keep working) and the setting each comes from. */
export const FUNNEL_CUSTOM_VALUES = [
  { key: "whatsapp_group_link", name: "WhatsApp group link", field: "whatsapp_group_link" },
  { key: "join_link", name: "Join link", field: "join_link" },
  { key: "replay_link", name: "Replay link", field: "replay_link" },
  { key: "offer_link", name: "Offer link", field: "offer_link" },
  { key: "host_name", name: "Host name", field: "host_name" },
] as const;

/** Marks copy the user should replace before going live (publishing warns while any is left). */
export const PLACEHOLDER = "[EDIT]";

/** How a publish refused for placeholder text starts (the funnel page lists what's left, with "Publish anyway"). */
export const PLACEHOLDER_LEAD = "Placeholder text is still in this funnel:";
