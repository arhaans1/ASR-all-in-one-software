/**
 * Clients' own domains without the proxy (docs/FUNNELS.md "Speed (edge cache)"): the CDN's rewrites and the list of the
 * app's own paths live in next.config.ts (it can't import this file). This is what the proxy and the pages need.
 */

/**
 * Set by a page with a running split test (for its own address): the visitor's next views go through the proxy, which
 * picks their version. next.config.ts has the same name (kept equal by test/edge-routes.test.ts).
 */
export const AB_COOKIE = "_asr_ab";
