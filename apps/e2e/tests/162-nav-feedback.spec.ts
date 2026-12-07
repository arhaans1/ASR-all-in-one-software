import { expect, test, type Page } from "@playwright/test";
import { newWorkspace } from "./helpers";

/** Makes every in-app page load (React Server Component fetch) slow, as on a slow network or a busy server. */
async function slowPages(page: Page, ms: number) {
  await page.route(
    (url) => url.searchParams.has("_rsc"),
    async (route) => {
      await new Promise((r) => setTimeout(r, ms));
      await route.continue();
    },
  );
}

/**
 * Clicking a menu item or tab gives feedback at once: the item lights up immediately, and when the page is slow a
 * brand spinner appears centred over the content (sidebar stays) with aria-busy, until the new page shows.
 */
test("navigation feedback: instant active item, centred spinner on slow pages, same for sub-tabs", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const { subAccountId } = await newWorkspace(page, "NavFb");
  const base = `/s/${subAccountId}`;
  await page.goto(`${base}/contacts`);
  await expect(page.getByRole("heading", { name: "Contacts", level: 1 })).toBeVisible();

  await slowPages(page, 1500);
  const nav = page.locator("aside nav");
  const calendars = nav.locator(`a[href="${base}/calendars"]`);
  const contacts = nav.locator(`a[href="${base}/contacts"]`);
  await expect(calendars).not.toHaveAttribute("aria-current", "page");

  const t0 = Date.now();
  await calendars.click();
  // The clicked item is active straight away (well before the slow page arrives), the old one isn't.
  await expect(calendars).toHaveAttribute("aria-current", "page", { timeout: 1000 });
  const litAfter = Date.now() - t0;
  await expect(contacts).not.toHaveAttribute("aria-current", "page");
  // Then the spinner, centred in the content area (right of the 256px sidebar), with the content marked busy.
  const spinner = page.getByTestId("nav-spinner").or(page.getByTestId("route-loading"));
  await expect(spinner.first()).toBeVisible({ timeout: 1000 });
  const shownAfter = Date.now() - t0;
  const box = (await spinner.first().locator('[role="status"]').boundingBox())!;
  expect(box.x + box.width / 2).toBeGreaterThan(256 + (1280 - 256) / 2 - 80);
  expect(box.x + box.width / 2).toBeLessThan(256 + (1280 - 256) / 2 + 80);
  await expect(page.locator("aside")).toBeVisible(); // the sidebar stays
  console.log(`[nav-feedback] item lit after ${litAfter} ms, spinner after ${shownAfter} ms (page delayed 1500 ms)`);
  expect(litAfter).toBeLessThan(500);

  // The page arrives: the spinner and busy state go away.
  await page.waitForURL(`**${base}/calendars`);
  await expect(page.getByRole("heading", { name: "Calendars", level: 1 })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("nav-spinner")).toHaveCount(0);
  await expect(page.locator("main")).not.toHaveAttribute("aria-busy", "true");

  // Sub-tabs inside a page: the clicked range tab is marked (brand tint + small spinner) and the spinner shows.
  await page.unroute((url) => url.searchParams.has("_rsc"));
  await page.goto(`${base}/reporting/appointments?days=30`);
  await slowPages(page, 1500);
  const week = page.getByRole("navigation", { name: "Date range" }).getByRole("link").first();
  await week.click();
  await expect(week).toHaveAttribute("data-nav-pending", "", { timeout: 500 });
  await expect(page.getByTestId("nav-spinner")).toBeVisible({ timeout: 1000 });
  await expect(page.locator("main")).toHaveAttribute("aria-busy", "true");
  await page.waitForURL(/days=7/);
  await expect(page.getByTestId("nav-spinner")).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator("a[data-nav-pending]")).toHaveCount(0);

  // A fast page shows no spinner at all (no flicker).
  await page.unroute((url) => url.searchParams.has("_rsc"));
  let flashed = false;
  await page.exposeFunction("__spinnerSeen", () => void (flashed = true));
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="nav-spinner"]')) (window as unknown as { __spinnerSeen: () => void }).__spinnerSeen();
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.route((url) => url.searchParams.has("_rsc"), (route) => route.continue()); // no delay
  const month = page.getByRole("navigation", { name: "Date range" }).getByRole("link").nth(1);
  const fastStart = Date.now();
  await month.click();
  await page.waitForURL(/days=30/);
  await expect(page.locator("main")).not.toHaveAttribute("aria-busy", "true");
  if (Date.now() - fastStart < 120) expect(flashed).toBe(false);
});
