// Links on a client's own domain (docs/FUNNELS.md "Checkout on your domain"). Funnels store full links on the app's
// address (a form's redirect to the checkout, a product's thank-you page), because they're made before a domain is
// attached and are also used in emails. When the visitor is on the account's own domain, those links are moved onto
// it at the moment they're followed, so the whole funnel stays on one address. Pure, browser-safe.

/** App paths that every address serves as they are (the proxy passes them through on clients' domains). */
const SHARED_PATH = /^\/(pay|book|f|files|w|l|u|learn|invoice|credit-note|billing-details|doc|certificate|rate|reviews)\//;
const PAGE_PATH = /^\/p\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([a-z0-9-]{1,64})\/?$/;

/**
 * `url` on the account's own domain when it points at the app's address: a published page of the same account
 * (/p/<account>/<slug> → /<slug>) or a shared path such as the checkout (/pay/<product>). Anything else (other
 * sites, another account's pages, the app's admin pages) comes back unchanged. `pages: false` for a member portal's
 * domain, which serves the shared paths but not the account's pages.
 */
export function linkOnClientDomain(url: string, opts: { appOrigin: string | null; domainOrigin: string; subAccountId: string; pages?: boolean }): string {
  if (!opts.appOrigin) return url;
  let u: URL;
  let app: URL;
  let domain: URL;
  try {
    u = new URL(url);
    app = new URL(opts.appOrigin);
    domain = new URL(opts.domainOrigin);
  } catch {
    return url;
  }
  if (u.origin !== app.origin || (domain.protocol !== "https:" && domain.hostname !== "localhost")) return url;
  const page = PAGE_PATH.exec(u.pathname);
  let path: string | null = null;
  if (page) path = page[1] === opts.subAccountId && opts.pages !== false ? `/${page[2]}` : null;
  else if (SHARED_PATH.test(u.pathname)) path = u.pathname;
  if (!path) return url;
  return `${domain.origin}${path}${u.search}${u.hash}`;
}
