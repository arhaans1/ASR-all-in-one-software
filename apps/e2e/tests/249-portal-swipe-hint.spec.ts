import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// Swipe hints (docs/COURSES.md "Swipe hints"): on a 375px phone the portal's sideways rows (the channel pills over the
// feed; the tabs are now bottom tabs and the groups live in the drawer) fade on the side with more and show a chevron
// that scrolls a page, gone at that end; the open channel is scrolled into view; the first visit nudges each row once
// (never with reduced motion); on desktop the channels are in the sidebar, so the row isn't shown.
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
  // Enough channels with long names that the pills overflow a phone.
  const channels: string[] = [];
  for (const [i, name] of ["Introductions and hellos", "Wins of the week", "Glaze chemistry lab", "Kiln firing questions", "Studio tours"].entries()) {
    const [c] = await db<{ id: string }[]>`insert into community_channels (agency_id, sub_account_id, community_id, name, position)
             select c.agency_id, c.sub_account_id, c.id, ${name}, ${i + 1} from communities c where c.sub_account_id = ${subAccountId} and c.kind = 'general' returning id`;
    channels.push(c!.id);
  }

  const phone = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
  const member = await phone.newPage();
  await studentSignIn(member, subAccountId, email);
  await member.goto(`/learn/${subAccountId}`);

  // The channel row: more to the right, so a fade and a chevron there, none on the left.
  const row = member.locator('[data-scroll-row="Channels"]');
  await expect(row).toHaveAttribute("data-overflow-end", "true");
  await expect(row).not.toHaveAttribute("data-overflow-start", "true");
  await expect(row.locator('[data-scroll-chevron="start"]')).toHaveCount(0);
  const right = row.locator('[data-scroll-chevron="end"]');
  await expect(right).toBeVisible();
  // The first visit nudges it once (and remembers that).
  await expect.poll(() => nudged(member)).toContain("Channels");
  // Tapping the chevron scrolls; at the end the right chevron goes and the left one shows.
  for (let i = 0; i < 6 && (await row.getAttribute("data-overflow-end")); i++) {
    await row.locator('[data-scroll-chevron="end"]').click();
    await member.waitForTimeout(400);
  }
  await expect(row).not.toHaveAttribute("data-overflow-end", "true");
  await expect(row.locator('[data-scroll-chevron="end"]')).toHaveCount(0);
  await expect(row).toHaveAttribute("data-overflow-start", "true");
  await expect(row.locator('[data-scroll-chevron="start"]')).toBeVisible();
  expect(await member.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // A second visit doesn't nudge again.
  await member.reload();
  expect((await nudged(member)).filter((r) => r === "Channels")).toHaveLength(1);

  // The open channel is scrolled into view: the last one.
  await member.goto(`/learn/${subAccountId}?c=${channels.at(-1)}`);
  const open = member.locator('[data-scroll-row="Channels"] [aria-current="page"]');
  await expect(open).toBeVisible();
  await expect
    .poll(async () => {
      const box = await open.boundingBox();
      return !!box && box.x >= 0 && box.x + box.width <= PHONE.width + 1;
    })
    .toBe(true);

  // Reduced motion: still the fade and chevron, but no nudge.
  const calm = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const still = await calm.newPage();
  await studentSignIn(still, subAccountId, email);
  await still.goto(`/learn/${subAccountId}`);
  await expect(still.locator('[data-scroll-row="Channels"]')).toHaveAttribute("data-overflow-end", "true");
  await still.waitForTimeout(1500);
  expect(await nudged(still)).toEqual([]);

  // Desktop: the channels are in the sidebar, so the pill row is hidden.
  const wide = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const desk = await wide.newPage();
  await studentSignIn(desk, subAccountId, email);
  await desk.goto(`/learn/${subAccountId}`);
  await expect(desk.locator('[data-scroll-row="Channels"]')).toBeHidden();
  // Every channel is in the sidebar (the five here and the main community's own three).
  for (const id of channels) await expect(desk.locator(`[data-portal-sidebar] [data-sidebar-channel="${id}"]`)).toHaveCount(1);
  await expect(desk.locator("[data-portal-sidebar] [data-sidebar-channel]")).toHaveCount(channels.length + 3);
  await Promise.all([phone.close(), calm.close(), wide.close()]);
});
