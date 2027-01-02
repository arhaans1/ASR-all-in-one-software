import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// The phone's side menu and Back (apps/web/src/components/shell/sidebar.tsx): Back closes the menu and stays on the
// page, a page change closes it too, and growing to the desktop layout with it open leaves the page usable.
test("phone side menu closes on browser Back, on a page change and on the desktop layout", async ({ page }) => {
  test.setTimeout(150_000);
  const phone = { width: 390, height: 844 };
  await page.setViewportSize(phone);
  const { subAccountId } = await newWorkspace(page, "Menu");
  const menu = page.getByRole("dialog", { name: "Menu" });
  const openMenu = page.getByRole("button", { name: "Open menu" });
  const add = page.getByRole("button", { name: "Add contact" }).first();
  const contacts = new RegExp(`/s/${subAccountId}/contacts$`);
  const dashboard = new RegExp(`/s/${subAccountId}/dashboard$`);
  const arrive = async (how: "load" | "menu") => {
    await page.goto(`/s/${subAccountId}/dashboard`);
    if (how === "load") await page.goto(`/s/${subAccountId}/contacts`);
    else {
      await openMenu.click();
      await menu.locator(`a[href="/s/${subAccountId}/contacts"]`).first().click();
    }
    await expect(page).toHaveURL(contacts);
    await expect(menu).toHaveCount(0);
    await expect(add).toBeVisible();
  };
  const closedHere = async () => {
    await expect(menu).toHaveCount(0);
    await page.waitForTimeout(500); // a page change would have begun by now
    await expect(page).toHaveURL(contacts);
  };

  for (const how of ["load", "menu"] as const) {
    await test.step(`Contacts opened by ${how}: Back closes the menu, the next Back leaves the page`, async () => {
      await arrive(how);
      // From the top bar's button, and from the bottom tabs' More.
      for (const opener of [openMenu, page.getByRole("navigation", { name: "Tabs" }).getByRole("button", { name: "More" })]) {
        await opener.click();
        await expect(menu).toBeVisible();
        await page.goBack();
        await closedHere();
      }
      // The page behind works: a dialog opens, and Back closes that one too.
      await add.click();
      await expect(page.getByRole("dialog", { name: "Add contact" })).toBeVisible();
      await page.goBack();
      await expect(page.getByRole("dialog", { name: "Add contact" })).toHaveCount(0);
      await closedHere();
      // Closed with its X: one Back still leaves the page.
      await openMenu.click();
      await menu.getByRole("button", { name: "Close menu" }).click();
      await closedHere();
      await page.goBack();
      await expect(page).toHaveURL(dashboard);
      await expect(menu).toHaveCount(0);
    });
  }

  await test.step("a page change closes the menu", async () => {
    await arrive("load");
    await openMenu.click();
    await expect(menu).toBeVisible();
    // A page that arrives while the menu is open (a slow link tapped just before, a notification).
    await page.evaluate((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), `/s/${subAccountId}/dashboard`);
    await expect(page).toHaveURL(dashboard);
    await expect(menu).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(contacts);
    await expect(menu).toHaveCount(0);
  });

  await test.step("growing to the desktop layout with the menu open leaves the page usable", async () => {
    await arrive("load");
    await openMenu.click();
    await expect(menu).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(menu).toHaveCount(0);
    await add.click();
    await expect(page.getByRole("dialog", { name: "Add contact" })).toBeVisible();
  });
});
