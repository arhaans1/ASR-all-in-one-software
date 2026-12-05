import { expect, test, type Browser, type Page } from "@playwright/test";
import { db, inviteTeammate, newWorkspace, openBooking, unique } from "./helpers";

async function bookAt(browser: Browser, calendarId: string, startsAt: string, name: string) {
  const v = await browser.newPage();
  const res = await v.request.post(`/api/book/${calendarId}`, { data: { startsAt, name, email: `${unique(name.toLowerCase())}@gmail.com`, phone: "", notes: "" } });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  await v.close();
  return { ok: res.ok(), error: body.error };
}

async function newCalendar(page: Page, subAccountId: string, name: string) {
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  return /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

async function addMember(page: Page, who: string) {
  const add = page.getByLabel("Add a team member");
  await add.selectOption((await add.locator("option", { hasText: who }).getAttribute("value"))!);
}

/** Books the first time the page offers, as a visitor; returns when it starts. */
async function bookFirst(browser: Browser, calendarId: string, name: string) {
  const visitor = await browser.newPage();
  await openBooking(visitor, calendarId);
  await visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).first().click();
  await visitor.getByLabel("Your name").fill(name);
  await visitor.getByLabel("Email").fill(`${unique(name.split(" ")[0]!.toLowerCase())}@gmail.com`);
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  await expect(visitor.getByText("You're booked!")).toBeVisible();
  await visitor.close();
  const [row] = await db`select starts_at, assigned_user_id from appointments where calendar_id = ${calendarId} order by created_at desc limit 1`;
  return { at: new Date(row!.starts_at).toISOString(), assigned: row!.assigned_user_id as string | null };
}

test("collective calendar: a time is offered only when the whole team is free, and a booking blocks each of them elsewhere", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Collective");
  await inviteTeammate(page, browser, subAccountId, "Arjun Rao");

  // Collective needs two people.
  const collectiveId = await newCalendar(page, subAccountId, "Treatment planning");
  await page.getByRole("radio", { name: /Collective/ }).check();
  await addMember(page, "Collective Owner");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/at least two team members/)).toBeVisible();
  await addMember(page, "Arjun Rao");
  await expect(page.getByText("Collective · 2")).toBeVisible();
  await expect(page.getByLabel("Who gets the next booking")).toHaveCount(0); // round robin's settings don't apply
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await db`select kind from calendars where id = ${collectiveId}`)[0]!.kind).toBe("collective");

  // A round robin calendar that only Arjun takes.
  const robinId = await newCalendar(page, subAccountId, "Free consultation");
  await page.getByRole("radio", { name: /Round robin/ }).check();
  await addMember(page, "Arjun Rao");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await db`select kind from calendars where id = ${robinId}`)[0]!.kind).toBe("round_robin");

  // A visitor books the team meeting: it's with everyone (no one person assigned), and the time is gone.
  const first = await bookFirst(browser, collectiveId, "Meera Iyer");
  expect(first.assigned).toBeNull();
  expect(await bookAt(browser, collectiveId, first.at, "Second")).toMatchObject({ ok: false, error: expect.stringMatching(/isn't available|just booked/) });

  // Arjun is in that meeting, so his round robin calendar doesn't offer the time: its first time is a later one.
  expect(await bookAt(browser, robinId, first.at, "Clash")).toMatchObject({ ok: false });
  const consult = await bookFirst(browser, robinId, "Kiran Shah");
  expect(new Date(consult.at).getTime()).toBeGreaterThan(new Date(first.at).getTime());

  // And now he's busy then, the team meeting can't be booked at that time either.
  const blocked = await bookAt(browser, collectiveId, consult.at, "Blocked");
  expect(blocked).toMatchObject({ ok: false, error: expect.stringMatching(/isn't available/) });
  expect((await db`select count(*)::int n from appointments where calendar_id = ${collectiveId}`)[0]!.n).toBe(1);
});
