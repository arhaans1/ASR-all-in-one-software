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

test("calendar settings fit a phone: no sideways scroll at 360px", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Phone");
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);

  // 360px is a small Android phone, and what a 390px desktop window leaves beside its scrollbar.
  await page.setViewportSize({ width: 360, height: 800 });
  await page.reload();
  const photo = page.getByLabel("Host photo link");
  await photo.fill("https://example.com/a/very/long/path/to/the/host/photo/that/keeps/going/and/going.png");
  await expect(page.getByLabel("Monday from")).toBeVisible();
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(widths.scroll).toBeLessThanOrEqual(widths.client);
  expect((await photo.boundingBox())!.width).toBeGreaterThan(150);
});
