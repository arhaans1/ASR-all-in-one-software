import { expect, test } from "@playwright/test";
import { db, newWorkspace, openBooking, pickSlot, unique } from "./helpers";

/** "2026-12-07" for an instant in a time zone, and minutes since that day's midnight. */
const inZone = (at: Date, tz: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
};

test("the team drags a booking to another time (day view) and another day (month view) and confirms each move", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Drag");
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Strategy call");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // A visitor books the first time of the first open day.
  const visitor = await browser.newPage();
  const email = `${unique("ravi")}@gmail.com`;
  await openBooking(visitor, calendarId);
  await pickSlot(visitor, 0);
  await visitor.getByLabel("Your name").fill("Ravi Menon");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByLabel("Phone (WhatsApp)").fill("98450 12347");
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  await expect(visitor.getByText("You're booked!")).toBeVisible();
  await visitor.close();

  const [appt] = await db`select a.id, a.starts_at, a.ends_at, s.timezone from appointments a join sub_accounts s on s.id = a.sub_account_id
    join contacts c on c.id = a.contact_id where a.calendar_id = ${calendarId} and c.email = ${email}`;
  const tz = appt!.timezone as string;
  const at = inZone(appt!.starts_at, tz);

  // Day view: drag it two hours later (48 px an hour), picked up 4 px into the booking.
  await page.goto(`/s/${subAccountId}/calendars?tab=calendar&view=day&date=${at.date}`);
  const event = page.getByRole("button", { name: /Ravi Menon/ });
  await expect(event).toHaveAttribute("draggable", "true");
  const column = page.locator(`[data-day="${at.date}"]`);
  await event.dragTo(column, { sourcePosition: { x: 10, y: 4 }, targetPosition: { x: 20, y: ((at.minute + 120) / 60) * 48 + 4 } });

  // Nothing moves until the move is confirmed.
  const dialog = page.getByRole("dialog", { name: "Move this booking?" });
  await expect(dialog).toContainText("Ravi Menon · Strategy call");
  await expect(dialog).toContainText("They get the rescheduled message");
  expect(+(await db`select starts_at from appointments where id = ${appt!.id}`)[0]!.starts_at).toBe(+appt!.starts_at);
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByText("Appointment moved.")).toBeVisible();

  const [moved] = await db`select starts_at, ends_at, status from appointments where id = ${appt!.id}`;
  expect(+moved!.starts_at).toBe(+appt!.starts_at + 2 * 3_600_000);
  expect(+moved!.ends_at - +moved!.starts_at).toBe(+appt!.ends_at - +appt!.starts_at);
  expect(moved!.status).toBe("booked");

  // Month view: drop it on the next day shown (or the day before at the end of the grid); the time stays. Tall enough
  // for all six rows: a booking in the last rows (e.g. the 21st) otherwise drops below the 720 px window, and nothing moves.
  await page.setViewportSize({ width: 1280, height: 1200 });
  await page.goto(`/s/${subAccountId}/calendars?tab=calendar&view=month&date=${at.date}`);
  const shift = (days: number) => new Date(Date.parse(`${at.date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const target = (await page.locator(`[data-day="${shift(1)}"]`).count()) ? shift(1) : shift(-1);
  const chip = page.locator(`[data-day="${at.date}"]`).getByRole("button", { name: /Ravi Menon/ });
  await expect(chip).toHaveAttribute("draggable", "true");
  // Late in a month the booking's row runs past the bottom of the window, and a drag that has to scroll on the way drops
  // nowhere: bring the row into view first.
  await page.locator(`[data-day="${target}"]`).scrollIntoViewIfNeeded();
  await chip.dragTo(page.locator(`[data-day="${target}"]`));
  await expect(dialog).toContainText("Ravi Menon · Strategy call");
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByText("Appointment moved.").first()).toBeVisible();
  await expect
    .poll(async () => +(await db`select starts_at from appointments where id = ${appt!.id}`)[0]!.starts_at)
    .toBe(+moved!.starts_at + (target > at.date ? 1 : -1) * 86_400_000);
});
