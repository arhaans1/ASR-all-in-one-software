import { expect, test } from "@playwright/test";
import { newWorkspace, openBooking, pickSlot, unique, zoneLabel } from "./helpers";

// The public booking page (docs/CALENDARS.md "Booking page"): the host set in the calendar's settings shows beside the
// details, the visitor's time zone is a searchable picker that the times follow, and the confirmation's Apple
// Calendar file names no product (white-label pages).
test("booking page: host photo and name, searchable time zone, neutral .ics", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Hosted");
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Strategy call");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // A photo link that isn't https is refused; an https one is kept.
  await page.getByLabel("Host on the booking page").fill("Dr. Priya Sharma");
  await page.getByLabel("Host photo link").fill("http://example.com/priya.jpg");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("The host's photo must be a full https:// link")).toBeVisible();
  await page.getByLabel("Host photo link").fill("https://example.com/priya.jpg");
  await page.getByRole("button", { name: "Save changes" }).click();
  // The settings button reads "Saved" again once the save is done (the team and notification cards have their own).
  await expect(page.getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);

  const visitor = await browser.newPage();
  await openBooking(visitor, calendarId);
  const host = visitor.locator('[data-bk="host"]');
  await expect(host.getByText("Your host")).toBeVisible();
  await expect(host.getByText("Dr. Priya Sharma")).toBeVisible();
  await expect(host.locator("img")).toHaveAttribute("src", "https://example.com/priya.jpg");
  // No logo: the business name shows in full beside its initial.
  await expect(visitor.getByText("Hosted Clinic", { exact: true })).toBeVisible();

  // The time zone: search, pick with Enter; the button and times follow it.
  const tz = await visitor.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const other = tz === "Asia/Tokyo" ? "Asia/Dubai" : "Asia/Tokyo";
  const firstTime = async () => (await visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).first().textContent())!.trim();
  const before = await firstTime();
  await visitor.getByRole("button", { name: `Time zone: ${zoneLabel(tz)}. Change` }).click();
  await visitor.getByLabel("Search time zones").fill(other.split("/")[1]!);
  await expect(visitor.getByRole("option", { name: new RegExp(zoneLabel(other).replace(/[()]/g, "\\$&")) })).toBeVisible();
  await visitor.getByLabel("Search time zones").press("Enter");
  await expect(visitor.getByRole("button", { name: `Time zone: ${zoneLabel(other)}. Change` })).toBeVisible();
  await expect.poll(firstTime).not.toBe(before);
  // Nothing matches: says so.
  await visitor.getByRole("button", { name: `Time zone: ${zoneLabel(other)}. Change` }).click();
  await visitor.getByLabel("Search time zones").fill("Atlantis");
  await expect(visitor.getByText("No time zone matches “Atlantis”.")).toBeVisible();
  await visitor.getByLabel("Search time zones").press("Escape");

  await pickSlot(visitor, 0);
  await visitor.getByLabel("Your name").fill("Kiran Das");
  await visitor.getByLabel("Email").fill(`${unique("kiran")}@gmail.com`);
  await visitor.getByLabel("Phone (WhatsApp)").fill("98450 77777");
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  await expect(visitor.getByText("You're booked!")).toBeVisible();
  await expect(visitor.getByText(`· ${zoneLabel(other)}`)).toBeVisible();
  const ics = decodeURIComponent((await visitor.getByRole("link", { name: "Download for Apple Calendar (.ics)" }).getAttribute("href"))!);
  expect(ics).toContain("PRODID:-//Calendar//Booking//EN");
  expect(ics).not.toContain("ASR");
});
