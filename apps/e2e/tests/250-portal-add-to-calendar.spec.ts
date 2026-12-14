import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// Add to calendar (docs/COMMUNITY.md "Add to calendar"): each portal event has one button with a small menu (Google
// Calendar, Apple Calendar, Outlook, and the Outlook app or another calendar) instead of a Google link and a ".ics"
// download; nothing says ".ics"; it fits a 375px phone.
test("portal events have one Add to calendar menu: Google, Apple, Outlook and a download, with no .ics wording", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "AddCal");
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Clay basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const email = `${unique("anu")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Anu Menon");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();
  const [event] = await db<{ id: string }[]>`
    insert into community_events (agency_id, sub_account_id, community_id, title, description, starts_at, duration_minutes, location)
    select c.agency_id, c.sub_account_id, c.id, 'Live glaze Q&A', 'Bring your questions.', now() + interval '3 days', 60, 'https://meet.example.com/glaze'
    from communities c where c.sub_account_id = ${subAccountId} and c.kind = 'general' returning id`;

  const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  const member = await phone.newPage();
  await studentSignIn(member, subAccountId, email);
  await member.goto(`/learn/${subAccountId}/calendar`);
  const card = member.locator(`#event-${event!.id}`);
  await expect(card).toContainText("Live glaze Q&A");

  // One button; the old Google link and ".ics" download are gone, and nothing says ".ics".
  await expect(card.getByRole("link", { name: "Add to Google Calendar" })).toHaveCount(0);
  await expect(card.getByText(".ics")).toHaveCount(0);
  const button = card.getByRole("button", { name: "Add to calendar" });
  await expect(button).toBeVisible();
  await button.click();
  const menu = member.getByRole("menu");
  await expect(menu).toBeVisible();
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveText(["Google Calendar", "Apple Calendar", "Outlook", "Outlook app or another calendar"]);
  await expect(menu).not.toContainText(".ics");

  // Where each goes.
  const google = new URL((await items.nth(0).getAttribute("href"))!);
  expect(google.origin + google.pathname).toBe("https://calendar.google.com/calendar/render");
  expect(google.searchParams.get("text")).toBe("Live glaze Q&A");
  expect(google.searchParams.get("location")).toBe("https://meet.example.com/glaze");
  const outlook = new URL((await items.nth(2).getAttribute("href"))!);
  expect(outlook.origin + outlook.pathname).toBe("https://outlook.live.com/calendar/0/action/compose");
  expect(outlook.searchParams.get("subject")).toBe("Live glaze Q&A");
  expect(outlook.searchParams.get("rru")).toBe("addevent");
  expect(await items.nth(0).getAttribute("target")).toBe("_blank");
  expect(await items.nth(2).getAttribute("target")).toBe("_blank");
  // Apple Calendar: the event file inline (so iPhone opens the Add Event sheet); the last item downloads it.
  const apple = (await items.nth(1).getAttribute("href"))!;
  expect(apple).toBe(`/learn/${subAccountId}/calendar/${event!.id}/ics`);
  const inline = await member.request.get(apple);
  expect(inline.status()).toBe(200);
  expect(inline.headers()["content-type"]).toContain("text/calendar");
  expect(inline.headers()["content-disposition"]).toMatch(/^inline;/);
  const ics = await inline.text();
  expect(ics).toContain("BEGIN:VEVENT");
  expect(ics).toContain("SUMMARY:Live glaze Q&A");
  expect(await items.nth(3).getAttribute("href")).toBe(`${apple}?download=1`);
  const file = await member.request.get(`${apple}?download=1`);
  expect(file.headers()["content-disposition"]).toMatch(/^attachment;/);

  // The menu fits the phone, closes with Escape, and the page doesn't scroll sideways.
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  await member.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  expect(await member.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // Someone signed out can't get the file.
  const signedOut = await (await browser.newContext()).request.get(apple);
  expect(signedOut.status()).toBe(404);
  await phone.close();
});
