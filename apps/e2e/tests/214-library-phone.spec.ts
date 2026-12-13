import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// The Library on a phone (390px): the open folder's name keeps to one line next to the buttons, and the top tabs
// scroll sideways with no scrollbar and the edge faded while there are more tabs that way.
test("Library on a phone: the folder name keeps to one line; the tabs fade at the edge that has more", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Library phone");
  await page.goto(`/agency/${agencyId}/client-delivery`);
  await page.getByRole("button", { name: "Copy this starter" }).click();
  await page.getByRole("button", { name: "Save folders" }).click();
  await expect(page.getByText("Library folders saved. New managed clients get them.")).toBeVisible();
  await page.getByRole("button", { name: "Apply to existing accounts" }).click();
  await expect(page.getByText(/^Missing folders added to 1 client account/)).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/s/${subAccountId}/media`);
  const tabs = page.getByRole("navigation", { name: "Library folders" });
  await tabs.getByRole("link", { name: "01 Ads" }).click();
  const current = page.getByRole("navigation", { name: "Folder path" }).getByRole("link", { name: "01 Ads" });
  await expect(current).toHaveAttribute("aria-current", "page");
  // One line: a link that wraps has a box per line.
  expect(await current.evaluate((el) => el.getClientRects().length)).toBe(1);

  const strip = tabs.locator(".no-scrollbar");
  await expect(strip).toHaveAttribute("data-fade", "end");
  await strip.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
  await expect(strip).toHaveAttribute("data-fade", "start");

  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: document.documentElement.clientWidth }));
  expect(scroll, `the Library is ${scroll}px wide on a ${width}px screen`).toBeLessThanOrEqual(width);
});
