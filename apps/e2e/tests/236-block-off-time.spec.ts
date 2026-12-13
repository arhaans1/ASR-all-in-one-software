import { expect, test } from "@playwright/test";
import { db, newWorkspace, openBooking } from "./helpers";

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

test("block off time: the host blocks their day off and the booking page stops offering it", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Blocks");

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // The visitor's first open day ("Fri, 12 Dec"), with the year from the month shown.
  const visitor = await browser.newPage();
  await openBooking(visitor, calendarId);
  const days = visitor.getByRole("group", { name: "Days" }).getByRole("button");
  await expect(days.first()).toBeVisible();
  const firstDay = (await days.first().getAttribute("aria-label"))!;
  const year = /\d{4}/.exec((await visitor.getByText(/^[A-Z][a-z]+ \d{4}$/).first().textContent())!)![0];
  const first = new Date(`${firstDay.replace(/^\w+,\s*/, "")} ${year}`);
  expect(Number.isNaN(+first)).toBe(false);

  // The host blocks their own time, all day from the day before to the day after (whatever the time zones).
  await page.goto(`/s/${subAccountId}/calendars`);
  await page.getByRole("button", { name: "Block off time" }).click();
  const dialog = page.getByRole("dialog", { name: "Block off time" });
  await expect(dialog.getByLabel("Team member", { exact: true })).toHaveValue(/[0-9a-f-]{36}/);
  await expect(dialog.getByLabel("Team member", { exact: true }).locator("option:checked")).toHaveText(/\(you\)$/);
  await dialog.getByLabel("All day").check();
  await dialog.getByLabel("Title").fill("Day off");
  await dialog.getByLabel("First day").fill(ymd(new Date(+first - 86_400_000)));
  await dialog.getByLabel("Last day").fill(ymd(new Date(+first + 86_400_000)));
  await dialog.getByRole("button", { name: "Block time" }).click();
  await expect(page.getByText("Time blocked off. Booking pages leave it out.")).toBeVisible();
  const [row] = await db`select calendar_id, user_id, title, ends_at - starts_at as span from calendar_blocks where sub_account_id = ${subAccountId}`;
  expect(row).toMatchObject({ calendar_id: null, title: "Day off" });
  expect(row!.user_id).toBeTruthy();

  // The booking page no longer offers that day; other days are still open.
  await openBooking(visitor, calendarId);
  await expect(days.first()).toBeVisible();
  await expect(visitor.getByRole("group", { name: "Days" }).getByRole("button", { name: firstDay, exact: true })).toHaveCount(0);
});
