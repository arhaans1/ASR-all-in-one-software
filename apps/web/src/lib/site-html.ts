/**
 * Website pages are whole HTML documents written by the client (or an AI). They run in a CSP
 * sandbox: an opaque origin, so their scripts can't read this app's cookies or call its APIs as
 * the signed-in person, while links, forms, popups and scripts still work.
 */
export const SITE_SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-top-navigation-by-user-activation";

/** The same sandbox as an iframe attribute (app previews), without allow-same-origin. */
export const SITE_IFRAME_SANDBOX = SITE_SANDBOX.replace(/^sandbox /, "");

export function siteHeaders(extra: Record<string, string> = {}) {
  return {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": SITE_SANDBOX,
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "cache-control": "no-store",
    ...extra,
  };
}
