import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

/**
 * A calendar's settings page has several cards, each with its own Save. Saving one card must never discard what was
 * typed (and not yet saved) in another: each card starts over only when its own saved data changes.
 */
test("calendar settings: saving the main card keeps unsaved edits in Booking messages, and both end up saved", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "CalCards");
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Strategy call");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);

  // The Booking messages card: the smallest block holding both its heading and its confirmation checkbox.
  const messagesCard = () =>
    page
      .locator("div")
      .filter({ has: page.getByRole("heading", { name: "Booking messages" }) })
      .filter({ has: page.getByRole("checkbox", { name: /Confirmation right after booking/ }) })
      .last();
  const messages = messagesCard();
  const confirmation = messages.getByRole("checkbox", { name: /Confirmation right after booking/ });
  const wasOn = await confirmation.isChecked();
  // An unsaved change in Booking messages…
  await confirmation.setChecked(!wasOn);
  await expect(messages.getByRole("button", { name: "Save", exact: true })).toBeEnabled();

  // …then the main settings are changed and saved.
  await page.getByLabel("Calendar name").fill("Strategy call (45 min)");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Saved" }).first()).toBeVisible();
  await expect(page.getByLabel("Calendar name")).toHaveValue("Strategy call (45 min)");

  // The Booking messages edit is still there, unsaved, and saves on its own.
  await expect(confirmation).toBeChecked({ checked: !wasOn });
  await messages.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Booking messages saved.")).toBeVisible();

  // Saving Booking messages left the main card alone too; after a reload both changes are there.
  await expect(page.getByLabel("Calendar name")).toHaveValue("Strategy call (45 min)");
  await page.reload();
  await expect(page.getByLabel("Calendar name")).toHaveValue("Strategy call (45 min)");
  await expect(messagesCard().getByRole("checkbox", { name: /Confirmation right after booking/ })).toBeChecked({ checked: !wasOn });
});
