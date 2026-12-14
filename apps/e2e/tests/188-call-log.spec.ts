import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("call log, pinned notes and activity: log a call, pin a note to the top, see both in the timeline, delete the call", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "CallLog");
  const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, phone) values (${agencyId}, ${subAccountId}, 'Priya', '+919800000188') returning id`;
  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);

  // The composer's "Log call" tab; the timeline's Calls chip starts empty.
  const activity = page.locator("[data-activity]");
  await activity.getByRole("link", { name: /^Calls/ }).click();
  await expect(activity.getByText("No calls logged yet.")).toBeVisible();
  await activity.getByRole("link", { name: /^All/ }).click();
  const composer = page.getByTestId("composer");
  await composer.getByRole("tab", { name: "Log call" }).click();
  await composer.getByLabel("Call", { exact: true }).selectOption("inbound");
  await composer.getByLabel("How it went").selectOption("voicemail");
  await composer.getByLabel("Minutes (optional)").fill("2");
  await composer.getByLabel("Notes").fill("Asked about braces; call back Friday");
  await composer.getByRole("button", { name: "Log call" }).click();
  await expect(page.getByText("Call logged.")).toBeVisible();
  const row = activity.locator("[data-call]");
  await expect(row).toContainText("Incoming call: Left a voicemail · 2 min");
  await expect(row).toContainText("Asked about braces; call back Friday");

  // A future time is refused.
  await composer.getByLabel("When").fill("2099-01-01T10:00");
  await composer.getByRole("button", { name: "Log call" }).click();
  await expect(composer.getByText("A call can't be logged in the future.")).toBeVisible();

  // Notes: the pinned one shows in the amber card at the top.
  await composer.getByRole("tab", { name: "Note" }).click();
  for (const body of ["Prefers WhatsApp", "Visited the clinic in May"]) {
    await composer.getByLabel("New note").fill(body);
    await composer.getByRole("button", { name: "Add note" }).click();
    await expect(activity.locator('li[data-activity-item="note"]').first()).toContainText(body);
  }
  await activity.locator('li[data-activity-item="note"]').filter({ hasText: "Prefers WhatsApp" }).getByRole("button", { name: "Pin this note" }).click();
  await expect(activity.locator('li[data-note="pinned"]')).toContainText("Prefers WhatsApp");
  await expect(activity.locator('li[data-note="pinned"]')).toContainText("Pinned");
  await activity.locator('li[data-note="pinned"]').getByRole("button", { name: "Unpin this note" }).click();
  await expect(activity.locator('li[data-note="pinned"]')).toHaveCount(0);

  // The timeline: everything in one list; the Calls chip shows only calls.
  await expect(activity.locator('[data-activity-item="note"]')).toHaveCount(2);
  await activity.getByRole("link", { name: /^Calls/ }).click();
  await expect(activity.getByRole("link", { name: /^Calls/ })).toHaveAttribute("aria-current", "true");
  await expect(page).toHaveURL(/activity=call/);
  await expect(activity.locator('[data-activity-item="note"]')).toHaveCount(0);
  await expect(activity.locator('[data-activity-item="call"]')).toHaveCount(1);

  // Delete the call.
  await row.getByRole("button", { name: /Delete the call from/ }).click();
  await page.getByRole("dialog", { name: "Delete this call?" }).getByRole("button", { name: "Delete call" }).click();
  await expect(activity.getByText("No calls logged yet.")).toBeVisible();
});
