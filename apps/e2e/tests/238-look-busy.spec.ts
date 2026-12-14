import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, nextDay, openBooking } from "./helpers";

const times = (page: Page) => page.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ });

/** Opens the booking page and steps to the first day with at least 4 times; returns the steps taken and the count. */
async function busyDay(page: Page, calendarId: string, steps?: number) {
  await openBooking(page, calendarId);
  await expect(times(page).first()).toBeVisible();
  let n = 0;
  if (steps === undefined) {
    while ((await times(page).count()) < 4) {
      await nextDay(page);
      n++;
    }
  } else {
    for (; n < steps; n++) await nextDay(page);
  }
  return { steps: n, count: await times(page).count(), labels: await times(page).allTextContents() };
}

test("look busy: the booking page hides half of a day's times, the same ones on every visit", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Look busy");

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  const visitor = await browser.newPage();
  const before = await busyDay(visitor, calendarId);

  await page.getByLabel("Look busy").fill("50");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Calendar saved.")).toBeVisible();
  expect((await db`select look_busy_percent from calendars where id = ${calendarId}`)[0]).toEqual({ look_busy_percent: 50 });

  const after = await busyDay(visitor, calendarId, before.steps);
  expect(after.count).toBe(before.count - Math.min(Math.floor(before.count / 2), before.count - 1));
  expect(after.labels.every((l) => before.labels.includes(l))).toBe(true);
  // The same times again on the next visit.
  const again = await busyDay(visitor, calendarId, before.steps);
  expect(again.labels).toEqual(after.labels);
});
