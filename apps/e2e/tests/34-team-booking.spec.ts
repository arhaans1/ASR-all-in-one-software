import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

const ist = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

test("calendars (staff): book an appointment for a contact from Calendars and from the contact's page; clashes are refused", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Desk");
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  const email = `${unique("kiran")}@gmail.com`;
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("First name").fill("Kiran");
  await add.getByLabel("Email").fill(email);
  await add.getByRole("button", { name: "Add contact" }).click();
  await expect(add).toBeHidden();
  const contact = await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");

  // From Calendars: 8:30 pm IST in three days (after the booking page's hours, which don't apply to the team).
  const day = ist(new Date(Date.now() + 3 * 86_400_000)).slice(0, 10);
  await page.goto(`/s/${subAccountId}/calendars?tab=list&range=upcoming`);
  await page.getByRole("button", { name: "Book appointment" }).click();
  const book = page.getByRole("dialog");
  await expect(book.getByLabel("Calendar")).toHaveValue(calendarId);
  await book.getByLabel("Contact").selectOption(contact.id);
  await book.getByLabel("Date").fill(day);
  await book.getByLabel("Time").fill("20:30");
  await book.getByLabel("Notes").fill("Prefers evenings.");
  await book.getByRole("button", { name: "Book", exact: true }).click();
  await expect(book).toBeHidden();
  const [first] = await db`select id, starts_at, ends_at, source, status, notes, reminders_sent from appointments where calendar_id = ${calendarId}`;
  expect(first).toMatchObject({ source: "team", status: "booked", notes: "Prefers evenings.", reminders_sent: [] });
  expect(ist(first!.starts_at)).toBe(`${day}, 20:30`);
  expect(first!.ends_at.getTime() - first!.starts_at.getTime()).toBe(30 * 60_000);
  await expect(page.getByRole("row").filter({ hasText: "Kiran" })).toHaveCount(1);

  // The same time again clashes.
  await page.getByRole("button", { name: "Book appointment" }).click();
  await book.getByLabel("Contact").selectOption(contact.id);
  await book.getByLabel("Date").fill(day);
  await book.getByLabel("Time").fill("20:45");
  await book.getByRole("button", { name: "Book", exact: true }).click();
  await expect(book.getByText("That time clashes with another booking on this calendar.")).toBeVisible();
  await book.getByRole("button", { name: "Cancel" }).click();

  // From the contact's page, without the confirmation message; the booking and the team's note show there.
  await page.goto(`/s/${subAccountId}/contacts/${contact.id}`);
  await expect(page.getByRole("heading", { name: "Appointments" })).toBeVisible();
  await page.getByRole("button", { name: "Book appointment" }).click();
  await book.getByLabel("Date").fill(day);
  await book.getByLabel("Time").fill("21:00");
  await book.getByLabel("Send them the booking confirmation").uncheck();
  await book.getByRole("button", { name: "Book", exact: true }).click();
  await expect(book).toBeHidden();
  const rows = await db`select starts_at, reminders_sent from appointments where contact_id = ${contact.id} order by starts_at`;
  expect(rows.map((r) => [ist(r.starts_at).slice(-5), r.reminders_sent])).toEqual([
    ["20:30", []],
    ["21:00", ["confirmation"]],
  ]);
  await page.reload();
  await expect(page.getByText(/Booked "Consultation" for .* by the team\./).first()).toBeVisible();
});
