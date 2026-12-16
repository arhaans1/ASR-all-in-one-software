import { expect, test, type Browser } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { db, newWorkspace, studentSignIn, unique, openMemberPortal } from "./helpers";

// The portal's Members tab as a directory, like Skool's (docs/COMMUNITY.md "Members tab"): chips for Members, Admins and
// Online whose counts match the About card (titled like the header), search, sort, one column of member rows in a white
// box with hairline dividers (photo with level, full name, role pill, @handle, headline and bio, Online now / Active 2h
// ago, Joined, location, Chat at the top right; the photo and name open the profile), the
// profile page (Chat, headline, an About section with bio and links only when filled, numbers, recent posts, shared
// groups and courses), buttons that never cut their labels short, Chat when member chat is off (with a link to the
// setting for the team), My profile's photo, headline and links, the account menu's email, empty states, and dark mode. Screenshots at 1440 and 390 go to test-results/portal-shots/members.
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

async function seed(page: import("@playwright/test").Page) {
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
  const own = await openMemberPortal(page);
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
  // Sana has a headline and links (1162).
  await db`update member_profiles set headline = 'Glaze chemistry and studio notes', links = ${db.json(["https://instagram.com/sanaglazes", "https://sanaclay.example.com/notes/"])} where contact_id = ${people.Sana!}`;
  // Priya has a photo (1161).
  await db`update member_profiles set avatar_url = ${`${IMG}/Priya-400-400-30.svg`} where contact_id = ${people.Priya!}`;
  // Sana moderates; points give levels.
  await db`insert into community_roles ${db({ ...t, community_id: ids!.general, contact_id: people.Sana!, role: "moderator" })}`;
  const [ch] = await db<{ id: string }[]>`select id from community_channels where community_id = ${ids!.general} order by position limit 1`;
  const [post] = await db<{ id: string }[]>`insert into community_posts ${db({ ...t, community_id: ids!.general, channel_id: ch?.id ?? null, author_contact_id: people.Ishita!, title: "Market day", body: "Sold out of mugs!" })} returning id`;
  for (const who of [people.Aarav!, people.Priya!, people.Kabir!, people.Neha!, ids!.riya]) await db`insert into community_likes ${db({ ...t, post_id: post!.id, contact_id: who })}`;
  // The business address (Settings → Account) shows under the name on the About card.
  await db`update sub_accounts set business_address = '14 Potters Lane, Jaipur 302001' where id = ${subAccountId}`;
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

test("Members tab: chips and counts, a Skool-like list, search, sort, filters, profile and Chat, at 1440 and 390", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const s = await seed(page);
  mkdirSync(SHOTS, { recursive: true });

  // ── Desktop, 1440 ──
  const { ctx, member } = await signIn(browser, s, 1440);
  await member.goto(`/learn/${s.subAccountId}/members`);
  const chips = { all: member.locator('[data-chip="all"]'), admins: member.locator('[data-chip="admins"]'), online: member.locator('[data-chip="online"]') };
  // 10 people: Riya, the owner and 8 more; admins: the owner and Sana (moderator); online: Riya (now), Aarav, Priya and Neha.
  await expect(chips.all).toHaveText(/Members\s*10/);
  await expect(chips.all).toHaveAttribute("aria-current", "page");
  await expect(chips.admins).toHaveText(/Admins\s*2/);
  await expect(chips.online).toHaveText(/Online\s*4/);
  const about = member.getByRole("region", { name: "About this community" });
  await expect(about.getByTestId("about-members")).toContainText("10");
  await expect(about.getByTestId("about-online")).toContainText("4");
  await expect(about.getByTestId("about-admins")).toContainText("2");
  await expect(about.getByTestId("about-admins")).toContainText("Admins");
  // Headed "About this community"; under it the header's name, with the business address under that (never the URL).
  await expect(about.getByRole("heading", { name: "About this community" })).toBeVisible();
  const business = ((await member.locator("[data-portal-header]").getByRole("link").first().getAttribute("aria-label")) ?? "").replace(/ home$/, "");
  expect(business.length).toBeGreaterThan(0);
  await expect(about.getByTestId("about-title")).toHaveText(business);
  await expect(about.getByTestId("about-address")).toHaveText("14 Potters Lane, Jaipur 302001");
  const cards = member.locator("li[data-member]");
  await expect(cards).toHaveCount(10);
  // Recently active first: Riya (this page load), then Priya (1m), Aarav (2m), Neha (3m)…; Vikram (never) last. Full names.
  await expect(cards.first()).toContainText("Riya Das");
  await expect(cards.nth(1)).toContainText("Priya Nair");
  await expect(cards.last()).toContainText("Vikram Rao");
  // One column of full-width rows (no grid), about 60% of the page, the About card on its right.
  const boxes = await Promise.all([0, 1, 2, 3].map(async (i) => (await cards.nth(i).boundingBox())!));
  for (const b of boxes.slice(1)) {
    expect(Math.abs(b.x - boxes[0]!.x)).toBeLessThan(1);
    expect(Math.abs(b.width - boxes[0]!.width)).toBeLessThan(1);
  }
  expect(boxes[1]!.y).toBeGreaterThan(boxes[0]!.y + 60);
  const list = (await member.locator("[data-members-list]").boundingBox())!;
  const pageBox = (await member.locator("[data-members-page]").boundingBox())!;
  expect(list.width / pageBox.width).toBeGreaterThan(0.55);
  expect(list.width / pageBox.width).toBeLessThan(0.66);
  expect((await about.boundingBox())!.x).toBeGreaterThan(list.x + list.width);
  // Hairline dividers between rows inside one white box.
  expect(await cards.nth(0).evaluate((el) => [getComputedStyle(el).borderBottomWidth, getComputedStyle(el.parentElement!).backgroundColor])).toEqual(["1px", "rgb(255, 255, 255)"]);
  // A card: the role pill, @handle, one-line bio, Online now, joined date, location, Chat and View profile.
  const sana = member.locator(`li[data-member="${s.people.Sana}"]`);
  await expect(sana.locator('[data-role="moderator"]')).toHaveText("Moderator");
  await expect(sana).toContainText(/@sana-sheikh-[0-9a-f]{4}/);
  await expect(sana.locator("[data-headline]")).toHaveText("Glaze chemistry and studio notes");
  await expect(sana.locator("[data-bio]")).toContainText("Glaze nerd");
  expect((await sana.locator("[data-bio]").boundingBox())!.height).toBeLessThan(26);
  await expect(sana.locator('[data-meta="active"]')).toHaveText("Active 8h ago");
  await expect(sana.locator('[data-meta="joined"]')).toContainText("Joined");
  await expect(sana.locator('[data-meta="location"]')).toHaveText("Chennai, Tamil Nadu");
  await expect(sana.getByRole("link", { name: "Chat with Sana Sheikh" })).toBeVisible();
  await expect(sana.getByRole("link", { name: "View Sana Sheikh's profile" })).toBeVisible();
  // Chat sits at the top right of the row.
  const row = (await sana.boundingBox())!;
  const chatBox = (await sana.locator("[data-chat-button]").boundingBox())!;
  expect(row.x + row.width - (chatBox.x + chatBox.width)).toBeLessThan(28);
  expect(chatBox.y - row.y).toBeLessThan(28);
  // Location only when they gave one.
  await expect(member.locator(`li[data-member="${s.people.Rohan}"] [data-meta="location"]`)).toHaveCount(0);
  const aarav = member.locator(`li[data-member="${s.people.Aarav}"]`);
  await expect(aarav.locator('[data-meta="active"]')).toHaveText("Online now");
  await expect(aarav.locator("[data-online-dot]")).toBeVisible();
  // A photo when they have one, initials otherwise.
  await expect(member.locator(`li[data-member="${s.people.Priya}"] [data-avatar-photo]`)).toBeVisible();
  await expect(aarav.locator("[data-avatar-photo]")).toHaveCount(0);
  await expect(member.locator(`li[data-member="${s.owner}"] [data-role="owner"]`)).toHaveText("Owner");
  // Your own card: (you), Edit profile instead of Chat.
  const me = member.locator(`li[data-member="${s.riya}"]`);
  await expect(me).toContainText("(you)");
  await expect(me.locator("[data-chat-button]")).toHaveCount(0);
  await expect(me.locator("[data-edit-profile]")).toBeVisible();
  // Every row's button shows its whole label, on wide and narrower desktops.
  const cutShort = () =>
    member.locator("li[data-member] [data-chat-button], li[data-member] [data-edit-profile]").evaluateAll((els) =>
      els.filter((el) => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > el.closest("li")!.getBoundingClientRect().right).map((el) => el.textContent),
    );
  for (const width of [1440, 1280, 1100, 1024]) {
    await member.setViewportSize({ width, height: 1000 });
    expect(await cutShort(), `at ${width}px`).toEqual([]);
  }
  await member.setViewportSize({ width: 1440, height: 1000 });
  await expect(me.locator("[data-edit-profile]")).toHaveText("Edit profile");
  // The buttons are real buttons: at least 36px tall.
  const chat = (await sana.locator("[data-chat-button]").boundingBox())!;
  expect(chat.height).toBeGreaterThanOrEqual(36);
  await member.screenshot({ path: `${SHOTS}/1440-members.png`, fullPage: true });

  // Filters, search and sort.
  await chips.online.click();
  await expect(chips.online).toHaveAttribute("aria-current", "page");
  await expect(cards).toHaveCount(4);
  await chips.admins.click();
  await expect(member).toHaveURL(/f=admins/);
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Directory Owner");
  // Older links with ?f=team land on the same chip.
  await member.goto(`/learn/${s.subAccountId}/members?f=team`);
  await expect(chips.admins).toHaveAttribute("aria-current", "page");
  await chips.all.click();
  await expect(cards).toHaveCount(10);
  await member.getByRole("searchbox", { name: "Search members" }).fill("chennai");
  await member.getByRole("searchbox", { name: "Search members" }).press("Enter");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Sana Sheikh");
  await member.getByRole("searchbox", { name: "Search members" }).fill("zzz-nobody");
  await member.getByRole("searchbox", { name: "Search members" }).press("Enter");
  await expect(member.getByText("No one matches “zzz-nobody”")).toBeVisible();
  await member.screenshot({ path: `${SHOTS}/1440-no-results.png` });
  await member.getByRole("link", { name: "Clear search" }).click();
  await expect(cards).toHaveCount(10);
  const searchBox = member.getByRole("searchbox", { name: "Search members" });
  await expect(searchBox).toHaveValue("");
  // It filters as they type, without Enter; the heading counts the matches; typing carries on in the box.
  await expect(member.getByTestId("members-heading")).toHaveText("Members (10)");
  await searchBox.pressSequentially("chen", { delay: 40 });
  await expect(member).toHaveURL(/[?&]q=chen(&|$)/);
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Sana Sheikh");
  await expect(member.getByTestId("members-heading")).toHaveText("Members (1)");
  await expect(searchBox).toBeFocused();
  await searchBox.pressSequentially("nai", { delay: 40 });
  await expect(member).toHaveURL(/[?&]q=chennai(&|$)/);
  await expect(searchBox).toHaveValue("chennai");
  await expect(cards).toHaveCount(1);
  await searchBox.fill("");
  await expect(member).not.toHaveURL(/[?&]q=/);
  await expect(cards).toHaveCount(10);
  await expect(member.getByTestId("members-heading")).toHaveText("Members (10)");
  await member.getByTestId("member-sort").selectOption("name");
  await expect(member).toHaveURL(/sort=name/);
  await expect(cards.first()).toContainText("Aarav Mehta");
  await member.getByTestId("member-sort").selectOption("newest");
  await expect(member).toHaveURL(/sort=newest/);
  await expect(cards.first()).toContainText(/Riya Das|Directory Owner|Rohan Das/);

  // A profile: photo, full name and role, Chat, bio, joined, location, numbers, posts, groups and courses.
  await member.goto(`/learn/${s.subAccountId}/members`);
  // The whole row opens the profile (its name link stretches over it).
  await sana.click({ position: { x: 200, y: 20 } });
  await member.waitForURL(new RegExp(`/members/${s.people.Sana}$`));
  const profile = member.locator(`[data-member-profile="${s.people.Sana}"]`);
  await expect(profile.getByRole("heading", { level: 1 })).toContainText("Sana Sheikh");
  await expect(profile.locator('[data-role="moderator"]')).toBeVisible();
  await expect(profile.locator("[data-headline]")).toHaveText("Glaze chemistry and studio notes");
  const aboutSana = member.getByTestId("member-about");
  await expect(aboutSana.locator("[data-bio]")).toContainText("I keep a notebook of every firing");
  await expect(aboutSana.locator("[data-member-link]")).toHaveCount(2);
  await expect(aboutSana.locator("[data-member-link]").first()).toHaveAttribute("href", "https://instagram.com/sanaglazes");
  await expect(aboutSana.locator("[data-member-link]").first()).toHaveAttribute("target", "_blank");
  await expect(aboutSana.locator("[data-member-link]").nth(1)).toHaveText("sanaclay.example.com/notes");
  await expect(profile).toContainText("Chennai, Tamil Nadu");
  await expect(profile.locator('[data-meta="joined"]')).toContainText("Joined");
  await expect(profile.getByRole("link", { name: "Chat with Sana Sheikh" })).toHaveAttribute("href", new RegExp(`/chats/${s.people.Sana}$`));
  await expect(member.getByTestId("member-courses")).toContainText("Wheel throwing from scratch");
  await expect(member.getByTestId("member-communities").getByRole("link")).not.toHaveCount(0);
  await expect(member.locator('[data-empty-state="member-posts"]')).toContainText("Sana hasn't posted");
  await member.screenshot({ path: `${SHOTS}/1440-profile.png`, fullPage: true });
  // Nothing filled in: no About section and no headline.
  await member.goto(`/learn/${s.subAccountId}/members/${s.people.Vikram}`);
  await expect(member.locator("[data-member-profile]")).toBeVisible();
  await expect(member.getByTestId("member-about")).toHaveCount(0);
  await expect(member.locator("[data-headline]")).toHaveCount(0);
  // Someone who posted: their recent posts and likes received, each opening the post.
  await member.goto(`/learn/${s.subAccountId}/members/${s.people.Ishita}`);
  await expect(member.locator("[data-member-post]")).toHaveCount(1);
  await expect(member.locator("[data-member-post]")).toContainText("Market day");
  await expect(member.locator('[data-stat="posts"]')).toContainText("1");
  await expect(member.locator('[data-stat="likes"]')).toContainText("5");
  await member.locator("[data-member-post] a").click();
  await member.waitForURL(/\/community\/[0-9a-f-]{36}\/p\/[0-9a-f-]{36}/);
  // Your own profile has Edit profile, not Chat.
  await member.goto(`/learn/${s.subAccountId}/members/${s.riya}`);
  await expect(member.locator("[data-member-profile]").getByRole("link", { name: "Edit profile" })).toBeVisible();
  await expect(member.locator("[data-chat-button]")).toHaveCount(0);
  // Someone who isn't a member: not found.
  await member.goto(`/learn/${s.subAccountId}/members/00000000-0000-4000-8000-000000000000`);
  await expect(member.locator("[data-member-profile]")).toHaveCount(0);
  // My profile: Photo (upload goes through the server's checks; this test server has no Storage key) and Location.
  await member.goto(`/learn/${s.subAccountId}/account`);
  await expect(member.getByRole("region", { name: "Photo" }).getByRole("button", { name: "Upload photo" })).toBeVisible();
  await member.locator("[data-photo-input]").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not an image") });
  await expect(member.getByRole("region", { name: "Photo" }).getByRole("alert")).toContainText(/isn't an image|aren't set up/);
  await expect(member.getByLabel("Location")).toHaveValue("Pune, India");
  await member.getByLabel("Location").fill("Nashik, Maharashtra");
  await member.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(member.getByText("Saved.")).toBeVisible();
  await member.goto(`/learn/${s.subAccountId}/members?q=nashik`);
  await expect(cards).toHaveCount(1);
  // Headline and links: a link that isn't a web address is refused; up to 5, the empty ones ignored.
  await member.goto(`/learn/${s.subAccountId}/account`);
  await member.getByLabel("Headline").fill("Beginner potter, Nashik");
  await member.getByRole("textbox", { name: "Link 1", exact: true }).fill("not a link");
  await member.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(member.getByText(/"not a link" isn't a web address/)).toBeVisible();
  await member.getByRole("textbox", { name: "Link 1", exact: true }).fill("instagram.com/riyamakes");
  await member.locator("[data-add-link]").click();
  await member.getByRole("textbox", { name: "Link 2", exact: true }).fill("https://riya.example.com");
  await member.locator("[data-add-link]").click();
  await member.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(member.getByText("Saved.")).toBeVisible();
  await member.goto(`/learn/${s.subAccountId}/members/${s.riya}`);
  await expect(member.locator("[data-headline]")).toHaveText("Beginner potter, Nashik");
  await expect(member.getByTestId("member-about").locator("[data-member-link]")).toHaveText(["instagram.com/riyamakes", "riya.example.com"]);
  await expect(member.getByTestId("member-about").locator("[data-member-link]").first()).toHaveAttribute("href", "https://instagram.com/riyamakes");
  await member.waitForLoadState("networkidle");
  await expect(member.locator("[data-member-profile]")).toBeVisible();
  await member.screenshot({ path: `${SHOTS}/1440-own-profile.png`, fullPage: true });
  await member.goto(`/learn/${s.subAccountId}/account`);
  await expect(member.getByRole("textbox", { name: "Link 2", exact: true })).toHaveValue("https://riya.example.com");
  // The account menu shows the whole email (it wraps rather than being cut off).
  await member.getByRole("button", { name: "Account menu" }).click();
  const email = member.locator("[data-account-email]");
  await expect(email).toHaveText(s.email);
  expect(await email.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await member.keyboard.press("Escape");
  await ctx.close();

  // ── Member chat off: Chat still shows, and says so ──
  await db`update communities set member_chat = false where sub_account_id = ${s.subAccountId} and kind = 'general'`;
  const off = await signIn(browser, s, 1440);
  await off.member.goto(`/learn/${s.subAccountId}/members`);
  const offChat = off.member.locator(`li[data-member="${s.people.Sana}"] [data-chat-button="off"]`);
  await expect(offChat).toBeVisible();
  await offChat.click();
  await expect(off.member.getByRole("status").filter({ hasText: "Chat isn't turned on in this community yet." })).toBeVisible();
  // Members just see the note; no link to the team's settings.
  await expect(off.member.locator("[data-chat-off-note]")).toHaveAttribute("data-chat-off-note", "member");
  await expect(off.member.locator("[data-chat-settings]")).toHaveCount(0);
  await off.member.screenshot({ path: `${SHOTS}/1440-chat-off.png` });
  await off.ctx.close();
  // The owner, in the portal as themselves: the note links straight to the setting that turns chat on.
  await page.goto(`/s/${s.subAccountId}/community`);
  const own = await openMemberPortal(page);
  await own.waitForURL(new RegExp(`/learn/${s.subAccountId}/?$`));
  await own.setViewportSize({ width: 1440, height: 1000 });
  await own.goto(`/learn/${s.subAccountId}/members/${s.people.Sana}`);
  await own.locator('[data-member-profile] [data-chat-button="off"]').click();
  const turnOn = own.locator("[data-chat-settings]");
  await expect(own.locator("[data-chat-off-note]")).toHaveAttribute("data-chat-off-note", "admin");
  await expect(turnOn).toHaveText("Turn on member chat");
  await expect(turnOn).toHaveAttribute("href", `/s/${s.subAccountId}/learning/settings#member-chat`);
  // The note sits inside the profile card, not cut off at its edge.
  const note = (await own.locator("[data-chat-off-note]").boundingBox())!;
  const article = (await own.locator("[data-member-profile]").boundingBox())!;
  expect(note.x + note.width).toBeLessThanOrEqual(article.x + article.width);
  await own.screenshot({ path: `${SHOTS}/1440-chat-off-admin.png` });
  // Hovering the note keeps it open long enough to click.
  await turnOn.hover();
  await own.waitForTimeout(8500);
  await turnOn.click();
  await own.waitForURL(new RegExp(`/s/${s.subAccountId}/learning/settings#member-chat$`));
  await expect(own.locator("#member-chat").getByLabel(/Let members message each other/)).not.toBeChecked();
  await own.close();
  await db`update communities set member_chat = true where sub_account_id = ${s.subAccountId} and kind = 'general'`;

  // ── Dark mode: the buttons stay clearly buttons ──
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
  // The About card under the list on phones (with the address); nothing wider than the screen; one card under another.
  const phoneAbout = m.getByRole("region", { name: "About this community" });
  await phoneAbout.scrollIntoViewIfNeeded();
  await expect(phoneAbout).toBeVisible();
  await expect(phoneAbout.getByTestId("about-address")).toHaveText("14 Potters Lane, Jaipur 302001");
  await expect(phoneAbout.getByTestId("about-members")).toContainText("10");
  expect((await phoneAbout.boundingBox())!.y).toBeGreaterThan((await m.locator("li[data-member]").last().boundingBox())!.y);
  expect((await phoneAbout.boundingBox())!.width).toBeLessThanOrEqual(390);
  expect(await m.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await m.waitForLoadState("networkidle");
  const card = m.locator(`li[data-member="${s.people.Priya}"]`);
  const next = card.locator("xpath=following-sibling::li[1]");
  await expect(card).toBeVisible();
  await expect(next).toBeVisible();
  expect((await next.boundingBox())!.y).toBeGreaterThan((await card.boundingBox())!.y + 60);
  // The @handle sits under the name; Chat and the photo (which opens the profile) are both 44px tall.
  const name = (await card.locator("[data-member-name]").boundingBox())!;
  const handle = (await card.getByText(/^@priya-nair-/).boundingBox())!;
  expect(handle.y).toBeGreaterThan(name.y);
  for (const b of [card.locator("[data-chat-button]"), card.locator("[data-view-profile]")]) expect(Math.round((await b.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
  await m.screenshot({ path: `${SHOTS}/390-members.png`, fullPage: true });
  // The search box keeps its room next to the sort button.
  expect((await m.getByRole("searchbox", { name: "Search members" }).boundingBox())!.width).toBeGreaterThan(250);
  await m.goto(`/learn/${s.subAccountId}/members/${s.people.Ishita}`);
  await expect(m.locator("[data-member-profile]")).toBeVisible();
  expect(await m.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await m.screenshot({ path: `${SHOTS}/390-profile.png`, fullPage: true });
  // The account menu's email stays on one line with "…" on a phone (the full address on hover).
  await m.getByRole("button", { name: "Account menu" }).click();
  const phoneEmail = m.locator("[data-account-email]");
  await expect(phoneEmail).toHaveText(s.email);
  await expect(phoneEmail).toHaveAttribute("title", s.email);
  expect(await phoneEmail.evaluate((el) => [getComputedStyle(el).textOverflow, getComputedStyle(el).whiteSpace])).toEqual(["ellipsis", "nowrap"]);
  expect((await phoneEmail.boundingBox())!.height).toBeLessThan(24);
  await m.keyboard.press("Escape");
  await m.goto(`/learn/${s.subAccountId}/members?f=online&q=zzz`);
  await expect(m.locator('[data-empty-state="members-empty"]')).toBeVisible();
  await phone.ctx.close();
});
