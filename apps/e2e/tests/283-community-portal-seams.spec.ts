import { expect, test, type Browser, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { db, newWorkspace, setPortalTheme, studentSignIn, unique } from "./helpers";

// The member portal's Phase 4+5 seams (docs/COMMUNITY.md "Profiles", "Feed widgets", "Portal menu"): a member's
// earned badges and streaks on their profile, the feed widgets above the main feed when turned on, and the menu's
// Challenges link (always) and Recordings link (only with the Recordings page on), on desktop and in the phone drawer.
// Screens at 1440 and 390 in Warm Beige and Futuristic Dark go to test-results/portal-seams.
const SHOTS = process.env.PORTAL_SHOTS ?? "test-results/portal-seams";

async function seed(page: Page) {
  const { subAccountId } = await newWorkspace(page, "Seams");
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Clay Basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const email = `${unique("anya")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Anya Rao");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  const [ids] = await db<{ agency_id: string; anya: string }[]>`
    select s.agency_id, k.id as anya from sub_accounts s join contacts k on k.sub_account_id = s.id and k.email = ${email}
    where s.id = ${subAccountId}`;
  const t = { agency_id: ids!.agency_id, sub_account_id: subAccountId };
  // Kabir, another member, has a badge and live streaks.
  const [kabir] = await db<{ id: string }[]>`insert into contacts ${db({ ...t, first_name: "Kabir", last_name: "Shah", email: `${unique("kabir")}@example.com` })} returning id`;
  await db`insert into course_enrollments ${db({ ...t, course_id: courseId, contact_id: kabir!.id })}`;
  const [badge] = await db<{ id: string }[]>`insert into community_badges ${db({ ...t, portal_id: subAccountId, name: "Kiln Keeper", description: "Fired ten pieces", icon: "flame", color: "#c2410c", criteria: "manual" })} returning id`;
  await db`insert into community_member_badges ${db({ ...t, portal_id: subAccountId, badge_id: badge!.id, contact_id: kabir!.id, automatic: false })}`;
  const today = await db<{ d: string }[]>`select (now() at time zone 'Asia/Kolkata')::date::text as d`;
  await db`insert into community_member_streaks ${db({ ...t, portal_id: subAccountId, contact_id: kabir!.id, kind: "activity", current: 5, longest: 9, last_day: today[0]!.d })}`;
  await db`insert into community_member_streaks ${db({ ...t, portal_id: subAccountId, contact_id: kabir!.id, kind: "checkin", current: 3, longest: 3, last_day: today[0]!.d })}`;
  return { subAccountId, email, anya: ids!.anya, kabir: kabir!.id };
}
type Seeded = Awaited<ReturnType<typeof seed>>;

async function member(browser: Browser, s: Seeded, width: number) {
  const ctx = await browser.newContext(width >= 1024 ? { viewport: { width, height: 900 } } : { viewport: { width, height: 844 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  await studentSignIn(p, s.subAccountId, s.email);
  return p;
}

const setSettings = (s: Seeded, widgets: object, recordings: boolean) => db`
  insert into community_engagement_settings (agency_id, sub_account_id, portal_id, widgets, recordings_page)
  select agency_id, id, id, ${db.json(widgets as never)}, ${recordings} from sub_accounts where id = ${s.subAccountId}
  on conflict (portal_id) do update set widgets = excluded.widgets, recordings_page = excluded.recordings_page`;

test("portal seams: profile badges and streaks, feed widgets, Challenges and Recordings links", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const s = await seed(page);
  mkdirSync(SHOTS, { recursive: true });
  const base = `/learn/${s.subAccountId}`;

  // Off by default: no widgets above the feed; Challenges is in the menu, Recordings isn't.
  const m = await member(browser, s, 1440);
  await m.goto(base);
  await expect(m.getByRole("main")).toBeVisible();
  await expect(m.locator("[data-feed-widgets]")).toHaveCount(0);
  await expect(m.locator("[data-nav-challenges]:visible").first()).toBeVisible();
  await expect(m.locator("[data-nav-recordings]")).toHaveCount(0);
  await m.locator("[data-nav-challenges]:visible").first().click();
  await m.waitForURL(/\/challenges$/);
  await expect(m.locator("[data-nav-challenges][aria-current=page]:visible")).toHaveCount(1);

  // Kabir's profile shows his badge and streaks; Anya's own (nothing earned) leaves the slot empty.
  await m.goto(`${base}/members/${s.kabir}`);
  const slot = m.locator('[data-profile-slot="achievements"]');
  await expect(slot.locator("[data-badge]")).toContainText("Kiln Keeper");
  await expect(slot.locator("[data-badge]")).toHaveAttribute("title", "Fired ten pieces");
  await expect(slot.locator('[data-streak="activity"]')).toContainText("5-day streak");
  await expect(slot.locator('[data-streak="checkin"]')).toContainText("3-day check-in streak");
  await expect(slot.locator('[data-streak="longest"]')).toContainText("Longest: 9 days");
  await m.goto(`${base}/members/${s.anya}`);
  await expect(m.locator('[data-profile-slot="achievements"] [data-profile-achievements]')).toHaveCount(0);

  // Turn the widgets and the Recordings page on: the hero banner shows above the feed's first page only.
  await setSettings(s, { hero: { enabled: true, title: "Studio open day", body: "Bring a friend on Saturday.", ctaLabel: "See challenges", ctaUrl: "/challenges" }, countdown: { enabled: true }, events: { enabled: true } }, true);
  await m.goto(base);
  const widgets = m.locator("[data-feed-widgets]");
  await expect(widgets.locator("[data-hero-banner]")).toContainText("Studio open day");
  await expect(widgets.getByRole("link", { name: "See challenges" })).toHaveAttribute("href", `${base}/challenges`);
  await m.goto(`${base}?page=2`);
  await expect(m.locator("[data-feed-widgets]")).toHaveCount(0);
  await m.goto(base);
  await expect(m.locator("[data-nav-recordings]:visible").first()).toBeVisible();
  await m.locator("[data-nav-recordings]:visible").first().click();
  await m.waitForURL(/\/recordings$/);
  await expect(m.locator("[data-nav-recordings][aria-current=page]:visible")).toHaveCount(1);

  // Phone: the drawer has both links; the widgets fit the screen.
  const phone = await member(browser, s, 390);
  await phone.goto(base);
  await expect(phone.locator("[data-hero-banner]")).toBeVisible();
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await phone.getByRole("button", { name: /Open menu/ }).first().click();
  const drawer = phone.locator("#portal-drawer");
  await expect(drawer.locator("[data-nav-challenges]")).toBeVisible();
  await expect(drawer.locator("[data-nav-recordings]")).toBeVisible();
  const tap = await drawer.locator("[data-nav-challenges]").boundingBox();
  expect(tap!.height).toBeGreaterThanOrEqual(40);

  // Screens in both themes, then the Recordings page off again hides its link.
  for (const theme of ["warm-beige", "futuristic-dark"] as const) {
    await setPortalTheme(s.subAccountId, theme);
    for (const [p, w] of [[m, 1440], [phone, 390]] as const) {
      await p.goto(base);
      await expect(p.locator("[data-hero-banner]")).toBeVisible();
      await p.screenshot({ path: `${SHOTS}/feed-${theme}-${w}.png` });
      await p.goto(`${base}/members/${s.kabir}`);
      await expect(p.locator("[data-badge]")).toBeVisible();
      await p.screenshot({ path: `${SHOTS}/profile-${theme}-${w}.png` });
    }
  }
  await setPortalTheme(s.subAccountId, null);
  await setSettings(s, {}, false);
  await m.goto(base);
  await expect(m.locator("[data-feed-widgets]")).toHaveCount(0);
  await expect(m.locator("[data-nav-recordings]")).toHaveCount(0);
});
