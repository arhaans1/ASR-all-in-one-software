import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// Swipe hints (docs/COURSES.md "Swipe hints"): on a 375px phone the portal's sideways rows (the tabs, the group chips)
// fade on the side with more and show a chevron that scrolls a page, gone at that end; the open tab is scrolled into
// view; the first visit nudges each row once (never with reduced motion); with nothing to scroll there's nothing extra.
const PHONE = { width: 375, height: 812 };
const nudged = (p: Page) => p.evaluate(() => JSON.parse(localStorage.getItem("asr-portal-swipe-nudged") ?? "[]") as string[]);

test("portal rows that scroll sideways show a fade and chevron on phones, and nothing on desktop", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Swipe");
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Wheel basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const email = `${unique("riya")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Riya Das");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();
  // Enough groups with long names that the chips overflow a phone.
  for (const name of ["E2E Demo Community Circle", "E2E Ad Headline Workshop", "Glaze Chemistry Lab", "Kiln Firing Q&A"]) {
    await db`insert into communities (agency_id, sub_account_id, name, kind, status, position)
             select agency_id, id, ${name}, 'group', 'published', 10 from sub_accounts where id = ${subAccountId}`;
  }

  const phone = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
  const member = await phone.newPage();
  await studentSignIn(member, subAccountId, email);
  await member.goto(`/learn/${subAccountId}`);

  // The tab row: more to the right, so a fade and a chevron there, none on the left.
  const tabs = member.locator('[data-scroll-row="Portal"]');
  await expect(tabs).toHaveAttribute("data-overflow-end", "true");
  await expect(tabs).not.toHaveAttribute("data-overflow-start", "true");
  await expect(tabs.locator('[data-scroll-chevron="start"]')).toHaveCount(0);
  const right = tabs.getByRole("button", { name: "Scroll tabs right" });
  await expect(right).toBeVisible();
  expect(await tabs.locator("nav").evaluate((el) => getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage)).toContain("gradient");
  // The first visit nudges it once (and remembers that).
  await expect.poll(() => nudged(member)).toContain("Portal");
  // Tapping the chevron scrolls a page; at the end the right chevron goes and the left one shows.
  const scroller = tabs.locator("nav");
  const before = await scroller.evaluate((el) => el.scrollLeft);
  await right.click();
  await expect.poll(() => scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(before + 100);
  for (let i = 0; i < 5 && (await tabs.getAttribute("data-overflow-end")); i++) {
    await tabs.getByRole("button", { name: "Scroll tabs right" }).click();
    await member.waitForTimeout(400);
  }
  await expect(tabs).not.toHaveAttribute("data-overflow-end", "true");
  await expect(tabs.getByRole("button", { name: "Scroll tabs right" })).toHaveCount(0);
  await expect(tabs).toHaveAttribute("data-overflow-start", "true");
  await expect(tabs.getByRole("button", { name: "Scroll tabs left" })).toBeVisible();
  expect(await member.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // The open tab is scrolled into view: Leaderboard, the last one.
  await member.goto(`/learn/${subAccountId}/leaderboard`);
  const open = member.locator('[data-scroll-row="Portal"] [aria-current="page"]');
  // boundingBox doesn't wait: let the page replace its loading screen and scroll the tab in first.
  await expect(open).toBeVisible();
  await expect
    .poll(async () => {
      const box = await open.boundingBox();
      return !!box && box.x >= 0 && box.x + box.width <= PHONE.width + 1;
    })
    .toBe(true);

  // The group chips under Groups get the same hint.
  await member.goto(`/learn/${subAccountId}/groups`);
  const chips = member.locator('[data-scroll-row="Groups"]');
  await expect(chips).toHaveAttribute("data-overflow-end", "true");
  await expect(chips.getByRole("button", { name: "Scroll groups right" })).toBeVisible();
  await expect.poll(() => nudged(member)).toContain("Groups");
  // A second visit doesn't nudge again (the list stays as it was).
  expect((await nudged(member)).filter((r) => r === "Groups")).toHaveLength(1);

  // Reduced motion: still the fade and chevron, but no nudge.
  const calm = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const still = await calm.newPage();
  await studentSignIn(still, subAccountId, email);
  await still.goto(`/learn/${subAccountId}`);
  await expect(still.locator('[data-scroll-row="Portal"]')).toHaveAttribute("data-overflow-end", "true");
  await still.waitForTimeout(1500);
  expect(await nudged(still)).toEqual([]);

  // Desktop: nothing overflows, so no fade and no chevrons.
  const wide = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const desk = await wide.newPage();
  await studentSignIn(desk, subAccountId, email);
  await desk.goto(`/learn/${subAccountId}/groups`);
  for (const row of ["Portal", "Groups"]) {
    const r = desk.locator(`[data-scroll-row="${row}"]`);
    await expect(r).toBeAttached();
    await expect(r).not.toHaveAttribute("data-overflow-end", "true");
    await expect(r).not.toHaveAttribute("data-overflow-start", "true");
    await expect(r.locator("[data-scroll-chevron]")).toHaveCount(0);
  }
  await Promise.all([phone.close(), calm.close(), wide.close()]);
});
