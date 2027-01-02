import { expect, test, type Browser, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { db, newWorkspace, setPortalTheme, studentSignIn, unique } from "./helpers";

// Community Phase 1 (docs/COMMUNITY.md "Portal shell", docs/PORTAL-THEME.md): the portal's shell at 1440 (top bar
// with tabs, a left sidebar with groups and channels, the centre column and a right rail with the leaderboard and
// events) and at 390 (top bar, bottom tabs and a drawer), in two theme presets; channels with a description, icon,
// unread counts, a pinned post and a read-only note; a locked group shown with a lock that opens its Upgrade page, and
// a hidden one that isn't listed and whose address is not found; tier badges; sidebar links and the promo card; and no
// Light / Dark switch anywhere. Screenshots go to test-results/community-shell.
const SHOTS = process.env.PORTAL_SHOTS ?? "test-results/community-shell";

async function seed(page: Page) {
  const { subAccountId } = await newWorkspace(page, "Shell");
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Pottery Foundations");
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

  const [ids] = await db<{ agency_id: string; general: string; riya: string }[]>`
    select s.agency_id, c.id as general, k.id as riya
    from sub_accounts s join communities c on c.sub_account_id = s.id and c.kind = 'general'
    join contacts k on k.sub_account_id = s.id and k.email = ${email}
    where s.id = ${subAccountId}`;
  const t = { agency_id: ids!.agency_id, sub_account_id: subAccountId };
  const [meera] = await db<{ id: string }[]>`insert into contacts ${db({ ...t, first_name: "Meera", last_name: "Iyer", email: `${unique("meera")}@example.com` })} returning id`;
  await db`insert into course_enrollments ${db({ ...t, course_id: courseId, contact_id: meera!.id })}`;

  // Channels: one with a description and icon, one read-only.
  const [intro] = await db<{ id: string }[]>`insert into community_channels ${db({ ...t, community_id: ids!.general, name: "Introductions", icon: "hand", description: "Say hello and tell us what you're making.", position: 1 })} returning id`;
  const [news] = await db<{ id: string }[]>`insert into community_channels ${db({ ...t, community_id: ids!.general, name: "Announcements", icon: "megaphone", read_only: true, read_only_note: "Only the coaches post here.", position: 2 })} returning id`;
  const post = async (channel: string, author: string | null, title: string, body: string) => {
    const [p] = await db<{ id: string }[]>`insert into community_posts ${db({ ...t, community_id: ids!.general, channel_id: channel, author_contact_id: author, title, body })} returning id`;
    return p!.id;
  };
  const pinned = await post(intro!.id, null, "Start here", "Introduce yourself: your name, where you are and what you want to make.");
  await db`update community_channels set pinned_post_id = ${pinned} where id = ${intro!.id}`;
  await post(intro!.id, meera!.id, "Hi from Chennai", "Second-hand wheel, first bowls. Loving it.");
  await post(news!.id, null, "Live session on Thursday", "Centering and opening, 7 pm.");

  // Tiers: Riya is on Silver; Gold adds the Inner Circle group.
  const [silver] = await db<{ id: string }[]>`insert into community_tiers ${db({ ...t, portal_id: subAccountId, name: "Silver", rank: 1, badge_label: "Silver", badge_color: "#64748b" })} returning id`;
  const [gold] = await db<{ id: string }[]>`insert into community_tiers ${db({ ...t, portal_id: subAccountId, name: "Gold", rank: 2, badge_label: "Gold", badge_color: "#b45309" })} returning id`;
  await db`insert into community_member_tiers ${db({ ...t, portal_id: subAccountId, contact_id: ids!.riya, tier_id: silver!.id })}`;

  // Groups: one Riya is in, a locked one shown (Gold), and a locked one hidden.
  const group = async (name: string, extra: Record<string, unknown> = {}) => {
    const [g] = await db<{ id: string }[]>`insert into communities ${db({ ...t, name, kind: "group", status: "published", position: 10, description: "Weekly practice and feedback.", ...extra })} returning id`;
    await db`insert into community_channels ${db({ ...t, community_id: g!.id, name: "General", position: 0 })}`;
    return g!.id;
  };
  const studio = await group("Thursday Studio");
  await db`insert into community_members ${db({ ...t, community_id: studio, contact_id: ids!.riya })}`;
  const inner = await group("Inner Circle");
  await db`insert into community_tier_groups ${db({ ...t, tier_id: gold!.id, community_id: inner })}`;
  await db`insert into community_upgrade_pages ${db({
    ...t,
    portal_id: subAccountId,
    community_id: inner,
    content: db.json({
      hero: { eyebrow: "Gold members only", title: "Join the Inner Circle", subtitle: "Monthly critiques and a private studio chat." },
      inside_title: "What's inside",
      inside: [
        { icon: "video", title: "Monthly live critique", text: "Bring three pots; get detailed feedback." },
        { icon: "message-circle", title: "Private studio chat", text: "Ask the coaches anything." },
      ],
      cta: { label: "Ask on WhatsApp", type: "whatsapp", whatsapp_number: "919876543210", whatsapp_message: "I'd like to join the Inner Circle" },
    }),
  })}`;
  const hidden = await group("Coaches Lounge", { locked_visibility: "hide" });

  // Sidebar links, the promo card and a menu tab.
  await db`insert into portal_sidebar_links ${db({ ...t, portal_id: subAccountId, label: "Studio website", url: "https://example.com", icon: "globe", position: 0, open_in_new_tab: true })}`;
  await db`insert into portal_settings (agency_id, sub_account_id, portal_id, sidebar_promo, menu_tabs)
           values (${t.agency_id}, ${subAccountId}, ${subAccountId},
                   ${db.json({ enabled: true, title: "Kiln workshop", text: "Two days of firing in Pune.", button_label: "See dates", button_url: "https://example.com/kiln" })},
                   ${db.json([{ label: "Shop", url: "https://example.com/shop", new_tab: true }])})
           on conflict (portal_id) do update set sidebar_promo = excluded.sidebar_promo, menu_tabs = excluded.menu_tabs`;
  await db`insert into community_events (agency_id, sub_account_id, community_id, title, description, starts_at, duration_minutes)
           values (${t.agency_id}, ${subAccountId}, ${ids!.general}, 'Live Q&A: centering', 'An hour with the coaches.', now() + interval '2 days', 60)`;
  return { subAccountId, email, intro: intro!.id, news: news!.id, studio, inner, hidden };
}
type Seeded = Awaited<ReturnType<typeof seed>>;

async function member(browser: Browser, s: Seeded, width: number) {
  const ctx = await browser.newContext(width >= 1024 ? { viewport: { width, height: 900 } } : { viewport: { width, height: 844 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  await studentSignIn(p, s.subAccountId, s.email);
  await p.evaluate(() => localStorage.setItem("asr-portal-swipe-nudged", JSON.stringify(["Channels", "Members filters"])));
  return { ctx, p };
}

test("Community shell: desktop three columns and phone drawer, channels, locked and hidden groups, Upgrade page, two presets", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const s = await seed(page);
  mkdirSync(SHOTS, { recursive: true });
  const base = `/learn/${s.subAccountId}`;

  // ── Desktop, 1440 ──
  const desk = await member(browser, s, 1440);
  const d = desk.p;
  await d.goto(base);
  const header = d.locator("[data-portal-header]");
  const nav = header.getByRole("navigation", { name: "Portal" });
  for (const name of ["Feed", "Courses", "Events", "Leaderboard", "Shop"]) await expect(nav.getByRole("link", { name })).toBeVisible();
  const sidebar = d.locator("[data-portal-sidebar]");
  await expect(sidebar).toBeVisible();
  await expect(sidebar.locator("[data-create-post]")).toBeVisible();
  // Unread: Meera's post in Introductions (the team's posts count too), none yet opened.
  await d.goto(`${base}?c=${s.intro}`);
  await expect(d.locator("[data-channel-header]")).toContainText("Say hello and tell us what you're making.");
  await expect(d.locator("[data-channel-pinned]")).toContainText("Start here");
  // The read-only channel: its note, and no composer.
  await d.goto(`${base}?c=${s.news}`);
  await expect(d.locator("[data-read-only]")).toContainText("Only the coaches post here.");
  await expect(d.locator("#compose")).toHaveCount(0);
  // Groups in the sidebar: the hidden one isn't listed; the locked one has a lock.
  await expect(sidebar.getByText("Thursday Studio")).toBeVisible();
  await expect(sidebar.locator("[data-locked-group]")).toHaveCount(1);
  await expect(sidebar.getByText("Coaches Lounge")).toHaveCount(0);
  await expect(sidebar.locator("[data-sidebar-links]")).toContainText("Studio website");
  await expect(sidebar.locator("[data-sidebar-promo]")).toContainText("Kiln workshop");
  // The right rail: leaderboard and upcoming events.
  await d.goto(base);
  const rail = d.locator("[data-portal-rail]");
  await expect(rail.locator("[data-rail-leaderboard]")).toBeVisible();
  await expect(rail).toContainText("Live Q&A: centering");
  // Three columns side by side.
  const [side, main, right] = await Promise.all([sidebar.boundingBox(), d.locator("#portal-main").boundingBox(), rail.boundingBox()]);
  expect(side!.x + side!.width).toBeLessThanOrEqual(main!.x + 1);
  expect(main!.x + main!.width).toBeLessThanOrEqual(right!.x + 1);
  // Tier badge on the member's own profile.
  await d.goto(`${base}/members`);
  await expect(d.locator("li[data-member]").filter({ hasText: "Riya Das" }).locator("[data-tier-badge]")).toHaveText(/Silver/);
  // No Light / Dark switch.
  await header.getByRole("button", { name: "Account menu" }).click();
  await expect(d.getByRole("menuitemradio")).toHaveCount(0);
  await d.keyboard.press("Escape");
  await d.goto(base);
  await d.waitForLoadState("networkidle");
  await d.screenshot({ path: `${SHOTS}/1440-legacy.png` });

  // The locked group opens its Upgrade page, never its posts; the hidden one is not found.
  await sidebar.locator("[data-locked-group]").click();
  await d.waitForURL(new RegExp(`/groups/${s.inner}`));
  await expect(d.getByRole("heading", { name: "Join the Inner Circle" })).toBeVisible();
  const cta = d.locator("[data-upgrade-cta]").first();
  await expect(cta).toHaveAttribute("href", /^https:\/\/wa\.me\/919876543210\?text=/);
  await expect(d.locator("[data-post]")).toHaveCount(0);
  await d.screenshot({ path: `${SHOTS}/1440-upgrade.png`, fullPage: true });
  const missing = await d.goto(`${base}/groups/${s.hidden}`);
  expect(missing?.status()).toBe(404);

  // Two presets: Warm Beige and Futuristic Dark.
  for (const preset of ["warm-beige", "futuristic-dark"] as const) {
    await setPortalTheme(s.subAccountId, preset);
    await d.goto(base);
    await d.waitForLoadState("networkidle");
    if (preset === "futuristic-dark") await expect(d.locator("[data-portal-dark]").first()).toBeAttached();
    else await expect(d.locator("[data-portal-dark]")).toHaveCount(0);
    await d.screenshot({ path: `${SHOTS}/1440-${preset}.png` });
  }
  await desk.ctx.close();

  // ── Phone, 390 ──
  const phone = await member(browser, s, 390);
  const m = phone.p;
  for (const preset of ["warm-beige", "futuristic-dark"] as const) {
    await setPortalTheme(s.subAccountId, preset);
    await m.goto(base);
    const tabs = m.locator("[data-portal-bottom-tabs]");
    await expect(tabs).toBeVisible();
    for (const name of ["Feed", "Courses", "Events", "Leaderboard", "More"]) {
      const tab = tabs.getByRole(name === "More" ? "button" : "link", { name });
      const box = (await tab.boundingBox())!;
      expect(box.height, `${name} tab height`).toBeGreaterThanOrEqual(44);
    }
    await expect(m.locator("[data-portal-sidebar]")).toBeHidden();
    expect(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await m.waitForLoadState("networkidle");
    await m.screenshot({ path: `${SHOTS}/390-${preset}.png`, fullPage: true });
    // The drawer: groups and channels.
    await m.locator("[data-portal-header]").getByRole("button", { name: "Open menu" }).click();
    const drawer = m.locator("#portal-drawer");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText("Thursday Studio")).toBeVisible();
    await expect(drawer.locator("[data-locked-group]")).toHaveCount(1);
    await m.screenshot({ path: `${SHOTS}/390-${preset}-drawer.png`, animations: "disabled" });
    // Back closes the drawer and stays on the page.
    const at = m.url();
    await m.goBack();
    await expect(drawer).toBeHidden();
    await m.waitForTimeout(500); // a page change would have begun by now
    expect(m.url()).toBe(at);
    await m.locator("[data-portal-header]").getByRole("button", { name: "Open menu" }).click();
    await expect(drawer).toBeVisible();
    await m.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
  }
  // The Upgrade page on a phone.
  await m.goto(`${base}/groups/${s.inner}`);
  await expect(m.getByRole("heading", { name: "Join the Inner Circle" })).toBeVisible();
  expect(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await m.screenshot({ path: `${SHOTS}/390-upgrade.png`, fullPage: true });
  await phone.ctx.close();
  await setPortalTheme(s.subAccountId, null);
});
