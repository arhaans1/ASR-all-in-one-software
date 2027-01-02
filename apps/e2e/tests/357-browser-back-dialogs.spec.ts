import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// The browser's own Back button with a dialog open (apps/web/src/lib/back-event.ts): it closes the dialog, or asks
// first when something is filled in, and never costs an extra press afterwards.
test("browser Back closes the open dialog first and asks before a half-filled contact is lost", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { subAccountId } = await newWorkspace(page, "Back");
  const form = page.getByRole("dialog", { name: "Add contact" });
  const ask = page.getByRole("dialog", { name: "Discard this contact?" });
  const first = form.getByLabel("First name");
  const contacts = new RegExp(`/s/${subAccountId}/contacts$`);
  const dashboard = new RegExp(`/s/${subAccountId}/dashboard$`);
  const open = async () => {
    await page.getByRole("button", { name: "Add contact" }).first().click();
    await expect(form).toBeVisible();
  };
  const stays = async () => {
    await page.waitForTimeout(500); // a page change would have begun by now
    await expect(page).toHaveURL(contacts);
  };
  // Dashboard → Contacts, as a fresh load or from the menu.
  const arrive = async (how: "load" | "menu") => {
    await page.goto(`/s/${subAccountId}/dashboard`);
    if (how === "load") await page.goto(`/s/${subAccountId}/contacts`);
    else {
      await page.getByRole("button", { name: "Open menu" }).click();
      await page.getByRole("dialog", { name: "Menu" }).locator(`a[href="/s/${subAccountId}/contacts"]`).first().click();
    }
    await expect(page).toHaveURL(contacts);
    await expect(page.getByRole("button", { name: "Add contact" }).first()).toBeVisible();
  };

  for (const how of ["load", "menu"] as const) {
    await test.step(`Contacts opened by ${how}`, async () => {
      await arrive(how);
      // Nothing filled in: Back only closes the form.
      await open();
      await page.goBack();
      await expect(form).toHaveCount(0);
      await stays();

      // Filled in: Back asks, Back again closes the question, and the draft stays every time.
      await open();
      await first.fill("Half");
      for (let i = 0; i < 2; i++) {
        await page.goBack();
        await expect(ask).toBeVisible();
        await stays();
        await page.goBack();
        await expect(ask).toHaveCount(0);
        await expect(first).toHaveValue("Half");
        await stays();
      }
      await page.goBack();
      await ask.getByRole("button", { name: "Keep editing" }).click();
      await expect(first).toHaveValue("Half");
      await page.goBack();
      await ask.getByRole("button", { name: "Discard" }).click();
      await expect(form).toHaveCount(0);
      await stays();

      // Nothing open: one Back leaves the page.
      await page.goBack();
      await expect(page).toHaveURL(dashboard);
    });
  }

  await test.step("closed with X or by saving, one Back still leaves the page", async () => {
    await arrive("menu");
    await open();
    await form.getByRole("button", { name: "Close" }).click();
    await expect(form).toHaveCount(0);
    await open();
    await first.fill("Saved");
    await form.getByRole("button", { name: "Add contact" }).click();
    await expect(form).toHaveCount(0);
    expect((await db`select count(*)::int n from contacts where sub_account_id = ${subAccountId} and first_name = 'Saved'`)[0]!.n).toBe(1);
    await stays();
    await page.goBack();
    await expect(page).toHaveURL(dashboard);
  });

  await test.step("on to the contact and back: each page once", async () => {
    await arrive("menu");
    await open();
    await form.getByRole("button", { name: "Close" }).click();
    await page.locator(`a[href^="/s/${subAccountId}/contacts/"]`).filter({ hasText: "Saved" }).filter({ visible: true }).first().click();
    await expect(page).toHaveURL(/\/contacts\/[0-9a-f-]{36}/);
    await page.goBack();
    await expect(page).toHaveURL(contacts);
    await expect(page.getByRole("button", { name: "Add contact" }).first()).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Add contact" }).first()).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(dashboard);
  });
});
