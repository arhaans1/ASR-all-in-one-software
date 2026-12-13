import { expect, test } from "@playwright/test";
import { db, newWorkspace, pickSlot, unique } from "./helpers";

// docs/FUNNELS.md "Pop-ups": a "Book a call" pop-up shows a booking calendar. Added in the editor's Pop-ups, opened by
// a button on the live page, and a visitor books in it.
test("pages: a Book a call pop-up shows a calendar, and a visitor books in it", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "CallPopup");
  const day = [{ start: "00:00", end: "23:59" }];
  const hours = { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day };
  const [cal] = await db<{ id: string }[]>`insert into calendars (agency_id, sub_account_id, name, weekly_hours) values (${agencyId}, ${subAccountId}, 'Strategy call', ${db.json(hours)}) returning id`;

  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const create = page.getByRole("dialog");
  await create.getByRole("radio", { name: "Start blank" }).click();
  await create.getByLabel("Page name").fill("Call");
  await create.getByLabel("Web address").fill("call-popup");
  await create.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "c1", type: "cta", heading: "Talk to us", subheading: null, ctaLabel: "Book my call", ctaHref: "" }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  // The editor's Pop-ups: "Book a call" with the calendar.
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Pop-ups" }).click();
  const dialog = page.getByRole("dialog", { name: "Pop-ups" });
  await dialog.getByLabel("Pop-up with a booking calendar").selectOption(cal!.id);
  await expect(dialog.locator("[data-popup-card]").first()).toContainText("Calendar: Strategy call");
  await expect(dialog.getByLabel("Booking calendar", { exact: true })).toHaveValue(cal!.id);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const [saved] = await db<{ popups: { id: string; calendarId: string; size: string }[] }[]>`select content -> 'popups' as popups from pages where id = ${pageId}`;
  expect(saved!.popups).toEqual([expect.objectContaining({ calendarId: cal!.id, size: "lg" })]);
  const popupId = saved!.popups[0]!.id;
  await db`update pages set content = jsonb_set(content, '{sections,0,ctaHref}', ${db.json(`#popup:${popupId}`)}::jsonb) where id = ${pageId}`;
  await page.reload();
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Your page is live.")).toBeVisible();

  // The live page: the button opens the calendar in a pop-up, and the visitor books.
  const visitor = await browser.newContext();
  const p = await visitor.newPage();
  await p.goto(`/p/${subAccountId}/call-popup`);
  await p.getByText("Book my call").click();
  const popup = p.getByRole("dialog", { name: "Strategy call" });
  await expect(popup).toBeVisible();
  await pickSlot(p, 0);
  const email = `${unique("call")}@gmail.com`;
  await popup.getByLabel("Your name").fill("Ravi Kumar");
  await popup.getByLabel("Email").fill(email);
  await popup.getByLabel("Phone (WhatsApp)").fill("98450 12347");
  await popup.getByRole("button", { name: "Confirm booking" }).click();
  await expect(popup.getByText("You're booked!")).toBeVisible();
  const [appt] = await db`select a.status from appointments a join contacts c on c.id = a.contact_id where a.calendar_id = ${cal!.id} and c.email = ${email}`;
  expect(appt).toMatchObject({ status: "booked" });
  await visitor.close();
});
