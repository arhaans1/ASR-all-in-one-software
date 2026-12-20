import { expect, test, type Page } from "@playwright/test";
import { newWorkspace } from "./helpers";

// Live test: the account menu's theme check mark could disagree with the page (Light ticked on a dark page), after a
// switch or after coming back from the member portal. The menu was drawn from an older copy of the saved choice; it now
// follows the page, and a switch refreshes the saved copy.

const menuButton = (page: Page) => page.getByRole("button", { name: /Owner .*@e2e\.test/ });

/** The theme ticked in the account menu, and the one the page is drawn in. */
async function themes(page: Page) {
  await menuButton(page).click();
  const ticked: string[] = [];
  for (const name of ["Light", "Dark", "Match device"]) {
    if (await page.getByRole("menuitem").filter({ hasText: name }).first().getByLabel("Selected").count()) ticked.push(name);
  }
  await page.keyboard.press("Escape");
  const html = await page.evaluate(() => document.documentElement.dataset.theme ?? "system");
  return { ticked: ticked.join(","), html };
}

/** Picks a theme and waits for it to be saved (the server action's POST), so a reload straight after reads it. */
async function pick(page: Page, name: string) {
  await menuButton(page).click();
  // The theme action's arguments are the choice (the page runs other actions of its own, so match on it).
  const key = name === "Match device" ? "system" : name.toLowerCase();
  const saved = page.waitForResponse((r) => r.request().method() === "POST" && r.request().headers()["next-action"] !== undefined && r.request().postData() === JSON.stringify([key]));
  await page.getByRole("menuitem").filter({ hasText: name }).first().click();
  await saved;
}

test("the account menu's theme tick always matches the page, after a switch and after the member portal", async ({ page }) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ colorScheme: "dark" });
  const { subAccountId } = await newWorkspace(page, "ThemeTick");
  await page.goto(`/s/${subAccountId}/learning`);
  expect(await themes(page)).toEqual({ ticked: "Match device", html: "system" });

  await pick(page, "Dark");
  await page.reload();
  expect(await themes(page)).toEqual({ ticked: "Dark", html: "dark" });

  // Straight after a switch, without reloading: the tick moves with it.
  await pick(page, "Light");
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");
  expect(await themes(page)).toEqual({ ticked: "Light", html: "light" });

  // Through the member portal (one custom theme of its own, no Light / Dark switch) and back.
  await page.getByRole("link", { name: /Open member portal/ }).first().click();
  await page.waitForURL(new RegExp(`/learn/${subAccountId}`));
  await page.getByRole("button", { name: "Account menu" }).click();
  await expect(page.getByRole("menuitemradio")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.goBack();
  await page.waitForURL(/\/s\//);
  expect(await themes(page)).toEqual({ ticked: "Light", html: "light" });
  await page.goto(`/s/${subAccountId}/dashboard`);
  expect(await themes(page)).toEqual({ ticked: "Light", html: "light" });
  // A page visited before the switch, from the app's own navigation: still the new choice.
  await page.goto(`/s/${subAccountId}/learning`);
  expect(await themes(page)).toEqual({ ticked: "Light", html: "light" });
});
