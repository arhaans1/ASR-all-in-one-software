import { expect, test } from "@playwright/test";
import { db, newWorkspace, openBooking, pickSlot, unique } from "./helpers";

test("visitors pick who they meet: the booking page names the round robin team and books the one picked", async ({ page, browser }) => {
  const { subAccountId, email } = await newWorkspace(page, "Picks");

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Strategy call");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // Round robin with the owner, and visitors pick who they meet.
  await page.getByRole("radio", { name: /Round robin/ }).check();
  const add = page.getByLabel("Add a team member");
  await add.selectOption((await add.locator("option", { hasText: "Picks Owner" }).getAttribute("value"))!);
  await page.getByLabel("Visitors pick who they meet").check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Team saved.")).toBeVisible();
  expect((await db`select kind, visitor_picks_host from calendars where id = ${calendarId}`)[0]).toEqual({ kind: "round_robin", visitor_picks_host: true });

  // The visitor sees the team by name (not their email) and picks the owner.
  const visitor = await browser.newPage();
  await openBooking(visitor, calendarId);
  const who = visitor.getByLabel("Who would you like to meet?");
  await expect(who.locator("option")).toHaveText(["Anyone available", "Picks Owner"]);
  await expect(visitor.getByText(email)).toHaveCount(0);
  await who.selectOption({ label: "Picks Owner" });
  await pickSlot(visitor, 0);
  const visitorEmail = `${unique("meera")}@gmail.com`;
  await visitor.getByLabel("Your name").fill("Meera Iyer");
  await visitor.getByLabel("Email").fill(visitorEmail);
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  await expect(visitor.getByText("You're booked!")).toBeVisible();

  const [appt] = await db`select p.email from appointments a join contacts c on c.id = a.contact_id join profiles p on p.id = a.assigned_user_id where a.calendar_id = ${calendarId} and c.email = ${visitorEmail}`;
  expect(appt!.email).toBe(email.toLowerCase());
});
