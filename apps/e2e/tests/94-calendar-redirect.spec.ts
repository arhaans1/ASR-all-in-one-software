import { expect, test } from "@playwright/test";
import { db, newWorkspace, openBooking, unique } from "./helpers";

test("page after booking: a free booking goes to the calendar's page instead of the confirmation", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Redirect");

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Strategy call");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // Only full https links are accepted.
  const field = page.getByLabel("Page after booking");
  await field.fill("http://coach.example.test/thank-you");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("The page after booking must be a full https:// link")).toBeVisible();
  await field.fill("https://coach.example.test/thank-you?from=call");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Calendar saved.")).toBeVisible();
  const [saved] = await db`select redirect_url from calendars where id = ${calendarId}`;
  expect(saved!.redirect_url).toBe("https://coach.example.test/thank-you?from=call");

  // The visitor books and lands on that page (served here by the test).
  const visitor = await browser.newPage();
  await visitor.route("https://coach.example.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>Thank you</title><h1>Thanks for booking</h1>" }));
  const email = `${unique("asha")}@gmail.com`;
  await openBooking(visitor, calendarId);
  await visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).first().click();
  await visitor.getByLabel("Your name").fill("Asha Rao");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  // The booked time rides along for the "Your booking" card (docs/CALENDARS.md).
  await visitor.waitForURL(/^https:\/\/coach\.example\.test\/thank-you\?from=call&asr_booked=\d+-\d+&asr_bkn=Strategy\+call$/);
  await expect(visitor.getByRole("heading", { name: "Thanks for booking" })).toBeVisible();
  const [appt] = await db`select a.status from appointments a join contacts c on c.id = a.contact_id where a.calendar_id = ${calendarId} and c.email = ${email}`;
  expect(appt!.status).toBe("booked");

  // Emptied, the confirmation shows again.
  await field.fill("");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Calendar saved.")).toBeVisible();
  const next = await browser.newPage();
  await openBooking(next, calendarId);
  await next.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).first().click();
  await next.getByLabel("Your name").fill("Ravi Kumar");
  await next.getByLabel("Email").fill(`${unique("ravi")}@gmail.com`);
  await next.getByRole("button", { name: "Confirm booking" }).click();
  await expect(next.getByText("You're booked!")).toBeVisible();
});
