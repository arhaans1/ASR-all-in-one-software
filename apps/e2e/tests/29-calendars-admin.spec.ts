import { expect, test } from "@playwright/test";
import { db, newWorkspace, openBooking, unique } from "./helpers";

const ist = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

test("calendars (staff): see a booking in the list and calendar, move it, mark it completed, export; days off and pausing close the booking page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Clinic");
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // A visitor books the first time offered.
  const visitor = await browser.newPage();
  await openBooking(visitor, calendarId);
  await visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).first().click();
  const name = `Ritu ${unique("v").slice(-5)}`;
  await visitor.getByLabel("Your name").fill(name);
  await visitor.getByLabel("Email").fill(`${unique("ritu")}@gmail.com`);
  await visitor.getByLabel("Phone (WhatsApp)").fill("98450 77777");
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  await expect(visitor.getByText("You're booked!")).toBeVisible();
  const [booked] = await db`select id, starts_at, ends_at from appointments where calendar_id = ${calendarId}`;
  const day = ist(booked!.starts_at).slice(0, 10);

  // Staff: the appointment list, filtered by search, opens the appointment.
  await page.goto(`/s/${subAccountId}/calendars?tab=list&range=upcoming`);
  await page.getByLabel("Search by contact").fill(name);
  await page.getByLabel("Search by contact").press("Enter");
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await row.click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Consultation").first()).toBeVisible();

  // Move it to 4:30 pm the same day (account time zone).
  await sheet.getByRole("button", { name: "Reschedule" }).click();
  await sheet.getByLabel("New date").fill(day);
  await sheet.getByLabel("New time").fill("16:30");
  await sheet.getByRole("button", { name: "Move appointment" }).click();
  await expect.poll(async () => ist((await db`select starts_at from appointments where id = ${booked!.id}`)[0]!.starts_at)).toBe(`${day}, 16:30`);
  const [moved] = await db`select starts_at, ends_at from appointments where id = ${booked!.id}`;
  expect(moved!.ends_at.getTime() - moved!.starts_at.getTime()).toBe(booked!.ends_at.getTime() - booked!.starts_at.getTime());

  // The visitor's page no longer offers 4:30 pm IST that day (shown in their own zone, UTC here: 11:00 am).
  await openBooking(visitor, calendarId);
  await expect(visitor.getByRole("button", { name: "11:00 am", exact: true })).toHaveCount(0);

  // Mark it completed; the list's status filter finds it there.
  await page.reload();
  await page.getByRole("row").filter({ hasText: name }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Mark completed" }).click();
  await expect.poll(async () => (await db`select status from appointments where id = ${booked!.id}`)[0]!.status).toBe("completed");
  await page.goto(`/s/${subAccountId}/calendars?tab=list&range=upcoming&status=completed`);
  await expect(page.getByRole("row").filter({ hasText: name })).toHaveCount(1);

  // Export: the CSV has the appointment.
  const csv = await page.request.get(`/s/${subAccountId}/calendars/export?range=upcoming`);
  expect(csv.headers()["content-type"]).toContain("text/csv");
  const text = await csv.text();
  expect(text).toContain(name);
  expect(text).toContain("Consultation");

  // The calendar view shows it in its week.
  await page.goto(`/s/${subAccountId}/calendars?tab=calendar&view=week&date=${day}`);
  await expect(page.getByText(name).first()).toBeVisible();

  // A day off: that day disappears from the booking page.
  await page.goto(`/s/${subAccountId}/calendars/${calendarId}`);
  // Filled again until the page has hydrated and the date counts. Cleared first: filling in the same value again
  // doesn't count as a change, so a value typed before hydration would never enable the button.
  const addDayOff = page.getByRole("button", { name: "Add", exact: true });
  await expect(async () => {
    await page.getByLabel("Add a day off").fill("");
    await page.getByLabel("Add a day off").fill(day);
    await expect(addDayOff).toBeEnabled({ timeout: 1000 });
  }).toPass();
  await addDayOff.click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(async () => (await db`select blocked_dates from calendars where id = ${calendarId}`)[0]!.blocked_dates).toContain(day);
  await openBooking(visitor, calendarId);
  const label = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
  await expect(visitor.getByRole("button", { name: label, exact: true })).toHaveCount(0);

  // Paused: the booking page says so.
  await page.getByRole("button", { name: "Pause bookings" }).click();
  await expect(page.getByText("Paused", { exact: true })).toBeVisible();
  await visitor.goto(`/book/${calendarId}`);
  await expect(visitor.getByText("This calendar isn't taking bookings right now.")).toBeVisible();
});
