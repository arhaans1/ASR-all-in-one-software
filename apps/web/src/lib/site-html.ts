/**
 * Website pages are whole HTML documents written by the client (or an AI). On the app's own addresses they run in a CSP
 * sandbox: an opaque origin, so their scripts can't read this app's cookies or call its APIs as
 * the signed-in person, while links, forms, popups and scripts still work.
 */
export const SITE_SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-top-navigation-by-user-activation";

/** The same sandbox as an iframe attribute (app previews), without allow-same-origin. */
export const SITE_IFRAME_SANDBOX = SITE_SANDBOX.replace(/^sandbox /, "");

/**
 * On the client's own verified domain, and on the isolated pages host (lib/pages-origin.ts), the page may keep its real
 * origin (allow-same-origin): no app session lives there. Tracking tools (Meta Pixel, Clarity, Google tags) need cookies
 * and storage to work, and a sandbox reaches every frame inside the page: without a real origin the Vimeo and YouTube
 * players stay blank. On the app's own addresses the opaque origin stays.
 */
export const SITE_SANDBOX_CLIENT_DOMAIN = `${SITE_SANDBOX} allow-same-origin allow-presentation`;

/** The frame around a page on the pages host. Only ever for a src on that host: never for srcdoc or an app address. */
export const PAGES_IFRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-top-navigation-by-user-activation allow-presentation";
export const PAGES_IFRAME_ALLOW = "autoplay; fullscreen; encrypted-media; picture-in-picture; clipboard-write; web-share";

/**
 * `clientDomain`: a visit on the client's own domain. `pagesHost`: a response on the pages host; with `parents`, only
 * those origins may frame it. It's kept out of search results on its own but counts for the page around it.
 */
export function siteHeaders(extra: Record<string, string> = {}, options: { clientDomain?: boolean; pagesHost?: boolean; parents?: string[] } = {}) {
  const csp = options.clientDomain || options.pagesHost ? SITE_SANDBOX_CLIENT_DOMAIN : SITE_SANDBOX;
  return {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": options.parents ? `${csp}; frame-ancestors 'self' ${options.parents.join(" ")}`.trim() : csp,
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "cache-control": "no-store",
    ...(options.pagesHost ? { "x-robots-tag": "noindex, indexifembedded" } : {}),
    ...extra,
  };
}
