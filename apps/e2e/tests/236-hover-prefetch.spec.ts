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
 * the page without waiting for the server. A pointer passing over an item fetches nothing. On a page load the menu
 * only fetches its links' route trees (components/route-warm.ts, docs/ARCHITECTURE.md "Menu clicks: one request"):
 * light requests marked as fetches ahead, never a page's data.
 */
test("menu items: resting the pointer fetches the page ahead, so the click shows it at once", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const { subAccountId } = await newWorkspace(page, "HoverPf");
  const base = `/s/${subAccountId}`;
  // Count from a blank page, so the sign-up's last page (and its own warm-up) adds nothing.
  await page.goto("about:blank");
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
  // The menu's route trees are fetched once the page has landed (one link every 120 ms).
  await page.waitForTimeout(3_000);
  await page.waitForLoadState("networkidle");
  // The menu doesn't fetch its ~25 pages on every page load: only route trees, for at most 16 links (two light
  // requests each: the tree, and the layout's shell without the page's data).
  const nav = page.locator("aside nav");
  const menu = new Set(await nav.locator("a").evaluateAll((as) => as.map((a) => new URL((a as HTMLAnchorElement).href).pathname)));
  expect(menu.size).toBeGreaterThan(10);
  const menuFetches = fetches.filter((p) => menu.has(p) && p !== `${base}/contacts`);
  console.log(`[hover-prefetch] route-tree requests for menu links on a page load: ${menuFetches.length} for ${new Set(menuFetches).size} links`);
  expect(new Set(menuFetches).size).toBeLessThanOrEqual(16);
  expect(menuFetches.length).toBeLessThanOrEqual(32);
  expect(pageFetches.filter((p) => menu.has(p) && p !== `${base}/contacts`)).toEqual([]);
  await slowServer(page);

  // Passing over an item (under the 60 ms rest) fetches nothing for it.
  const funnels = nav.locator(`a[href="${base}/funnels"]`);
  const before = fetches.length;
  await funnels.hover();
  await page.mouse.move(640, 500);
  await page.waitForTimeout(300);
  expect(fetches.slice(before).filter((p) => p === `${base}/funnels`)).toHaveLength(0);

  // Cold: a click with no rest first waits for the server.
  const calendars = nav.locator(`a[href="${base}/calendars"]`);
  const coldStart = Date.now();
  await calendars.click();
  const cold = await msUntilHeading(page, "Calendars", coldStart);
  await page.waitForLoadState("networkidle");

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
