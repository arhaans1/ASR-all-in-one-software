import { expect, test } from "@playwright/test";
import { db, newWorkspace, openBooking, pickSlot, unique } from "./helpers";

test("lengths to choose from: the visitor picks 1 hour on the booking page and books an hour", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Lengths");

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // Settings: 30 minutes (the calendar's length) or 60.
  await page.getByLabel("Other lengths visitors can pick").fill("60");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Calendar saved.")).toBeVisible();
  expect((await db`select duration_options from calendars where id = ${calendarId}`)[0]).toEqual({ duration_options: [60] });

  const visitor = await browser.newPage();
  await openBooking(visitor, calendarId);
  const lengths = visitor.getByRole("group", { name: "How long?" });
  await expect(lengths.getByRole("button", { name: "30 min" })).toHaveAttribute("aria-pressed", "true");
  await lengths.getByRole("button", { name: "1 hour" }).click();
  await expect(lengths.getByRole("button", { name: "1 hour" })).toHaveAttribute("aria-pressed", "true");

  await pickSlot(visitor, 0);
  const email = `${unique("ravi")}@gmail.com`;
  await visitor.getByLabel("Your name").fill("Ravi Menon");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  await expect(visitor.getByText("You're booked!")).toBeVisible();

  const [appt] = await db`select a.starts_at, a.ends_at from appointments a join contacts c on c.id = a.contact_id where a.calendar_id = ${calendarId} and c.email = ${email}`;
  expect(+appt!.ends_at - +appt!.starts_at).toBe(60 * 60_000);
});
