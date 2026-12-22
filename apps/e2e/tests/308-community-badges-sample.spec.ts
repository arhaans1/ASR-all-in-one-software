import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// Badge pictures, the Leaderboard page's Badges section, a mini app reading the member's own progress and the sample
// member before launch (docs/COMMUNITY.md "Badges", "Leaderboard page", "Mini apps"; docs/COURSES.md "Preview as member"),
// on a phone (390px).

const shot = (p: Page, name: string, fullPage = true) => (process.env.SHOTS ? p.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage }) : Promise.resolve());
const noSideScroll = async (page: Page) => {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll).toBeLessThanOrEqual(width);
};
const PIC = "https://cdn.example.com/helper.png";
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
/** The badge's picture, without the network. */
const pictures = (c: BrowserContext) =>
  c.route("https://cdn.example.com/**", (r) => r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="#e4572e"/><path d="M32 12l6 14 15 1-12 10 4 15-13-8-13 8 4-15-12-10 15-1z" fill="#fff"/></svg>' }));

test("a sample member before launch, badge pictures for members, and a mini app's own progress", async ({ page, browser }) => {
  await pictures(page.context());
  const { agencyId, subAccountId } = await newWorkspace(page, "Badges");
  await db`select app.ensure_general_community(${subAccountId})`;

  // The team adds a badge with a picture, on a phone-sized screen.
  await page.setViewportSize(PHONE.viewport);
  await page.goto(`/s/${subAccountId}/learning/engagement?tab=levels`);
  const add = page.locator("form").filter({ has: page.locator("#badge-image-new") });
  await add.getByLabel("Name").fill("Helper");
  await add.locator('[name="criteria"]').selectOption("comments");
  await add.locator('[name="threshold"]').fill("50");
  await add.getByLabel("Badge picture").fill(PIC);
  await expect(add.locator("[data-badge-image]")).toBeVisible();
  await noSideScroll(page);
  await shot(page, "admin-badge-form");
  await add.getByRole("button", { name: "Add badge" }).click();
  await expect.poll(async () => (await db`select image_url from community_badges where sub_account_id = ${subAccountId} and name = 'Helper'`)[0]?.image_url).toBe(PIC);
  await expect(add.getByLabel("Badge picture")).toHaveValue("");
  const [helper] = await db<{ id: string }[]>`select id from community_badges where sub_account_id = ${subAccountId} and name = 'Helper'`;

  // Nobody has joined: "A normal member" is the sample member, with badges earned and not.
  await page.goto(`/learn/${subAccountId}`);
  await expect(page.getByRole("button", { name: "Preview as member" })).toBeVisible();
  await page.goto(`/learn/${subAccountId}/leaderboard`);
  await page.getByRole("button", { name: "Preview as member" }).click();
  await page.getByRole("button", { name: "A normal member" }).click();
  await expect(page.getByText("Preview as a sample member.")).toBeVisible();
  const shelf = page.locator("[data-badge-shelf]");
  await expect(shelf.locator('[data-earned="true"]').first()).toBeVisible();
  await expect(shelf.locator('[data-earned="false"]').first()).toBeVisible();
  await expect(shelf.locator(`[data-shelf-badge="${helper!.id}"]`)).toContainText("Write 50 comments");
  await expect(page.locator('[data-level-state="current"]')).toHaveCount(1);
  // Only themselves, as a first buyer would see; it's gone with the preview.
  await expect(page.locator("[data-board-row]")).toHaveCount(1);
  await noSideScroll(page);
  await shot(page, "sample-leaderboard");
  expect(await db`select 1 from contacts where sub_account_id = ${subAccountId} and team_user_id is null`).toHaveLength(0);
  expect(await db`select 1 from community_points_ledger where sub_account_id = ${subAccountId}`).toHaveLength(0);
  await page.getByRole("button", { name: "Exit preview" }).click();
  await expect(page.getByText("Preview as a sample member.")).toHaveCount(0);
  await expect(page.locator("[data-board-row]")).toHaveCount(0);

  // A real member who's given the badge: the celebration, beside their name, on the leaderboard and in an app.
  const email = `${unique("kavya")}@gmail.com`;
  const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agencyId}, ${subAccountId}, 'Kavya', 'Subramaniam Iyer', ${email}) returning id`;
  const [course] = await db<{ id: string }[]>`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subAccountId}, 'Calm', 'published') returning id`;
  await db`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subAccountId}, ${course!.id}, ${c!.id})`;
  await db`insert into community_apps (agency_id, sub_account_id, portal_id, name, slug, status, html, js)
    values (${agencyId}, ${subAccountId}, ${subAccountId}, 'My progress', 'my-progress', 'published', '<pre id="out"></pre>',
      ${`asrApp.getProgress("${"0".repeat(8)}-0000-4000-8000-000000000000").then(function (p) { document.getElementById("out").textContent = JSON.stringify(p); });`})`;
  const context = await browser.newContext(PHONE);
  await pictures(context);
  const phone = await context.newPage();
  await studentSignIn(phone, subAccountId, email);
  // This one looks at the celebration (studentSignIn closes them out of the way).
  await phone.removeLocatorHandler(phone.locator("[data-celebration]"));
  // Off the portal first: a page still open there would celebrate (and tick off) the badge before the one looked at.
  await phone.goto("about:blank");
  await db`insert into community_member_badges (agency_id, sub_account_id, portal_id, badge_id, contact_id) values (${agencyId}, ${subAccountId}, ${subAccountId}, ${helper!.id}, ${c!.id})`;
  await phone.goto(`/learn/${subAccountId}/leaderboard`);
  const party = phone.locator("[data-celebration]").filter({ hasText: "Helper" });
  await expect(party.locator(`img[src="${PIC}"]`).first()).toBeVisible();
  await shot(phone, "celebration", false);
  await phone.keyboard.press("Escape");
  await expect(party).toHaveCount(0);
  await expect(phone.locator(`[data-shelf-badge="${helper!.id}"]`)).toHaveAttribute("data-earned", "true");
  await expect(phone.locator('[data-shelf-badge][data-earned="false"]')).toHaveCount(3);
  await noSideScroll(phone);
  await shot(phone, "member-leaderboard");
  await phone.goto(`/learn/${subAccountId}/members`);
  await expect(phone.getByRole("img", { name: "Badges: Helper" }).first()).toBeVisible();
  await noSideScroll(phone);
  await shot(phone, "members");

  // The app gets the signed-in member's own progress; the id it passed is ignored.
  await phone.goto(`/learn/${subAccountId}/apps/my-progress`);
  const out = phone.frameLocator("[data-app-frame] iframe").locator("#out");
  await expect(out).toContainText('"badges":[{');
  const progress = JSON.parse((await out.textContent())!) as { points: number; level: { number: number }; badges: { name: string; image_url: string }[] };
  expect(progress).toMatchObject({ points: 0, level: { number: 1 }, badges: [{ name: "Helper", image_url: PIC }] });
  expect(JSON.stringify(progress)).not.toContain(c!.id);
});
