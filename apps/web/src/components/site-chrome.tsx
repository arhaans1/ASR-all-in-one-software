import { getSiteChrome, type ResolvedSiteChrome } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";

export { SiteFooter, SiteHeader } from "./site-chrome-view";

/**
 * A website's shared header and footer on its published pages (docs/FUNNELS.md "Websites"). Server-rendered HTML and
 * CSS only, so it adds no JavaScript to the page. The renderer calls `loadSiteChrome` for the page being shown and puts
 * <SiteHeader> above and <SiteFooter> below the page's content.
 */

/**
 * The published header and footer for a page, or null when the page isn't in a published website. `appAddress`: the
 * page is shown on the app's /p/<account>/<slug> address (links keep that prefix); otherwise on the client's domain.
 */
export async function loadSiteChrome(pageId: string, subAccountId: string, appAddress: boolean): Promise<ResolvedSiteChrome | null> {
  return withAnon(getDatabase(), (tx) => getSiteChrome(tx, pageId, { base: appAddress ? `/p/${subAccountId}` : "" })).catch(() => null);
}
