import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// "Sign out" in the user menu (bottom of the sidebar) used to do nothing: choosing it closed the menu, which removed
// its form from the page before the browser submitted it.
test("user menu: Sign out ends the session", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "SignOut");
  await page.goto(`/s/${subAccountId}`);
  await page.getByRole("button", { name: /SignOut Owner/ }).first().click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/);
  // Signed out for real: the account sends us back to sign in.
  await page.goto(`/s/${subAccountId}`);
  await expect(page).toHaveURL(/\/login/);
});
