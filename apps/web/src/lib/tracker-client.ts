import { isValidFbc, isValidFbp, newId, parseTouch, type TrackingValues } from "@asr/core/tracking";

type AsrTracking = { get?: () => TrackingValues };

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
  const fromPage = (window as unknown as { asrTracking?: AsrTracking }).asrTracking?.get?.();
  if (fromPage && typeof fromPage === "object") return { ...fromPage, event_id: fromPage.event_id || newId() };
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
