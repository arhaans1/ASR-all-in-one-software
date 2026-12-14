import { expect, test, type Browser } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// The portal's Members tab as a directory, like Skool and GoKollab (docs/COMMUNITY.md "Members tab"): chips for Members,
// Team and Online whose counts match the About card, search, sort, a card per person (role pill, @handle, bio, Online now
// / Active 2h ago, Joined, location, Chat), their profile page, empty states, and dark mode. Screenshots at 1440 and 390
// go to test-results/portal-shots/members for review next to the reference apps.
const SHOTS = `${process.env.PORTAL_SHOTS ?? "test-results/portal-shots"}/members`;
const IMG = "https://img.e2e.test";

const PEOPLE = [
  // first, last, bio, location, minutes since last active (null: never opened the portal), days since they joined
  ["Aarav", "Mehta", "Weekend potter, weekday accountant. Chasing the perfect celadon.", "Mumbai, India", 2, 3],
  ["Priya", "Nair", "Teaching kids clay at our community studio. Ask me about hand-building!", "Kochi", 1, 40],
  ["Kabir", "Malhotra", null, "Delhi", 130, 12],
  ["Sana", "Sheikh", "Glaze nerd. I keep a notebook of every firing and I'm happy to share it.", "Chennai, Tamil Nadu", 60 * 8, 90],
  ["Rohan", "Das", "First wheel bought last month. Everything wobbles, and I love it.", null, 60 * 30, 1],
  ["Ishita", "Banerjee", "Ceramic artist and illustrator. I sell small batches of mugs at markets around Kolkata.", "Kolkata", 60 * 24 * 4, 200],
  ["Vikram", "Rao", null, null, null, 7],
  ["Neha", "Kulkarni", "Learning slowly, enjoying every bowl that survives the kiln.", "Pune, Maharashtra", 3, 21],
] as const;

async function seed(page: import("@playwright/test").Page, context: import("@playwright/test").BrowserContext) {
  const { subAccountId } = await newWorkspace(page, "Directory");
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Wheel throwing from scratch");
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

  // The owner opens the member portal once: their own contact, the Owner pill.
  await page.goto(`/s/${subAccountId}/community`);
  const [own] = await Promise.all([context.waitForEvent("page"), page.getByTestId("open-member-portal").click()]);
  await own.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await own.close();

  const [ids] = await db<{ agency_id: string; general: string; riya: string; owner: string }[]>`
    select s.agency_id, c.id as general, k.id as riya, o.id as owner
    from sub_accounts s join communities c on c.sub_account_id = s.id and c.kind = 'general'
    join contacts k on k.sub_account_id = s.id and k.email = ${email}
    join contacts o on o.sub_account_id = s.id and o.team_user_id is not null
    where s.id = ${subAccountId}`;
  const t = { agency_id: ids!.agency_id, sub_account_id: subAccountId };
  await db`update communities set member_chat = true, description = 'A friendly place for potters learning together: share your pots, ask questions, join live sessions.', cover_image_url = ${`${IMG}/Cover-1600-900-200.svg`} where id = ${ids!.general}`;
  // The owner was here an hour ago.
  await db`update member_profiles set last_active_at = now() - interval '1 hour' where contact_id = ${ids!.owner}`;
  await db`insert into member_profiles ${db({ ...t, contact_id: ids!.riya, bio: "Total beginner from Pune. Bought a second-hand wheel and I'm hooked.", location: "Pune, India" })}`;

  const people: Record<string, string> = {};
  for (const [first, last, bio, location, mins, days] of PEOPLE) {
    const [k] = await db<{ id: string }[]>`insert into contacts ${db({ ...t, first_name: first, last_name: last, email: `${unique(first.toLowerCase())}@example.com` })} returning id`;
    await db`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id, enrolled_at)
             values (${t.agency_id}, ${subAccountId}, ${courseId}, ${k!.id}, now() - make_interval(days => ${days}))`;
    await db`insert into member_profiles (agency_id, sub_account_id, contact_id, bio, location, last_active_at)
             values (${t.agency_id}, ${subAccountId}, ${k!.id}, ${bio}, ${location}, ${mins === null ? null : db`now() - make_interval(mins => ${mins})`})`;
    people[first] = k!.id;
  }
  // Sana moderates; points give levels.
  await db`insert into community_roles ${db({ ...t, community_id: ids!.general, contact_id: people.Sana!, role: "moderator" })}`;
  const [ch] = await db<{ id: string }[]>`select id from community_channels where community_id = ${ids!.general} order by position limit 1`;
  const [post] = await db<{ id: string }[]>`insert into community_posts ${db({ ...t, community_id: ids!.general, channel_id: ch?.id ?? null, author_contact_id: people.Ishita!, title: "Market day", body: "Sold out of mugs!" })} returning id`;
  for (const who of [people.Aarav!, people.Priya!, people.Kabir!, people.Neha!, ids!.riya]) await db`insert into community_likes ${db({ ...t, post_id: post!.id, contact_id: who })}`;
  return { subAccountId, email, riya: ids!.riya, owner: ids!.owner, people };
}

async function signIn(browser: Browser, s: Awaited<ReturnType<typeof seed>>, width: number, theme?: "dark") {
  const ctx = await browser.newContext(width >= 1000 ? { viewport: { width, height: 1000 } } : { viewport: { width, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await ctx.route(`${IMG}/**`, (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(200,70%,55%)"/><stop offset="1" stop-color="hsl(250,70%,40%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><text x="50%" y="50%" fill="white" font-family="sans-serif" font-size="110" text-anchor="middle" dominant-baseline="middle">Clay Circle</text></svg>`,
    }),
  );
  const member = await ctx.newPage();
  await studentSignIn(member, s.subAccountId, s.email);
  await member.evaluate(() => localStorage.setItem("asr-portal-swipe-nudged", JSON.stringify(["Portal", "Members filters"])));
  if (theme) {
    const url = new URL(member.url());
    await ctx.addCookies([{ name: `asr_pt_${s.subAccountId.replace(/[^0-9a-z]/gi, "")}`, value: theme, domain: url.hostname, path: "/" }]);
  }
  return { ctx, member };
}

test("Members tab: chips and counts, cards, search, sort, filters, profile and Chat, at 1440 and 390", async ({ page, context, browser }) => {
  test.setTimeout(300_000);
  const s = await seed(page, context);
  mkdirSync(SHOTS, { recursive: true });

  // ── Desktop, 1440 ──
  const { ctx, member } = await signIn(browser, s, 1440);
  await member.goto(`/learn/${s.subAccountId}/members`);
  const chips = { all: member.locator('[data-chip="all"]'), team: member.locator('[data-chip="team"]'), online: member.locator('[data-chip="online"]') };
  // 10 people: Riya, the owner and 8 more; the team is the owner and Sana (moderator); online: Riya (now), Aarav, Priya and Neha.
  await expect(chips.all).toHaveText(/Members\s*10/);
  await expect(chips.all).toHaveAttribute("aria-current", "page");
  await expect(chips.team).toHaveText(/Team\s*2/);
  await expect(chips.online).toHaveText(/Online\s*4/);
  const about = member.getByRole("region", { name: "About this community" });
  await expect(about.getByTestId("about-members")).toContainText("10");
  await expect(about.getByTestId("about-online")).toContainText("4");
  await expect(about.getByTestId("about-team")).toContainText("2");
  const cards = member.locator("li[data-member]");
  await expect(cards).toHaveCount(10);
  // Recently active first: Riya (this page load), then Priya (1m), Aarav (2m), Neha (3m)…; Vikram (never) last.
  await expect(cards.first()).toContainText("Riya D");
  await expect(cards.nth(1)).toContainText("Priya N");
  await expect(cards.last()).toContainText("Vikram R");
  // A card: the role pill, @handle, bio, Online now, joined date, location and Chat.
  const sana = member.locator(`li[data-member="${s.people.Sana}"]`);
  await expect(sana.locator('[data-role="moderator"]')).toHaveText("Moderator");
  await expect(sana).toContainText(/@sana-s-[0-9a-f]{4}/);
  await expect(sana).toContainText("Glaze nerd");
  await expect(sana.locator('[data-meta="active"]')).toHaveText("Active 8h ago");
  await expect(sana.locator('[data-meta="joined"]')).toContainText("Joined");
  await expect(sana.locator('[data-meta="location"]')).toHaveText("Chennai, Tamil Nadu");
  await expect(sana.getByRole("link", { name: "Chat with Sana S" })).toBeVisible();
  const aarav = member.locator(`li[data-member="${s.people.Aarav}"]`);
  await expect(aarav.locator('[data-meta="active"]')).toHaveText("Online now");
  await expect(aarav.locator("[data-online-dot]")).toBeVisible();
  await expect(member.locator(`li[data-member="${s.owner}"] [data-role="owner"]`)).toHaveText("Owner");
  // Your own card: (you), no Chat.
  const me = member.locator(`li[data-member="${s.riya}"]`);
  await expect(me).toContainText("(you)");
  await expect(me.locator("[data-chat-button]")).toHaveCount(0);
  // The Chat button is a real button on desktop: a label and at least 36px tall.
  const chat = (await sana.locator("[data-chat-button]").boundingBox())!;
  expect(chat.height).toBeGreaterThanOrEqual(36);
  await member.screenshot({ path: `${SHOTS}/1440-members.png`, fullPage: true });

  // Filters, search and sort.
  await chips.online.click();
  await expect(chips.online).toHaveAttribute("aria-current", "page");
  await expect(cards).toHaveCount(4);
  await chips.team.click();
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Directory O");
  await chips.all.click();
  await expect(cards).toHaveCount(10);
  await member.getByRole("searchbox", { name: "Search members" }).fill("chennai");
  await member.getByRole("searchbox", { name: "Search members" }).press("Enter");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Sana S");
  await member.getByRole("searchbox", { name: "Search members" }).fill("zzz-nobody");
  await member.getByRole("searchbox", { name: "Search members" }).press("Enter");
  await expect(member.getByText("No one matches “zzz-nobody”")).toBeVisible();
  await member.screenshot({ path: `${SHOTS}/1440-no-results.png` });
  await member.getByRole("link", { name: "Clear search" }).click();
  await expect(cards).toHaveCount(10);
  await member.getByTestId("member-sort").selectOption("name");
  await expect(member).toHaveURL(/sort=name/);
  await expect(cards.first()).toContainText("Aarav M");
  await member.getByTestId("member-sort").selectOption("newest");
  await expect(member).toHaveURL(/sort=newest/);
  await expect(cards.first()).toContainText(/Riya D|Directory O|Rohan D/);

  // A profile: large avatar, name and role, bio, joined, location, Message.
  await member.goto(`/learn/${s.subAccountId}/members`);
  // The whole card opens the profile (its name link stretches over it).
  await sana.click({ position: { x: 300, y: 70 } });
  await member.waitForURL(new RegExp(`/members/${s.people.Sana}$`));
  const profile = member.locator(`[data-member-profile="${s.people.Sana}"]`);
  await expect(profile.getByRole("heading", { level: 1 })).toContainText("Sana S");
  await expect(profile.locator('[data-role="moderator"]')).toBeVisible();
  await expect(profile).toContainText("Chennai, Tamil Nadu");
  await expect(profile.getByRole("link", { name: "Message" })).toHaveAttribute("href", new RegExp(`/chats/${s.people.Sana}$`));
  await member.screenshot({ path: `${SHOTS}/1440-profile.png`, fullPage: true });
  // Your own profile has Edit profile, not Message.
  await member.goto(`/learn/${s.subAccountId}/members/${s.riya}`);
  await expect(member.getByRole("link", { name: "Edit profile" })).toBeVisible();
  await expect(member.getByRole("link", { name: "Message" })).toHaveCount(0);
  // Someone who isn't a member: not found.
  await member.goto(`/learn/${s.subAccountId}/members/00000000-0000-4000-8000-000000000000`);
  await expect(member.locator("[data-member-profile]")).toHaveCount(0);
  // Location on My profile.
  await member.goto(`/learn/${s.subAccountId}/account`);
  await expect(member.getByLabel("Location")).toHaveValue("Pune, India");
  await member.getByLabel("Location").fill("Nashik, Maharashtra");
  await member.getByRole("button", { name: "Save" }).first().click();
  await expect(member.getByText("Saved.")).toBeVisible();
  await member.goto(`/learn/${s.subAccountId}/members?q=nashik`);
  await expect(cards).toHaveCount(1);
  await ctx.close();

  // ── Dark mode: the Chat button stays clearly a button ──
  const dark = await signIn(browser, s, 1440, "dark");
  await dark.member.goto(`/learn/${s.subAccountId}/members`);
  await expect(dark.member.locator("[data-portal-theme]").first()).toHaveAttribute("data-portal-theme", "dark");
  await dark.member.waitForLoadState("networkidle");
  await expect(dark.member.locator("li[data-member]")).toHaveCount(10);
  await expect(dark.member.locator('[aria-busy="true"]')).toHaveCount(0);
  await dark.member.screenshot({ path: `${SHOTS}/1440-members-dark.png` });
  await dark.ctx.close();

  // ── Phone, 390 ──
  const phone = await signIn(browser, s, 390);
  const m = phone.member;
  await m.goto(`/learn/${s.subAccountId}/members`);
  await expect(m.locator("li[data-member]")).toHaveCount(10);
  // No About card on phones; nothing wider than the screen.
  await expect(m.getByRole("region", { name: "About this community" })).toBeHidden();
  expect(await m.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  // The @handle sits on the name's line; Chat is a round 44px icon button.
  const card = m.locator(`li[data-member="${s.people.Priya}"]`);
  const name = (await card.getByRole("link", { name: "Priya N", exact: true }).boundingBox())!;
  const handle = (await card.getByText(/^@priya-n-/).boundingBox())!;
  expect(Math.abs(handle.y - name.y)).toBeLessThan(6);
  const round = (await card.locator("[data-chat-button]").boundingBox())!;
  expect(Math.round(round.width)).toBeGreaterThanOrEqual(44);
  expect(Math.round(round.height)).toBeGreaterThanOrEqual(44);
  await m.screenshot({ path: `${SHOTS}/390-members.png`, fullPage: true });
  // The search box keeps its room next to the sort button.
  expect((await m.getByRole("searchbox", { name: "Search members" }).boundingBox())!.width).toBeGreaterThan(250);
  await m.goto(`/learn/${s.subAccountId}/members/${s.people.Ishita}`);
  await expect(m.locator("[data-member-profile]")).toBeVisible();
  await m.screenshot({ path: `${SHOTS}/390-profile.png`, fullPage: true });
  await m.goto(`/learn/${s.subAccountId}/members?f=online&q=zzz`);
  await expect(m.locator('[data-empty-state="members-empty"]')).toBeVisible();
  await phone.ctx.close();
});
