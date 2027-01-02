import { expect, test, type Page } from "@playwright/test";
import { newWorkspace } from "./helpers";

const SERVER_MS = 700;

/** Every in-app page fetch (React Server Component request, ahead or on click) takes SERVER_MS longer, as a busy server. */
async function slowServer(page: Page) {
  await page.route(
    (url) => url.searchParams.has("_rsc"),
    async (route) => {
      await new Promise((r) => setTimeout(r, SERVER_MS));
      await route.continue();
    },
  );
}

/** Milliseconds from now until the page's h1 reads `title` (checked every frame). */
async function msUntilHeading(page: Page, title: string, start: number) {
  await page.waitForFunction((t) => [...document.querySelectorAll("h1")].some((h) => h.textContent?.trim() === t), title, { polling: "raf", timeout: 15_000 });
  return Date.now() - start;
}

/**
 * Menu items fetch their page ahead when the pointer rests on them (components/intent-link.tsx), so the click shows
 * the page without waiting for the server. A pointer passing over an item fetches no page. A page load fetches nothing
 * for the menu; a page opened from the menu, the pointer still in it, fetches the nearest items' route trees
 * (components/route-warm.ts, docs/ARCHITECTURE.md "Menu clicks: one request"): light requests marked as fetches ahead,
 * never a page's data.
 */
test("menu items: resting the pointer fetches the page ahead, so the click shows it at once", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const { subAccountId } = await newWorkspace(page, "HoverPf");
  const base = `/s/${subAccountId}`;
  // Count from a plain file of the app's, so the sign-up's last page (and its own warm-up) adds nothing. Not about:blank:
  // from there the browser starts the next page afresh with the pointer in the top left corner, over the menu.
  await page.goto("/robots.txt");
  await page.mouse.move(640, 500);
  const fetches: string[] = [];
  /** Requests for a page's data (no prefetch header): what a click or a hover's fetch ahead sends. */
  const pageFetches: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (!url.searchParams.has("_rsc")) return;
    fetches.push(url.pathname);
    if (!r.headers()["next-router-prefetch"]) pageFetches.push(url.pathname);
  });
  await page.goto(`${base}/contacts`);
  await expect(page.getByRole("heading", { name: "Contacts", level: 1 })).toBeVisible();
  await page.waitForTimeout(3_000);
  await page.waitForLoadState("networkidle");
  const nav = page.locator("aside nav");
  const menu = new Set(await nav.locator("a").evaluateAll((as) => as.map((a) => new URL((a as HTMLAnchorElement).href).pathname)));
  expect(menu.size).toBeGreaterThan(10);
  const menuFetches = () => fetches.filter((p) => menu.has(p) && p !== `${base}/contacts`);
  // A page load, and a browser tab shown again, send nothing for the menu: each request carries the person's cookies.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(500);
  expect(menuFetches()).toEqual([]);

  // Passing over an item (under the 60 ms rest) fetches nothing: a click that came now would be a single request.
  await nav.locator(`a[href="${base}/funnels"]`).hover();
  await page.mouse.move(640, 500);
  await page.waitForTimeout(500);
  expect(menuFetches()).toEqual([]);
  await slowServer(page);

  // Cold: a click with no rest first waits for the server.
  const calendars = nav.locator(`a[href="${base}/calendars"]`);
  const coldStart = Date.now();
  await calendars.click();
  const cold = await msUntilHeading(page, "Calendars", coldStart);
  // The pointer is still in the menu: the route trees of at most 8 items near it are fetched (two light requests each:
  // the tree, and the layout's shell without the page's data).
  await page.waitForTimeout(3_000 + SERVER_MS);
  const trees = menuFetches().filter((p) => p !== `${base}/calendars`);
  console.log(`[hover-prefetch] route-tree requests after opening a page from the menu: ${trees.length} for ${new Set(trees).size} links`);
  expect(trees.length).toBeGreaterThan(0);
  expect(new Set(trees).size).toBeLessThanOrEqual(8);
  expect(trees.length).toBeLessThanOrEqual(16);
  expect(pageFetches.filter((p) => menu.has(p) && p !== `${base}/contacts` && p !== `${base}/calendars`)).toEqual([]);

  // Warm: rest on Conversations as a person does before clicking, then click.
  const conversations = nav.locator(`a[href="${base}/conversations"]`);
  await conversations.hover();
  await page.waitForTimeout(SERVER_MS + 600);
  expect(pageFetches.filter((p) => p === `${base}/conversations`).length).toBeGreaterThan(0);
  const warmStart = Date.now();
  await conversations.click();
  const warm = await msUntilHeading(page, "Conversations", warmStart);

  console.log(`[hover-prefetch] click to page with the server ${SERVER_MS} ms slower: cold ${cold} ms, after resting on the link ${warm} ms`);
  expect(cold).toBeGreaterThan(SERVER_MS);
  expect(warm).toBeLessThan(cold - SERVER_MS / 2);
});
