import { isValidFbc, isValidFbp, newId, parseTouch, type TrackingValues } from "@asr/core/tracking";
import { TOUCH_KEYS } from "@asr/core/tracking-fields";

type AsrTracking = {
  get?: () => TrackingValues;
  /** In a forms.js pop-up or embed: asks the page around the frame for its tracking now (resolves within `ms`). */
  sync?: (ms?: number) => Promise<TrackingValues>;
  /** In a forms.js pop-up or embed: the page's own referrer (an address or "direct"), sent by the page. */
  referrer?: string;
  track?: (name: string, data?: Record<string, unknown>, eventId?: string) => void;
  lead?: (name: string, eventId?: string) => void;
  name?: (defaultName: string) => string;
  identify?: (am: unknown, ak: unknown) => void;
};
const tracker = () => (typeof window === "undefined" ? undefined : (window as unknown as { asrTracking?: AsrTracking }).asrTracking);

function readCookie(name: string): string | undefined {
  const hit = document.cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : undefined;
}

/**
 * What a form sends with a submission: the page's tracker (window.asrTracking, filled on the
 * server from the visitor's cookies) when the page has one, else what the browser can see (the
 * address's ad parameters, the referrer, Meta's cookies). Always a fresh event id. The server
 * prefers its own cookies and adds the IP and browser itself.
 */
export function browserTracking(): TrackingValues {
  if (typeof window === "undefined") return {};
  const fromPage = tracker()?.get?.();
  if (fromPage && typeof fromPage === "object") {
    const out: TrackingValues = { ...fromPage, event_id: fromPage.event_id || newId() };
    // No ad visit from the server (it hasn't answered, or the page couldn't ask): the page's own address still has it.
    if (!TOUCH_KEYS.some((k) => out[k]) && out.event_source_url) Object.assign(out, parseTouch(out.event_source_url) ?? {});
    return out;
  }
  const out: TrackingValues = { ...(parseTouch(window.location.href) ?? {}) };
  const here = window.location.href.slice(0, 1000);
  out.landing_page_url = here;
  out.event_source_url = here;
  if (document.referrer) out.initial_referrer = document.referrer.slice(0, 1000);
  const fbc = readCookie("_fbc");
  const fbp = readCookie("_fbp");
  if (isValidFbc(fbc)) out.fbc = fbc;
  if (isValidFbp(fbp)) out.fbp = fbp;
  out.event_id = newId();
  return out;
}

/**
 * In a forms.js pop-up or embed: gets the page's tracking again right before a submission (the frame may have loaded
 * before the page had this visit). Waits at most `ms`; never throws.
 */
/** In a forms.js pop-up or embed: the page's referrer as the page sent it (an address or "direct"), if it did. */
export function parentReferrer(): string | undefined {
  const r = tracker()?.referrer;
  return typeof r === "string" && r ? r : undefined;
}

export async function syncParentTracking(ms = 3000): Promise<void> {
  try {
    const t = tracker();
    if (typeof t?.sync === "function") await t.sync(ms);
  } catch {
    // tracking never breaks a form
  }
}

/**
 * After a submission the server accepted: the Pixel event with the submission's event id, so Meta
 * counts the browser and Conversions API copies once. Does nothing on pages without the Pixel.
 * Forms use `lead` (it respects the funnel's "Send Lead on form submit" switch).
 */
export function firePixelEvent(name: string, eventId: string | undefined, kind: "lead" | "other" = "other") {
  if (!eventId) return;
  try {
    const t = tracker();
    if (kind === "lead") t?.lead?.(name, eventId);
    else t?.track?.(name, {}, eventId);
  } catch {
    // tracking never breaks a form
  }
}

/**
 * After a submission: the person's hashed details for the page's Pixel (advanced matching) and the signed visitor key
 * later relayed events carry (docs/FUNNELS.md "Meta events"). Does nothing without the page tracker; never throws.
 */
export function identifyVisitor(am: unknown, ak: unknown) {
  try {
    if (am && typeof am === "object") tracker()?.identify?.(am, ak);
  } catch {
    // tracking never breaks a form
  }
}

/** The name the funnel / site sends an automatic event with (renamed on its Tracking tab), so the Pixel copy matches the server's. */
export function autoEventName(defaultName: string): string {
  try {
    const n = tracker()?.name?.(defaultName);
    return typeof n === "string" && n ? n : defaultName;
  } catch {
    return defaultName;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let formVisitor: string | null = null;

/**
 * The visitor id form analytics counts by (docs/FORMS.md "Analytics"): the page tracker's visitor id on the account's
 * pages, else one kept in this browser's storage for forms (hosted forms, embeds), else one for this page load.
 */
export function formVisitorId(): string {
  if (formVisitor) return formVisitor;
  const fromPage = tracker()?.get?.()?.visitor_id;
  if (typeof fromPage === "string" && UUID_RE.test(fromPage)) return (formVisitor = fromPage);
  try {
    const kept = window.localStorage.getItem("asr_form_vid");
    if (kept && UUID_RE.test(kept)) return (formVisitor = kept);
    const id = crypto.randomUUID();
    window.localStorage.setItem("asr_form_vid", id);
    return (formVisitor = id);
  } catch {
    return (formVisitor = crypto.randomUUID());
  }
}

/** Tells form analytics the form was shown, started, moved to step `step` or sent. Best effort; never throws. */
export function sendFormEvent(formId: string, event: "view" | "start" | "step" | "submit", step?: number) {
  try {
    const body = JSON.stringify({ v: formVisitorId(), e: event, ...(step ? { s: step } : {}) });
    // text/plain keeps it a simple cross-origin request (no preflight) from embeds and sandboxed pages.
    void fetch(`/api/forms/${formId}/track`, { method: "POST", body, keepalive: true, headers: { "content-type": "text/plain" } }).catch(() => {});
  } catch {
    // Analytics never gets in the way of the form.
  }
}
