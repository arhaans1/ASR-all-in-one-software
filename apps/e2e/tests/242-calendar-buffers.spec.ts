import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("calendar gaps: set a gap before and a gap after each appointment in Settings", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Gaps");

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // A new calendar has no gap before set, so it shows the gap after (0).
  const before = page.getByLabel(/Gap before each appointment/);
  const after = page.getByLabel(/Gap after each appointment/);
  await expect(before).toHaveValue("0");
  await expect(after).toHaveValue("0");

  await before.fill("15");
  await after.fill("30");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Calendar saved.")).toBeVisible();
  expect((await db`select buffer_before_minutes, buffer_minutes from calendars where id = ${calendarId}`)[0]).toEqual({ buffer_before_minutes: 15, buffer_minutes: 30 });

  await page.reload();
  await expect(page.getByLabel(/Gap before each appointment/)).toHaveValue("15");
  await expect(page.getByLabel(/Gap after each appointment/)).toHaveValue("30");
});
