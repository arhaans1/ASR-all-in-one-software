import { expect, test, type Page } from "@playwright/test";
import { APP_URL, PAGES_APP_URL } from "../servers/env";
import { db, newWorkspace, unique } from "./helpers";

/** A website (HTML) page from Pages → New HTML page, published. */
async function htmlPage(page: Page, subAccountId: string, title: string, slug: string, html: string) {
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New HTML page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Page name").fill(title);
  await dialog.getByLabel("Web address (optional)").fill(slug);
  await dialog.getByLabel("HTML").fill(html);
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Your page is live.")).toBeVisible();
}

// On the app as it is without a pages host, and with one (docs/FUNNELS.md "The pages host": the page is in the shell's frame).
for (const { where, origin, framed } of [
  { where: "in the opaque sandbox", origin: APP_URL, framed: false },
  { where: "on the pages host", origin: PAGES_APP_URL, framed: true },
]) test(`custom pages ${where}: a form made from the page's HTML, the visitor's name on the next page, booking from your own design`, async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "CustomPages");

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Strategy call");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // The open-times API the booking script reads (public, any origin).
  const slots = await page.request.get(`/api/book/${calendarId}/slots?tz=Asia/Kolkata&days=14`);
  expect(slots.headers()["access-control-allow-origin"]).toBe("*");
  const open = (await slots.json()) as { calendar: { name: string; questions: unknown[] }; timeZone: string; days: { date: string; times: string[] }[] };
  expect(open).toMatchObject({ calendar: { name: "Strategy call", questions: [] }, timeZone: "Asia/Kolkata" });
  expect(open.days.some((d) => d.times.length > 0)).toBe(true);

  // The booking page: the visitor's name from the contact link; the details hidden once they're known.
  await htmlPage(
    page,
    subAccountId,
    "Book a call",
    "book-call",
    `<!doctype html><html><head><title>Book</title></head><body>
<h1>Hi <span data-asr-contact="first_name">there</span>, pick a time</h1>
<form data-asr-booking="${calendarId}">
  <div data-asr-slots></div>
  <div data-asr-hide-if-known><input name="name" aria-label="Your name" required><input name="email" type="email" aria-label="Your email" required></div>
  <div data-asr-error=""></div>
  <button type="submit">Book my call</button>
  <div data-asr-success hidden>Booked, see you then!</div>
</form></body></html>`,
  );

  // The application page: data-asr-form="auto" makes the form from the inputs when the page is saved.
  await htmlPage(
    page,
    subAccountId,
    "Apply",
    "apply",
    `<!doctype html><html><head><title>Apply</title></head><body>
<form data-asr-form="auto" data-asr-form-name="Strategy call application">
  <input name="name" aria-label="Your name" required>
  <input name="email" type="email" aria-label="Your email" required>
  <select name="budget" aria-label="Budget" required><option value="">Budget</option><option>Under 1L</option><option>1L+</option></select>
  <button type="submit">Apply</button>
</form></body></html>`,
  );
  const [form] = await db`select id, settings from forms where sub_account_id = ${subAccountId} and name = 'Strategy call application'`;
  expect(form).toBeTruthy();
  expect((form!.settings as { contactLink?: boolean }).contactLink).toBe(true);
  const [saved] = await db`select content from pages where sub_account_id = ${subAccountId} and slug = 'apply'`;
  expect(JSON.stringify(saved!.content)).toContain(`data-asr-form=\\"${form!.id}\\"`);
  expect((await db`select key from custom_field_definitions where sub_account_id = ${subAccountId} and key = 'budget'`).length).toBe(1);

  // Qualified applicants go on to the booking page.
  await page.goto(`/s/${subAccountId}/forms/${form!.id}`);
  await page.getByLabel("Or send them to a page").fill(`${origin}/p/${subAccountId}/book-call`);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();

  const visitor = await browser.newPage();
  const email = `${unique("kavya")}@gmail.com`;
  await visitor.goto(`${origin}/p/${subAccountId}/apply`);
  const shown = framed ? visitor.frameLocator("#asr-page") : visitor;
  await shown.getByLabel("Your name").fill("Kavya Rao");
  await shown.getByLabel("Your email").fill(email);
  await shown.getByLabel("Budget").selectOption("1L+");
  await shown.getByRole("button", { name: "Apply" }).click();

  // The next page knows them (a signed link, never their details) and doesn't ask again.
  await visitor.waitForURL(new RegExp(`/p/${subAccountId}/book-call\\?asr_c=`));
  await expect(shown.getByRole("heading", { name: "Hi Kavya, pick a time" })).toBeVisible();
  await expect(shown.getByLabel("Your email")).toBeHidden();
  const [contact] = await db`select id, first_name, custom_fields from contacts where sub_account_id = ${subAccountId} and email = ${email}`;
  expect(contact).toMatchObject({ first_name: "Kavya", custom_fields: { budget: "1L+" } });

  await shown.locator(".asr-time").first().click();
  await shown.getByRole("button", { name: "Book my call" }).click();
  await expect(shown.getByText("Booked, see you then!")).toBeVisible();
  const appts = await db`select status from appointments where calendar_id = ${calendarId} and contact_id = ${contact!.id}`;
  expect(appts).toEqual([{ status: "booked" }]);
  // One contact: the booking used the link instead of making a new one.
  expect((await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`).length).toBe(1);
});
