/**
 * Clients' own domains without the proxy (docs/FUNNELS.md "Speed (edge cache)"): the CDN's rewrites and the list of the
 * app's own paths live in next.config.ts (it can't import this file). This is what the proxy and the pages need.
 */

/**
 * Set by a page with a running split test (for its own address): the visitor's next views go through the proxy, which
 * picks their version. next.config.ts has the same name (kept equal by test/edge-routes.test.ts).
 */
export const AB_COOKIE = "_asr_ab";

/**
 * The member portal's session cookie (lib/learn.ts). On an account's portal domain (docs/COURSES.md "Portal domain") it
 * is set for the whole domain, and a visit carrying it goes through the proxy, which sends it to the portal: the CDN's
 * rewrite to the edge-cached /cdn/site copy is only for signed-out visitors there. next.config.ts has the same name
 * (kept equal by test/edge-routes.test.ts).
 */
export const LEARN_COOKIE = "asr_learn";

/**
 * Set by the proxy on a visit to the portal on the account's own portal domain (the portal's account id), and removed
 * from every other visit: the portal's pages then link to clean paths ("/courses…") instead of /learn/<account>/….
 */
export const PORTAL_HEADER = "x-asr-portal";

/**
 * Set by the proxy on a visit to the portal at its address name, /learn/<slug> (docs/COURSES.md "Portal address"), as
 * "<account id> <slug>", and removed from every other visit: the portal's pages then link to /learn/<slug>/….
 */
export const PORTAL_SLUG_HEADER = "x-asr-portal-slug";

/** "Preview as member" (lib/learn.ts): the preview session and where "Exit preview" goes back to. */
export const LEARN_PREVIEW_COOKIE = "asr_learn_preview";
export const LEARN_PREVIEW_BACK_COOKIE = "asr_learn_preview_back";
