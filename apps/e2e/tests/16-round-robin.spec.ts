import { expect, test, type Browser } from "@playwright/test";
import { db, newWorkspace, signUp, unique, openBooking, uniquePhone } from "./helpers";

async function bookAt(browser: Browser, calendarId: string, startsAt: string, name: string) {
  const v = await browser.newPage();
  const res = await v.request.post(`/api/book/${calendarId}`, { data: { startsAt, name, email: `${unique(name.toLowerCase())}@gmail.com`, phone: "", notes: "" } });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  await v.close();
  return { ok: res.ok(), error: body.error };
}

test("round robin: two visitors at the same time go to different team members; a third is refused", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Robin");

  // A second person on the client's team (Calendars access).
  const staffEmail = `${unique("arjun")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email").fill(staffEmail);
  await dialog.getByLabel("Phone number").fill(uniquePhone());
  await dialog.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await dialog.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const path = new URL((await linkIn())!).pathname;
  const ctx = await browser.newContext();
  const staff = await ctx.newPage();
  await signUp(staff, "Arjun Rao", staffEmail);
  await staff.goto(path);
  await staff.getByRole("button", { name: "Accept invitation" }).click();
  await staff.waitForURL(new RegExp(`/s/${subAccountId}`));
  await ctx.close();

  // A round-robin calendar with the owner and Arjun.
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Team demo");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByRole("radio", { name: /Round robin/ }).check();
  const add = page.getByLabel("Add a team member");
  for (const who of ["Robin Owner", "Arjun Rao"]) {
    const value = await add.locator("option", { hasText: who }).getAttribute("value");
    await add.selectOption(value!);
  }
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await db`select kind from calendars where id = ${calendarId}`)[0]!.kind).toBe("round_robin");

  // The first open time on the booking page.
  const visitor = await browser.newPage();
  await openBooking(visitor, calendarId);
  await visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).first().click();
  await visitor.getByLabel("Your name").fill("First Visitor");
  await visitor.getByLabel("Email").fill(`${unique("first")}@gmail.com`);
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  await expect(visitor.getByText("You're booked!")).toBeVisible();
  const [a1] = await db`select starts_at, assigned_user_id from appointments where calendar_id = ${calendarId}`;
  expect(a1!.assigned_user_id).toBeTruthy();
  const at = new Date(a1!.starts_at).toISOString();

  // The same time again: still open (one person is free) and it goes to the other one.
  await openBooking(visitor, calendarId);
  const second = await bookAt(browser, calendarId, at, "Second");
  expect(second).toMatchObject({ ok: true });
  const both = await db`select assigned_user_id from appointments where calendar_id = ${calendarId} and starts_at = ${at} and status = 'booked'`;
  expect(new Set(both.map((r) => r.assigned_user_id)).size).toBe(2);

  // Both busy now: a third booking at that time is refused, and the time is no longer offered.
  const third = await bookAt(browser, calendarId, at, "Third");
  expect(third.ok).toBe(false);
  expect(third.error).toMatch(/isn't available|just booked/);
  expect((await db`select count(*)::int n from appointments where calendar_id = ${calendarId}`)[0]!.n).toBe(2);
});
