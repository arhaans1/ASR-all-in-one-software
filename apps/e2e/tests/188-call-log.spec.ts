import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("call log, pinned notes and activity: log a call, pin a note to the top, see both in Activity, delete the call", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "CallLog");
  const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, phone) values (${agencyId}, ${subAccountId}, 'Priya', '+919800000188') returning id`;
  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);

  const calls = page.locator("[data-calls]");
  await expect(calls.getByText("No calls logged yet.")).toBeVisible();
  await calls.getByRole("button", { name: "Log a call" }).click();
  const dialog = page.getByRole("dialog", { name: "Log a call" });
  await dialog.getByLabel("Call", { exact: true }).selectOption("inbound");
  await dialog.getByLabel("How it went").selectOption("voicemail");
  await dialog.getByLabel("Minutes (optional)").fill("2");
  await dialog.getByLabel("Notes").fill("Asked about braces; call back Friday");
  await dialog.getByRole("button", { name: "Log call" }).click();
  await expect(page.getByText("Call logged.")).toBeVisible();
  const row = calls.locator('[data-call="voicemail"]');
  await expect(row).toContainText("Left a voicemail");
  await expect(row).toContainText("2 min");
  await expect(row).toContainText("Incoming");
  await expect(row).toContainText("Asked about braces; call back Friday");

  // A future time is refused.
  await calls.getByRole("button", { name: "Log a call" }).click();
  await dialog.getByLabel("When").fill("2099-01-01T10:00");
  await dialog.getByRole("button", { name: "Log call" }).click();
  await expect(dialog.getByText("A call can't be logged in the future.")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // Notes: the pinned one goes to the top.
  for (const body of ["Prefers WhatsApp", "Visited the clinic in May"]) {
    await page.getByLabel("New note").fill(body);
    await page.getByRole("button", { name: "Add note" }).click();
    await expect(page.locator("li[data-note]").first()).toContainText(body);
  }
  const first = page.locator("li[data-note]").filter({ hasText: "Prefers WhatsApp" });
  await first.getByRole("button", { name: "Pin this note" }).click();
  await expect(page.locator("li[data-note]").first()).toContainText("Prefers WhatsApp");
  await expect(page.locator('li[data-note="pinned"]')).toContainText("Pinned");
  await page.locator('li[data-note="pinned"]').getByRole("button", { name: "Unpin this note" }).click();
  await expect(page.locator('li[data-note="pinned"]')).toHaveCount(0);
  await expect(page.locator("li[data-note]").first()).toContainText("Visited the clinic in May");

  // Activity: everything in one list; the Calls chip shows only calls.
  const activity = page.locator("[data-activity]");
  await expect(activity.locator('[data-activity-item="call"]')).toContainText("Incoming call: Left a voicemail · 2 min");
  await expect(activity.locator('[data-activity-item="note"]')).toHaveCount(2);
  await activity.getByRole("link", { name: "Calls", exact: true }).click();
  await expect(activity.getByRole("link", { name: "Calls", exact: true })).toHaveAttribute("aria-current", "true");
  await expect(activity.locator('[data-activity-item="note"]')).toHaveCount(0);
  await expect(activity.locator('[data-activity-item="call"]')).toHaveCount(1);

  // Delete the call.
  await row.getByRole("button", { name: /Delete the call from/ }).click();
  await page.getByRole("dialog", { name: "Delete this call?" }).getByRole("button", { name: "Delete call" }).click();
  await expect(calls.getByText("No calls logged yet.")).toBeVisible();
});
