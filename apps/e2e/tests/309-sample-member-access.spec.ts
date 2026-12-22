import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// The sample member before launch opens everything a buyer of the lowest paid tier does (docs/COURSES.md "Preview as
// member"): every page of the portal on a phone (390px), a mini app that runs, and nothing left in the database.

const shot = (p: Page, name: string) => (process.env.SHOTS ? p.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve());

test("the sample member opens every page a buyer of the lowest paid tier does", async ({ page }) => {
  test.setTimeout(180_000);
  const { agencyId, subAccountId: sub } = await newWorkspace(page, "Prelaunch");
  await db`select app.ensure_general_community(${sub})`;
  const [general] = await db<{ id: string }[]>`select id from communities where sub_account_id = ${sub} and kind = 'general'`;
  const add = async (table: string, row: Record<string, unknown>) => (await db<{ id: string }[]>`insert into ${db(table)} ${db({ agency_id: agencyId, sub_account_id: sub, ...row })} returning *`)[0]!.id;
  await db`update communities set member_chat = true where id = ${general!.id}`;
  const course = await add("courses", { title: "Starter course", status: "published" });
  const module = await add("course_modules", { course_id: course, title: "Week 1" });
  const lesson = await add("course_lessons", { course_id: course, module_id: module, title: "First lesson", body: "Welcome in" });
  const vip = await add("courses", { title: "VIP course", status: "published" });
  const channel = await add("community_channels", { community_id: general!.id, name: "Wins" });
  const [ownerRow] = await db<{ user_id: string }[]>`select user_id from agency_members where agency_id = ${agencyId} limit 1`;
  const post = await add("community_posts", { community_id: general!.id, channel_id: channel, author_user_id: ownerRow!.user_id, title: "Welcome everyone", body: "Say hello below" });
  const room = await add("communities", { portal_id: sub, name: "Starter room", status: "published", kind: "group" });
  const starter = await add("community_tiers", { portal_id: sub, name: "Starter", rank: 1 });
  const top = await add("community_tiers", { portal_id: sub, name: "VIP", rank: 2 });
  for (const [tier, c, name, amount] of [[starter, course, "Starter", 199900], [top, vip, "VIP", 999900]] as const) {
    await db`insert into community_tier_courses (agency_id, sub_account_id, tier_id, course_id) values (${agencyId}, ${sub}, ${tier}, ${c})`;
    const product = await add("products", { name, amount, status: "active" });
    await db`insert into product_tier_access (agency_id, sub_account_id, product_id, tier_id) values (${agencyId}, ${sub}, ${product}, ${tier})`;
  }
  await db`insert into community_tier_groups (agency_id, sub_account_id, tier_id, community_id) values (${agencyId}, ${sub}, ${starter}, ${room})`;
  const app = await add("community_apps", {
    portal_id: sub,
    name: "Tracker",
    slug: "tracker",
    status: "published",
    html: '<pre id="out"></pre>',
    js: `(async function () { await asrApp.setState("day", 3); var s = await asrApp.getState(); var p = await asrApp.getProgress(); document.getElementById("out").textContent = "ready " + p.points + " " + JSON.stringify(s); })();`,
  });
  await db`insert into community_app_tiers (agency_id, sub_account_id, portal_id, app_id, tier_id) values (${agencyId}, ${sub}, ${sub}, ${app}, ${starter})`;
  await add("community_journey_steps", { portal_id: sub, phase_name: "Phase 1", title: "Say hello", required_tier_id: starter });
  await add("community_point_rewards", { portal_id: sub, name: "Free call", min_points: 5000, reward_type: "notify_team" });

  await page.setViewportSize({ width: 390, height: 844 });
  const base = `/learn/${sub}`;
  await page.goto(base);
  await page.getByRole("button", { name: "Preview as member" }).click();
  await page.getByRole("button", { name: "A normal member" }).click();
  await expect(page.getByText("Preview as a sample member.")).toBeVisible();

  const main = page.locator("#portal-main");
  const pages: [string, string | RegExp][] = [
    ["", "Welcome everyone"],
    [`?c=${channel}`, "Welcome everyone"],
    [`/community/${general!.id}/p/${post}`, "Say hello below"],
    ["/groups", "Starter room"],
    [`/groups/${room}`, "Starter room"],
    ["/learning", "Starter course"],
    [`/c/${course}?l=${lesson}`, "First lesson"],
    ["/journey", "Say hello"],
    ["/rewards", "Free call"],
    ["/leaderboard", /points/],
    ["/apps", "Tracker"],
    ["/apps/tracker", "Tracker"],
    ["/members", /Members/],
    ["/calendar", /./],
    ["/challenges", /./],
    ["/messages", /./],
    ["/notifications", /./],
    ["/saved", /./],
    ["/search?q=Welcome", "Welcome everyone"],
    ["/account", /Sample/],
  ];
  for (const [path, text] of pages) {
    const res = await page.goto(`${base}${path}`);
    expect(res?.status(), path).toBe(200);
    expect(new URL(page.url()).pathname, path).toBe(`${base}${path.split("?")[0]}`);
    // Shown, not just streamed in behind the loading skeleton.
    await expect(main, path).toBeVisible();
    await expect(main, path).toContainText(text, { useInnerText: true });
    await expect(main, path).not.toContainText(/Join a course to get into|isn't available|Something went wrong/);
    await expect(page.getByText("Preview as a sample member."), path).toBeVisible();
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(wide, path).toBeLessThanOrEqual(0);
    await shot(page, `sample${path.replace(/[^a-z]+/gi, "-").slice(0, 24)}`);
  }

  // The mini app runs, saves (for show) and reads the sample's own progress.
  await page.goto(`${base}/apps/tracker`);
  await expect(page.frameLocator("[data-app-frame] iframe").locator("#out")).toContainText(/ready [1-9]\d*/);
  // The higher tier's course shows locked, as for a buyer.
  await page.goto(`${base}/learning`);
  await expect(main).toContainText("1 of 2 courses unlocked");

  // Nothing was kept: no contact but the team's own (opening the portal made it), and no row for anyone else.
  expect(await db`select 1 from contacts where sub_account_id = ${sub} and team_user_id is null`).toHaveLength(0);
  for (const table of ["course_enrollments", "community_members", "community_member_tiers", "community_points_ledger", "community_app_state", "community_member_badges"])
    expect(await db`select 1 from ${db(table)} x where x.sub_account_id = ${sub} and not exists (select 1 from contacts c where c.id = x.contact_id and c.team_user_id is not null)`, table).toHaveLength(0);
});
