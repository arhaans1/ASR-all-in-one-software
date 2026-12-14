import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// The member portal on phones (docs/COURSES.md "Portal on phones"): a full portal (courses, posts, groups, events,
// members) at 360, 375, 390 and 430px and on desktop. Every tab fits the screen (nothing scrolls sideways), the header
// is one row (logo, name, search, bell, avatar) with Sign out, My profile and Theme in the avatar menu, the header and
// tabs stay at the top while scrolling, and the header's buttons are at least 44px. Screenshots of each go to
// test-results/portal-shots for review.
const WIDTHS = [360, 375, 390, 430];
const SHOTS = process.env.PORTAL_SHOTS ?? "test-results/portal-shots";
const IMG = "https://img.e2e.test";

// Stand-in images (covers, banners, thumbnails), so the shots show real layouts without the network.
function svg(label: string, w: number, h: number, hue: number) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,55%)"/><stop offset="1" stop-color="hsl(${(hue + 50) % 360},70%,40%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><text x="50%" y="50%" fill="white" font-family="sans-serif" font-size="${Math.round(h / 8)}" text-anchor="middle" dominant-baseline="middle">${label}</text></svg>`;
}
async function images(ctx: BrowserContext) {
  await ctx.route(`${IMG}/**`, (route) => {
    const name = new URL(route.request().url()).pathname.slice(1).replace(/\.svg$/, "");
    const [w, h, hue] = name.split("-").slice(1).map(Number);
    return route.fulfill({ contentType: "image/svg+xml", body: svg(name.split("-")[0]!, w || 1600, h || 900, hue || 220) });
  });
}

async function seed(page: Page) {
  const { subAccountId } = await newWorkspace(page, "Polish");
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Pottery Foundations: from clay to kiln");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published', description = 'Wedge, throw, trim and glaze your first set of bowls.', cover_image_url = ${`${IMG}/Course-1280-720-25.svg`} where id = ${courseId}`;
  const email = `${unique("riya")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Riya Das");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  const [ids] = await db<{ agency_id: string; general: string; riya: string; enrollment: string }[]>`
    select s.agency_id, c.id as general, k.id as riya, e.id as enrollment
    from sub_accounts s join communities c on c.sub_account_id = s.id and c.kind = 'general'
    join contacts k on k.sub_account_id = s.id and k.email = ${email}
    join course_enrollments e on e.contact_id = k.id and e.course_id = ${courseId}
    where s.id = ${subAccountId}`;
  const t = { agency_id: ids!.agency_id, sub_account_id: subAccountId };
  await db`update communities set description = 'A friendly place for potters learning together: share your pots, ask questions, join live sessions.', cover_image_url = ${`${IMG}/Cover-1600-900-200.svg`} where id = ${ids!.general}`;
  await db`insert into portal_settings ${db({ ...t, welcome_message: "Welcome back, {first_name}! New here? Say hello in Introductions.", welcome_banner_url: `${IMG}/Welcome-1680-600-280.svg`, about_page: true, about_text: "Learn wheel-throwing from scratch with weekly live sessions." })}
           on conflict (sub_account_id) do update set welcome_message = excluded.welcome_message, welcome_banner_url = excluded.welcome_banner_url, about_page = true, about_text = excluded.about_text`;

  // Modules and lessons, two done.
  const lessons: string[] = [];
  for (const [m, titles] of [["Getting started", ["Your tools and clay", "Wedging without air bubbles", "Centering on the wheel"]], ["Throwing bowls", ["Opening and pulling walls", "Trimming a foot ring"]]] as const) {
    const [mod] = await db<{ id: string }[]>`insert into course_modules ${db({ ...t, course_id: courseId, title: m, position: lessons.length })} returning id`;
    for (const [i, title] of titles.entries()) {
      const [l] = await db<{ id: string }[]>`insert into course_lessons ${db({ ...t, course_id: courseId, module_id: mod!.id, title, position: i, body: "Watch the video, then try it on the wheel. Take a photo of your result and share it in #wins." })} returning id`;
      lessons.push(l!.id);
    }
  }
  for (const l of lessons.slice(0, 2)) await db`insert into lesson_progress ${db({ ...t, enrollment_id: ids!.enrollment, lesson_id: l })}`;

  // Other members, channels, posts, comments, likes.
  const people: string[] = [];
  for (const [first, last] of [["Meera", "Iyer"], ["Arjun", "Krishnamurthy-Venkataraman"], ["Sana", "Sheikh"], ["Kabir", "Malhotra"]] as const) {
    const [k] = await db<{ id: string }[]>`insert into contacts ${db({ ...t, first_name: first, last_name: last, email: `${unique(first.toLowerCase())}@example.com` })} returning id`;
    await db`insert into course_enrollments ${db({ ...t, course_id: courseId, contact_id: k!.id })}`;
    people.push(k!.id);
  }
  const channels: Record<string, string> = {};
  for (const [i, [name, emoji]] of ([["Introductions", "👋"], ["Wins", "🏆"], ["Questions", "❓"], ["Kiln talk", "🔥"]] as const).entries()) {
    const [c] = await db<{ id: string }[]>`insert into community_channels ${db({ ...t, community_id: ids!.general, name, emoji, position: i + 1 })} returning id`;
    channels[name] = c!.id;
  }
  const post = async (author: string | null, channel: string, title: string | null, body: string, extra: Record<string, unknown> = {}) => {
    const [p] = await db<{ id: string }[]>`insert into community_posts ${db({ ...t, community_id: ids!.general, channel_id: channel, author_contact_id: author, title, body, ...extra })} returning id`;
    return p!.id;
  };
  const pinned = await post(null, channels.Introductions!, "Start here: how this community works", "Introduce yourself in #introductions, share progress in #wins and ask anything in #questions. Live Q&A every Thursday at 7 pm.", { pinned: true, image_url: `${IMG}/Pinned-1200-630-160.svg` });
  const win = await post(people[0]!, channels.Wins!, "My first bowl that didn't collapse!", "After three weeks of practice I finally centred properly. The trick in lesson 3 about bracing my elbow on my knee made all the difference.");
  await post(people[1]!, channels.Questions!, null, "What cone should I fire a stoneware glaze to in a small electric kiln? Mine keeps crazing.");
  await post(ids!.riya, channels.Introductions!, "Hi from Pune", "Total beginner here. Bought a second-hand wheel last month and I'm loving it so far.");
  for (const [who, body] of [[people[2]!, "Congratulations! That foot ring looks clean."], [people[3]!, "Elbow on the knee changed everything for me too."], [ids!.riya, "Love the glaze colour."]] as const) {
    await db`insert into community_comments ${db({ ...t, post_id: win, author_contact_id: who, body })}`;
  }
  for (const who of [people[1]!, people[2]!, people[3]!, ids!.riya]) await db`insert into community_likes ${db({ ...t, post_id: win, contact_id: who })}`;
  for (const who of [people[0]!, people[2]!]) await db`insert into community_likes ${db({ ...t, post_id: pinned, contact_id: who })}`;

  // Groups (long names, one with an icon), and events.
  for (const [i, name] of ["Thursday Live Studio Sessions", "Glaze Chemistry Lab", "Advanced Throwing Circle", "Kiln Firing Q&A"].entries()) {
    const [g] = await db<{ id: string }[]>`insert into communities ${db({ ...t, name, kind: "group", status: "published", position: 10 + i, description: "Weekly practice and feedback with the coaches.", ...(i === 0 ? { cover_image_url: `${IMG}/Group-1600-900-330.svg` } : {}) })} returning id`;
    await db`insert into community_channels ${db({ ...t, community_id: g!.id, name: "General", position: 0 })}`;
    if (i < 2) for (const who of [ids!.riya, ...people.slice(0, 3)]) await db`insert into community_members ${db({ ...t, community_id: g!.id, contact_id: who })}`;
  }
  for (const [days, title, location] of [[2, "Live Q&A: centering and opening", "https://meet.example.com/clay-qa"], [9, "Glaze mixing workshop (bring your notebook)", "Studio 4, Koregaon Park, Pune"]] as const) {
    await db`insert into community_events (agency_id, sub_account_id, community_id, title, description, starts_at, duration_minutes, location)
             values (${t.agency_id}, ${subAccountId}, ${ids!.general}, ${title}, 'An hour with the coaches. Bring your questions and your pots.', now() + make_interval(days => ${days}), 60, ${location})`;
  }
  return { subAccountId, email, courseId, lessonId: lessons[2]!, postId: win };
}

type Seeded = Awaited<ReturnType<typeof seed>>;
const tabs = (s: Seeded): [string, string][] => [
  ["community", `/learn/${s.subAccountId}`],
  ["post", `/learn/${s.subAccountId}/community/x/p/${s.postId}`],
  ["groups", `/learn/${s.subAccountId}/groups`],
  ["learning", `/learn/${s.subAccountId}/learning`],
  ["course", `/learn/${s.subAccountId}/c/${s.courseId}?l=${s.lessonId}`],
  ["calendar", `/learn/${s.subAccountId}/calendar`],
  ["members", `/learn/${s.subAccountId}/members`],
  ["leaderboard", `/learn/${s.subAccountId}/leaderboard`],
  ["profile", `/learn/${s.subAccountId}/account`],
  ["notifications", `/learn/${s.subAccountId}/notifications`],
  ["search", `/learn/${s.subAccountId}/search?q=bowl`],
];

async function signedIn(browser: Browser, s: Seeded, width: number) {
  const ctx = await browser.newContext(width >= 1000 ? { viewport: { width, height: 900 } } : { viewport: { width, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await images(ctx);
  const member = await ctx.newPage();
  await studentSignIn(member, s.subAccountId, s.email);
  // The onboarding pop-up and swipe nudges stay out of the shots.
  await member.evaluate(() => localStorage.setItem("asr-portal-swipe-nudged", JSON.stringify(["Portal", "Channels", "Groups", "Courses in this group"])));
  return { ctx, member };
}

test("the portal fits phones from 360 to 430px and desktop: one-row header, avatar menu, sticky tabs, no sideways scroll", async ({ page, browser }) => {
  test.setTimeout(600_000);
  const s = await seed(page);
  const postPath = (await db<{ community_id: string }[]>`select community_id from community_posts where id = ${s.postId}`)[0]!.community_id;

  for (const width of [...WIDTHS, 1280]) {
    const { ctx, member } = await signedIn(browser, s, width);
    mkdirSync(`${SHOTS}/${width}`, { recursive: true });
    for (const [name, path] of tabs(s)) {
      await member.goto(path.replace("/community/x/", `/community/${postPath}/`));
      await member.waitForLoadState("networkidle");
      const header = member.locator("header").first();
      await expect(header).toBeVisible();
      // Nothing wider than the screen.
      const over = await member.evaluate(() => {
        const w = document.documentElement.clientWidth;
        return [...document.querySelectorAll("body *")]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) return false;
            // Rows that scroll sideways on purpose clip their children.
            for (let p = el.parentElement; p; p = p.parentElement) {
              const o = getComputedStyle(p).overflowX;
              if (o === "auto" || o === "scroll" || o === "hidden" || o === "clip") return false;
            }
            return r.right > w + 1 || r.left < -1;
          })
          .slice(0, 3)
          .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)}`);
      });
      expect.soft(over, `${name} at ${width}px`).toEqual([]);
      expect.soft(await member.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name} at ${width}px scrolls sideways`).toBe(true);
      await member.screenshot({ path: `${SHOTS}/${width}/${name}.png`, fullPage: true });
    }

    // The header: one row; Sign out lives in the avatar menu; buttons are 44px.
    await member.goto(`/learn/${s.subAccountId}`);
    const bar = member.locator("[data-portal-header]");
    await expect(bar.getByRole("button", { name: "Sign out" })).toHaveCount(0);
    const row = (await bar.boundingBox())!;
    expect(row.height, `header row at ${width}px`).toBeLessThanOrEqual(64);
    for (const target of [bar.getByRole("link", { name: "Search" }), bar.getByRole("link", { name: /^Notifications/ }), bar.getByRole("button", { name: "Account menu" })]) {
      const box = (await target.boundingBox())!;
      expect(Math.min(box.width, box.height), `tap target at ${width}px`).toBeGreaterThanOrEqual(44);
    }
    await bar.getByRole("button", { name: "Account menu" }).click();
    const menu = member.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "My profile" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
    await expect(menu.getByRole("menuitemradio", { name: "Dark" })).toBeVisible();
    const m = (await menu.boundingBox())!;
    expect(m.x).toBeGreaterThanOrEqual(0);
    expect(m.x + m.width).toBeLessThanOrEqual(width + 1);
    await member.screenshot({ path: `${SHOTS}/${width}/menu.png` });
    await member.keyboard.press("Escape");

    // Sticky: after scrolling, the header and tabs are still at the top.
    await member.evaluate(() => window.scrollTo(0, 900));
    await member.waitForTimeout(200);
    const top = (await member.locator('[data-scroll-row="Portal"]').boundingBox())!;
    expect(top.y, `tabs stay on screen at ${width}px`).toBeGreaterThanOrEqual(0);
    expect(top.y).toBeLessThan(120);
    await member.screenshot({ path: `${SHOTS}/${width}/scrolled.png` });

    // The member's own theme choice: Dark, and it stays.
    if (width === 390) {
      await bar.getByRole("button", { name: "Account menu" }).click();
      await member.getByRole("menuitemradio", { name: "Dark" }).click();
      await expect(member.locator("[data-portal-theme]").first()).toHaveAttribute("data-portal-theme", "dark");
      await member.reload();
      await expect(member.locator("[data-portal-theme]").first()).toHaveAttribute("data-portal-theme", "dark");
      for (const [name, path] of tabs(s).slice(0, 5)) {
        await member.goto(path.replace("/community/x/", `/community/${postPath}/`));
        await member.waitForLoadState("networkidle");
        await member.screenshot({ path: `${SHOTS}/${width}/dark-${name}.png`, fullPage: true });
      }
      await bar.getByRole("button", { name: "Account menu" }).click();
      await member.getByRole("menuitemradio", { name: "Light" }).click();
      await expect(member.locator("[data-portal-theme]").first()).toHaveAttribute("data-portal-theme", "light");
    }

    // Sign out from the menu.
    if (width === 375) {
      await bar.getByRole("button", { name: "Account menu" }).click();
      await member.getByRole("menuitem", { name: "Sign out" }).click();
      await member.waitForURL(/signedout=1|\/learn\/[^/]+\/?(\?.*)?$/);
      await expect(member.getByRole("button", { name: "Continue with Google" }).or(member.getByRole("link", { name: "Continue with Google" }))).toBeVisible();
    }
    await ctx.close();
  }

  // The signed-out About page and sign-in, at each phone width.
  for (const width of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    await images(ctx);
    const visitor = await ctx.newPage();
    await visitor.goto(`/learn/${s.subAccountId}`);
    await visitor.waitForLoadState("networkidle");
    expect(await visitor.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await visitor.screenshot({ path: `${SHOTS}/${width}/about.png`, fullPage: true });
    // Sign in at the top jumps down to the sign-in box, past the courses, groups and events.
    await visitor.getByTestId("about-jump").getByRole("link", { name: "Sign in" }).click();
    await expect(visitor.getByRole("button", { name: "Continue with Google" }).or(visitor.getByRole("link", { name: "Continue with Google" }))).toBeInViewport();
    await ctx.close();
  }
});
