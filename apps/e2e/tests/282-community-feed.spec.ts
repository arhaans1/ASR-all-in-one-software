import { expect, test, type Browser, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { db, newWorkspace, openComposer, setPortalTheme, studentSignIn, unique } from "./helpers";

// Community Phase 2 (docs/COMMUNITY.md "Rich posts (Community Phase 2)"): a member writes a post with a tag, reacts
// (the heart and the picker) and sees who reacted, comments with an @mention, saves a post and finds it under Saved,
// reports a post, filters the feed by tag and type, searches with tabs and opens a member's Posts tab; the team sees
// the report under Learning → Reports & tags and resolves it. Screens at 1440 and 390 in Warm Beige and Futuristic
// Dark go to test-results/community-feed.
const SHOTS = process.env.PORTAL_SHOTS ?? "test-results/community-feed";

async function seed(page: Page) {
  const { subAccountId } = await newWorkspace(page, "Feed");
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

  const [channel] = await db<{ id: string }[]>`insert into community_channels ${db({ ...t, community_id: ids!.general, name: "Studio talk", icon: "message-circle", position: 1 })} returning id`;
  const [wins] = await db<{ id: string }[]>`insert into community_tags ${db({ ...t, portal_id: subAccountId, name: "Wins", slug: "wins", color: "success", position: 0 })} returning id`;
  await db`insert into community_tags ${db({ ...t, portal_id: subAccountId, name: "Questions", slug: "questions", color: "primary", position: 1 })}`;
  const post = async (author: string | null, title: string, body: string) => {
    const [p] = await db<{ id: string }[]>`insert into community_posts ${db({ ...t, community_id: ids!.general, channel_id: channel!.id, author_contact_id: author, title, body })} returning id`;
    return p!.id;
  };
  const glaze = await post(
    meera!.id,
    "First celadon glaze",
    "Took three firings, but the celadon finally pooled the way I wanted. Thank you all for the tips on thickness.\n\nNext up: a set of four bowls for my sister.",
  );
  await db`insert into community_post_tags ${db({ ...t, post_id: glaze, tag_id: wins!.id })}`;
  await db`insert into community_post_links ${db({ ...t, post_id: glaze, url: "https://example.com/celadon", title: "A short guide to celadon", description: "Iron, reduction and how thick to apply it.", site_name: "example.com" })}`;
  await db`insert into community_comments ${db({ ...t, post_id: glaze, author_contact_id: meera!.id, body: "Thanks! Two coats, dipped for three seconds each." })}`;
  await post(null, "Welcome to the studio", "Introduce yourself below and share what you're making this month.");
  return { subAccountId, email, riya: ids!.riya, meera: meera!.id, glaze, general: ids!.general };
}
type Seeded = Awaited<ReturnType<typeof seed>>;

async function member(browser: Browser, s: Seeded, width: number) {
  const ctx = await browser.newContext(width >= 1024 ? { viewport: { width, height: 900 } } : { viewport: { width, height: 844 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  await studentSignIn(p, s.subAccountId, s.email);
  await p.evaluate(() => localStorage.setItem("asr-portal-swipe-nudged", JSON.stringify(["Channels", "Members filters"])));
  return { ctx, p };
}

test("Community feed v2: tags, reactions, comments with mentions, saved posts, reports, filters, search tabs, profiles, two presets", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const s = await seed(page);
  mkdirSync(SHOTS, { recursive: true });
  const base = `/learn/${s.subAccountId}`;
  await setPortalTheme(s.subAccountId, "warm-beige");

  const desk = await member(browser, s, 1440);
  const d = desk.p;
  await d.goto(base);

  // Write a post with a tag.
  await openComposer(d);
  await d.getByRole("textbox", { name: "Write a post" }).fill("My first bowl came out of the kiln today. Slightly lopsided, fully mine.");
  await d.getByRole("button", { name: "Add tags" }).click();
  await d.getByRole("group", { name: "Pick up to 3 tags" }).getByRole("button", { name: "#Wins" }).click();
  await d.locator("[data-composer]").getByRole("button", { name: "Post", exact: true }).click();
  const mine = d.locator("[data-post]").filter({ hasText: "My first bowl came out of the kiln" });
  await expect(mine).toBeVisible();
  await expect(mine.locator("[data-tag]")).toContainText("Wins");

  // Meera's post: a link card, a tag and the clamped body.
  const glaze = d.locator("[data-post]").filter({ hasText: "First celadon glaze" });
  await expect(glaze.locator("[data-link-card]")).toContainText("A short guide to celadon");
  await expect(glaze.locator("[data-tag]")).toContainText("Wins");

  // React: the heart, then the picker from the keyboard, then who reacted.
  await glaze.getByRole("button", { name: "Like", exact: true }).click();
  await expect(glaze.getByRole("button", { name: "Unlike", exact: true })).toBeVisible();
  await glaze.getByRole("button", { name: "Unlike", exact: true }).focus();
  await d.keyboard.press("ArrowUp");
  await glaze.getByRole("menu", { name: "Reactions" }).getByRole("menuitemradio", { name: "Celebrate" }).click();
  await expect(glaze.getByRole("button", { name: "Your reaction: Celebrate. Tap to take it back" })).toBeVisible();
  await glaze.getByRole("button", { name: /1 reaction: see who reacted/ }).click();
  const who = d.getByRole("dialog", { name: "Who reacted" });
  await expect(who).toContainText("Riya D");
  await who.getByRole("button", { name: "Close" }).click();
  await expect(who).toBeHidden();
  const [reaction] = await db<{ emoji: string }[]>`select emoji from community_reactions where post_id = ${s.glaze} and contact_id = ${s.riya}`;
  expect(reaction?.emoji).toBe("celebrate");

  // Save it, then find it under Saved.
  await glaze.locator("[data-save]").click();
  await expect(glaze.locator("[data-save]")).toHaveAttribute("aria-label", "Remove from Saved");
  await d.goto(`${base}/saved`);
  await expect(d.locator("[data-saved-page]")).toContainText("First celadon glaze");

  // Filters: by tag and by type.
  await d.goto(`${base}?tag=wins`);
  await expect(d.locator("[data-feed-filters]")).toHaveAttribute("open", "");
  await expect(d.locator("[data-post]").filter({ hasText: "First celadon glaze" })).toBeVisible();
  await expect(d.locator("[data-post]").filter({ hasText: "Welcome to the studio" })).toHaveCount(0);
  await d.goto(`${base}?type=poll`);
  await expect(d.locator("[data-empty-state=feed-filtered]")).toBeVisible();
  await d.goto(`${base}?saved=1`);
  await expect(d.locator("[data-post]")).toHaveCount(1);

  // The post page: comment with an @mention, comment sort, and report the post.
  await d.goto(`${base}/community/${s.general}/p/${s.glaze}`);
  await expect(d.locator("[data-post-page]")).toBeVisible();
  const box = d.getByRole("textbox", { name: "Write a comment" });
  const people = d.getByRole("listbox", { name: "People to mention" });
  // Typed again if the page wasn't interactive yet (what was typed before that is lost).
  await expect(async () => {
    await box.fill("");
    await box.fill("Gorgeous colour @Mee");
    await expect(people.getByRole("option", { name: /Meera Iyer/ })).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await people.getByRole("option", { name: /Meera Iyer/ }).click();
  await expect(box).toHaveValue(/@Meera Iyer /);
  // Picking a name puts the caret after it in the next frame: letters typed before that would land out of order.
  await box.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await box.pressSequentially("how thick did you apply it?");
  await d.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(d.getByText("how thick did you apply it?")).toBeVisible();
  await expect(d.getByRole("navigation", { name: "Sort comments" })).toBeVisible();
  await d.getByRole("button", { name: "More options" }).first().click();
  await d.getByRole("menuitem", { name: "Report post" }).click();
  const report = d.locator("[data-report-dialog]");
  await report.getByText("Spam", { exact: true }).click();
  await report.getByRole("button", { name: "Report", exact: true }).click();
  await expect(d.getByText("Thanks. The moderators will take a look.")).toBeVisible();
  await expect
    .poll(async () => (await db<{ n: number }[]>`select count(*)::int as n from community_reports where post_id = ${s.glaze} and reporter_contact_id = ${s.riya} and status = 'open'`)[0]!.n)
    .toBe(1);
  await d.waitForLoadState("networkidle");
  await d.screenshot({ path: `${SHOTS}/1440-warm-beige-post.png` });

  // Search with tabs, highlighting the words.
  await d.goto(`${base}/search?q=celadon`);
  await expect(d.locator("[data-search-tabs]")).toBeVisible();
  await expect(d.getByTestId("search-posts")).toContainText("First celadon glaze");
  await expect(d.getByTestId("search-posts").locator("mark").first()).toHaveText(/celadon/i);
  await d.locator("[data-search-tabs]").getByRole("link", { name: "Comments" }).click();
  await d.waitForURL(/kind=comments/);
  await d.goto(`${base}/search?q=thick&kind=comments`);
  await expect(d.getByTestId("search-comments")).toContainText("how thick did you apply it?");
  await d.goto(`${base}/search?q=celadon`);
  await expect(d.getByTestId("search-posts")).toBeVisible();
  await d.waitForLoadState("networkidle");
  await d.screenshot({ path: `${SHOTS}/1440-warm-beige-search.png` });

  // Meera's profile: the Posts tab, and Report for a member.
  await d.goto(`${base}/members/${s.meera}?tab=posts`);
  await expect(d.locator("[data-member-posts-tab]")).toContainText("First celadon glaze");
  await expect(d.locator("[data-report='member']")).toBeVisible();
  await d.goto(`${base}/members/${s.riya}`);
  await expect(d.locator("[data-profile-saved]")).toBeVisible();

  // The two presets at 1440.
  for (const preset of ["warm-beige", "futuristic-dark"] as const) {
    await setPortalTheme(s.subAccountId, preset);
    await d.goto(base);
    await d.waitForLoadState("networkidle");
    await d.screenshot({ path: `${SHOTS}/1440-${preset}-feed.png` });
    await d.goto(`${base}/saved`);
    await d.waitForLoadState("networkidle");
    await d.screenshot({ path: `${SHOTS}/1440-${preset}-saved.png` });
    await d.goto(`${base}/members/${s.meera}?tab=posts`);
    await d.waitForLoadState("networkidle");
    await d.screenshot({ path: `${SHOTS}/1440-${preset}-profile.png` });
  }
  await setPortalTheme(s.subAccountId, "futuristic-dark");
  await d.goto(`${base}/search?q=celadon`);
  await d.waitForLoadState("networkidle");
  await d.screenshot({ path: `${SHOTS}/1440-futuristic-dark-search.png` });
  await desk.ctx.close();

  // Phone, 390: no sideways scroll, tap targets and the same screens.
  const phone = await member(browser, s, 390);
  const m = phone.p;
  for (const preset of ["warm-beige", "futuristic-dark"] as const) {
    await setPortalTheme(s.subAccountId, preset);
    for (const [name, path] of [
      ["feed", base],
      ["saved", `${base}/saved`],
      ["search", `${base}/search?q=celadon`],
      ["profile", `${base}/members/${s.meera}?tab=posts`],
    ] as const) {
      await m.goto(path);
      await m.waitForLoadState("networkidle");
      expect(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${preset} ${name} fits`).toBe(true);
      await m.screenshot({ path: `${SHOTS}/390-${preset}-${name}.png`, fullPage: true });
    }
    await m.goto(base);
    const save = m.locator("[data-post]").filter({ hasText: "First celadon glaze" }).locator("[data-save]");
    expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await phone.ctx.close();

  // The team: the report under Learning → Reports & tags, resolved.
  await page.goto(`/s/${s.subAccountId}/learning/reports`);
  const row = page.locator("[data-report-row]").first();
  await expect(row).toContainText("First celadon glaze");
  await expect(page.getByTestId("tags").getByRole("textbox", { name: "Tag name" }).first()).toHaveValue("Wins");
  await expect(page.getByTestId("tags")).toContainText("#wins · 2 posts");
  await row.getByRole("button", { name: "Resolve" }).click();
  await expect
    .poll(async () => (await db<{ status: string }[]>`select status from community_reports where post_id = ${s.glaze}`)[0]?.status)
    .toBe("resolved");
});
