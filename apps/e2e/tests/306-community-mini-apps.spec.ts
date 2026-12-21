import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// Mini apps (docs/COMMUNITY.md "Mini apps"): the team builds an app in Courses & Community → Engagement → Mini apps
// (starting from the daily check-in), previews and publishes it; a member on a phone (390px) opens it under Apps and
// inside a course, checks in through it once a day (the button and the app don't add up), and their saved note comes
// back. A tier then locks it; the team sees the events and what members saved.

/** SHOTS=<dir> saves phone screenshots for a look. */
const shot = (p: Page, name: string) => (process.env.SHOTS ? p.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve());

const noSideScroll = async (page: Page) => {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll).toBeLessThanOrEqual(width);
};

test("mini apps: build, publish, use on a phone in the community and a course, one check-in a day, tiers", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Apps");
  // A member with a published course.
  const email = `${unique("kavya")}@gmail.com`;
  const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Kavya', ${email}) returning id`;
  const [course] = await db<{ id: string }[]>`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subAccountId}, 'Calm mornings', 'published') returning id`;
  const [mod] = await db<{ id: string }[]>`insert into course_modules (agency_id, sub_account_id, course_id, title) values (${agencyId}, ${subAccountId}, ${course!.id}, 'Week 1') returning id`;
  await db`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title) values (${agencyId}, ${subAccountId}, ${course!.id}, ${mod!.id}, 'Breathe')`;
  await db`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subAccountId}, ${course!.id}, ${c!.id})`;
  await db`select app.ensure_general_community(${subAccountId})`;
  const [gold] = await db<{ id: string }[]>`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subAccountId}, ${subAccountId}, 'Gold', 1) returning id`;

  // The team: a new app starts from the working check-in; create, preview, publish.
  await page.goto(`/s/${subAccountId}/learning/engagement?tab=apps`);
  await expect(page.getByText("No mini apps yet")).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill("Morning check-in");
  await expect(page.getByLabel("Allowed events")).toHaveValue("checkin");
  await expect(page.getByLabel("JavaScript")).toHaveValue(/app\.checkin/);
  await page.getByLabel("Allowed events").fill("checkin, mood.logged");
  await page.getByRole("button", { name: "Create app" }).click();
  await page.waitForURL(/tab=apps&app=[0-9a-f-]{36}/);
  const appId = /app=([0-9a-f-]{36})/.exec(page.url())![1]!;
  await expect(page.getByText("opens at /apps/morning-check-in in the portal")).toBeVisible();
  // The preview runs the app here, and saves nothing.
  const preview = page.frameLocator("[data-app-preview] iframe");
  await expect(preview.getByRole("heading", { name: "Daily check-in" })).toBeVisible();
  await preview.getByRole("button", { name: "Check in" }).click();
  await expect(preview.getByRole("status")).toHaveText("Checked in! +0 points · streak 1");
  await expect(page.locator("[data-app-preview]")).toContainText("checkin() recorded");
  expect(await db`select 1 from community_app_events where app_id = ${appId}`).toHaveLength(0);
  await page.getByLabel("Status").selectOption("published");
  await page.getByRole("button", { name: "Set" }).click();
  await expect(page.getByText("Published. Members see it under Apps")).toBeVisible();

  // The member, on a phone: Apps in the menu, the app, a check-in with a note.
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
  await studentSignIn(phone, subAccountId, email);
  await phone.goto(`/learn/${subAccountId}/apps`);
  await expect(phone.getByRole("heading", { name: "Apps" })).toBeVisible();
  await noSideScroll(phone);
  await phone.locator('[data-app-card="morning-check-in"]').click();
  await phone.waitForURL(/\/apps\/morning-check-in$/);
  const app = phone.frameLocator("[data-app-frame] iframe");
  await expect(app.getByText("Hi Kavya! How are you showing up today?")).toBeVisible();
  const frameBox = await phone.locator("[data-app-frame] iframe").boundingBox();
  expect(frameBox!.width).toBeLessThanOrEqual(390);
  expect(frameBox!.height).toBeGreaterThan(240);
  await noSideScroll(phone);
  await app.getByPlaceholder("One line about today (optional)").fill("Slept well");
  await app.getByRole("button", { name: "Check in" }).click();
  await expect(app.getByRole("status")).toHaveText("Checked in! +1 point · streak 1");
  await expect(phone.locator("[data-app-frame]").getByRole("status")).toHaveText("Checked in · +1 point");
  await shot(phone, "app-phone");
  // The button and the app count once a day together.
  await app.getByRole("button", { name: "Check in" }).click();
  await expect(app.getByRole("status")).toHaveText("You're already checked in today.");
  await phone.goto(`/learn/${subAccountId}/leaderboard`);
  await expect(phone.getByRole("button", { name: "Checked in today" })).toBeVisible();
  const ledger = await db`select points from community_points_ledger where contact_id = ${c!.id} and rule_key = 'daily_check_in'`;
  expect(ledger.map((r) => r.points)).toEqual([1]);
  expect(await db`select source from community_checkins where contact_id = ${c!.id}`).toEqual([{ source: "app_event" }]);

  // Inside the course: the same app, with the member's saved note, and the way back.
  await phone.goto(`/learn/${subAccountId}/c/${course!.id}`);
  const courseApps = phone.locator("[data-course-apps]");
  await expect(courseApps.getByRole("heading", { name: "Apps for this course" })).toBeVisible();
  await shot(phone, "course-apps-phone");
  await courseApps.locator('[data-app-card="morning-check-in"]').click();
  await phone.waitForURL(new RegExp(`/apps/morning-check-in\\?course=${course!.id}$`));
  await expect(app.getByRole("status")).toHaveText("Last time: Slept well");
  // Full screen on a phone, and back.
  await phone.getByRole("button", { name: "Full screen" }).click();
  const full = await phone.locator("[data-app-frame] iframe").boundingBox();
  expect(full!.width).toBeGreaterThanOrEqual(388);
  expect(full!.height).toBeGreaterThan(600);
  await phone.getByRole("button", { name: "Close" }).click();
  await phone.getByRole("link", { name: "Back to the course" }).click();
  await phone.waitForURL(new RegExp(`/c/${course!.id}`));

  // The team sees the event and the note, then locks the app to Gold.
  await page.reload();
  await expect(page.locator("[data-app-event-totals]")).toContainText("checkin: 1 from 1 member");
  await expect(page.getByRole("cell", { name: "last_note" })).toBeVisible();
  await expect(page.getByRole("cell", { name: '"Slept well"', exact: true })).toBeVisible();
  if (process.env.SHOTS) await page.locator("[data-app-preview]").screenshot({ path: `${process.env.SHOTS}/team-preview.png` });
  await page.getByLabel("Gold (and higher tiers)").check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("App saved.")).toBeVisible();
  expect(await db`select tier_id from community_app_tiers where app_id = ${appId}`).toEqual([{ tier_id: gold!.id }]);

  // Locked for the member: who it's for, no code.
  await phone.goto(`/learn/${subAccountId}/apps/morning-check-in`);
  await expect(phone.locator("[data-app-locked]")).toBeVisible();
  await expect(phone.locator("[data-app-locked]")).toContainText("For Gold members");
  await expect(phone.locator("[data-app-frame]")).toHaveCount(0);
  await shot(phone, "locked-phone");
  await noSideScroll(phone);
  // Gold opens it again.
  await db`insert into community_member_tiers (agency_id, sub_account_id, portal_id, contact_id, tier_id) values (${agencyId}, ${subAccountId}, ${subAccountId}, ${c!.id}, ${gold!.id})`;
  await phone.reload();
  await expect(app.getByRole("status")).toHaveText("Last time: Slept well");
});
