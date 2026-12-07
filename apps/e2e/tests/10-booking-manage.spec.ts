import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, unique, openBooking } from "./helpers";

/**
 * Picks a day chip: the given one, or the second listed. Today (the first chip) can have only a slot or two left late in
 * the day, and another day can show the same times, which made this test fail depending on the hour it ran.
 */
async function pickDay(p: Page, label?: string): Promise<string> {
  const chips = p.locator("button[aria-pressed]");
  const chip = label ? chips.filter({ hasText: label }).first() : chips.nth(1);
  const text = (await chip.textContent())!.trim();
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  return text;
}

test("booking: an existing contact books (no duplicate), reschedules and cancels from their link; a taken slot can't be booked twice", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Manage");
  const email = `${unique("asha")}@gmail.com`;

  // Asha is already a contact (saved as +919845055555).
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Asha");
  await dialog.getByLabel("Phone").fill("98450 55555");
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Check-up");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // She books with her email and the number typed differently: matched to her contact by phone.
  const visitor = await browser.newPage();
  await openBooking(visitor, calendarId);
  const bookedDay = await pickDay(visitor);
  const slots = visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ });
  const firstSlot = (await slots.nth(0).textContent())!.trim();
  await slots.nth(0).click();
  await visitor.getByLabel("Your name").fill("Asha Rao");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByLabel("Phone (WhatsApp)").fill("098450 55555");
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  await expect(visitor.getByText("You're booked!")).toBeVisible();
  const people = await db`select id, email, phone from contacts where sub_account_id = ${subAccountId}`;
  expect(people).toHaveLength(1);
  expect(people[0]).toMatchObject({ phone: "+919845055555", email });
  const [appt] = await db`select id, starts_at from appointments where calendar_id = ${calendarId}`;

  // Someone else tries the same time from a page opened before her booking: refused, nothing created.
  const late = await browser.newPage();
  await openBooking(late, calendarId);
  await pickDay(late, bookedDay);
  await expect(late.getByRole("button", { name: firstSlot, exact: true })).toHaveCount(0);
  const res = await late.request.post(`/api/book/${calendarId}`, {
    data: { startsAt: new Date(appt!.starts_at).toISOString(), name: "Late Comer", email: `${unique("late")}@gmail.com`, phone: "98450 66666", notes: "" },
  });
  expect(res.ok()).toBe(false);
  expect((await db`select count(*)::int as n from appointments where calendar_id = ${calendarId} and status = 'booked'`)[0]!.n).toBe(1);

  // Her link: reschedule to another time, then cancel.
  await visitor.getByRole("link", { name: /Reschedule or cancel/ }).click();
  await expect(visitor.getByRole("heading", { name: "Your booking" })).toBeVisible();
  await visitor.getByRole("button", { name: "Reschedule" }).click();
  await pickDay(visitor, bookedDay);
  await visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).nth(2).click();
  await visitor.getByRole("button", { name: /Confirm|Reschedule|Move/ }).last().click();
  await expect.poll(async () => +(await db`select starts_at from appointments where id = ${appt!.id}`)[0]!.starts_at).not.toBe(+appt!.starts_at);
  expect((await db`select status from appointments where id = ${appt!.id}`)[0]!.status).toBe("booked");

  await visitor.reload();
  await visitor.getByRole("button", { name: "Cancel booking" }).click();
  await visitor.getByRole("button", { name: "Yes, cancel it" }).click();
  await expect(visitor.getByText("This booking is cancelled.")).toBeVisible();
  expect((await db`select status from appointments where id = ${appt!.id}`)[0]!.status).toBe("cancelled");
});
