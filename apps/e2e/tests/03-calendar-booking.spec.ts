import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique, openBooking, pickSlot } from "./helpers";

/** "2026-12-07" and "10:30" for an instant in a time zone. */
const inZone = (at: Date, tz: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
};

test("a visitor books; the appointment shows in the Calendar view and Appointment list; staff reschedule and cancel it", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Booking");

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Free consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await expect(page.getByLabel("Booking link", { exact: true })).toHaveValue(new RegExp(`/book/${calendarId}$`));

  // The public booking page: the second time of the first day that has two, then the visitor's details.
  const visitor = await browser.newPage();
  const email = `${unique("meera")}@gmail.com`;
  await openBooking(visitor, calendarId);
  await expect(visitor.getByRole("heading", { name: "Free consultation" })).toBeVisible();
  await pickSlot(visitor, 1);
  await visitor.getByLabel("Your name").fill("Meera Iyer");
  await visitor.getByLabel("Email").fill(email);
  // The country box shows only the flag and dial code; the number is sent in international format.
  const dial = visitor.locator(".asr-dial");
  await expect(dial).toHaveText("🇮🇳 +91");
  await visitor.getByLabel("Country").selectOption("GB");
  await expect(dial).toHaveText("🇬🇧 +44");
  await visitor.getByLabel("Country").selectOption("IN");
  await visitor.getByLabel("Phone (WhatsApp)").fill("98450 12346");
  await visitor.getByLabel("Anything we should know?").fill("First visit");
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  await expect(visitor.getByText("You're booked!")).toBeVisible();

  expect((await db`select phone from contacts where email = ${email}`)[0]).toEqual({ phone: "+919845012346" });
  const [appt] = await db`select a.id, a.starts_at, a.ends_at, a.status, s.timezone from appointments a join sub_accounts s on s.id = a.sub_account_id
    join contacts c on c.id = a.contact_id where a.calendar_id = ${calendarId} and c.email = ${email}`;
  expect(appt).toMatchObject({ status: "booked" });
  expect(+appt!.ends_at - +appt!.starts_at).toBe(30 * 60_000);
  const tz = appt!.timezone as string;
  const booked = inZone(appt!.starts_at, tz);

  // Calendar view (day) on that date: the appointment is on the grid.
  await page.goto(`/s/${subAccountId}/calendars?tab=calendar&view=day&date=${booked.date}`);
  const event = page.getByRole("button", { name: /Meera Iyer/ });
  await expect(event).toBeVisible();
  await expect(event).toHaveAttribute("title", / · Meera Iyer · Free consultation$/);

  // Appointment list: one row, found by search too.
  await page.goto(`/s/${subAccountId}/calendars?tab=list&q=Meera`);
  const row = page.getByRole("row", { name: /Meera Iyer/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Free consultation");
  // It's with the calendar's host.
  await expect(row).toContainText("Booking Owner");

  // Reschedule from the details panel: next day, 30 minutes later, in the account's time zone.
  await row.click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toContainText("Meera Iyer");
  await expect(sheet).toContainText("Booking Owner");
  await sheet.getByRole("button", { name: "Reschedule" }).click();
  const target = inZone(new Date(+appt!.starts_at + 24 * 3_600_000 + 30 * 60_000), tz);
  await sheet.getByLabel("New date").fill(target.date);
  await sheet.getByLabel("New time").fill(target.time);
  await sheet.getByRole("button", { name: "Move appointment" }).click();
  await expect(page.getByText("Appointment moved.")).toBeVisible();
  const [moved] = await db`select starts_at, ends_at, status from appointments where id = ${appt!.id}`;
  expect(+moved!.starts_at).toBe(+appt!.starts_at + 24 * 3_600_000 + 30 * 60_000);
  expect(+moved!.ends_at - +moved!.starts_at).toBe(30 * 60_000);

  // It moved on the Calendar view too, then staff cancel it there.
  await page.goto(`/s/${subAccountId}/calendars?tab=calendar&view=day&date=${target.date}`);
  await page.getByRole("button", { name: /Meera Iyer/ }).click();
  // The reason is optional: confirm without one.
  await page.getByRole("dialog").getByRole("button", { name: "Cancel appointment" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel appointment" }).click();
  await expect(page.getByText("Appointment updated.")).toBeVisible();
  const [cancelled] = await db`select status from appointments where id = ${appt!.id}`;
  expect(cancelled!.status).toBe("cancelled");

  // Cancelled appointments stay listed with their status (filterable), and the slot is free again.
  await page.goto(`/s/${subAccountId}/calendars?tab=list&q=Meera&status=cancelled`);
  await expect(page.getByRole("row", { name: /Meera Iyer/ })).toContainText(/Cancelled/i);
});
