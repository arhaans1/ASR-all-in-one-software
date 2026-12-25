import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// Every member portal page is readable on every kind of theme (docs/PORTAL-THEME.md "The content canvas"): a floral
// cream wallpaper, a dark portal over a picture and a pale yellow brand. On each page: the text sits on the frosted
// canvas or a card, never on the wallpaper; its measured contrast is at least 4.5:1 (7:1 for headings); it is at least
// 13px (12px for badges and counts); and nothing scrolls sideways at 390, 768, 1024 or 1280.
const SHOTS = process.env.PORTAL_SHOTS ?? "test-results/portal-readability";
const WIDTHS = [1280, 1024, 768, 390];

const floral = (bg: string, a: string, b: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><rect width="160" height="160" fill="${bg}"/><g fill="${a}"><circle cx="30" cy="30" r="12"/><circle cx="48" cy="38" r="12"/><circle cx="32" cy="50" r="12"/><circle cx="112" cy="108" r="14"/><circle cx="132" cy="120" r="14"/></g><g fill="none" stroke="${b}" stroke-width="5"><path d="M20 120q30-40 60-10t50-40"/><path d="M90 20q20 30 50 10"/></g></svg>`;
const THEMES = {
  floral: { preset: "warm-beige", colors: { bg: "#f5ecdc" }, background: { type: "image", imageUrl: "https://wallpaper.example.com/floral.svg", tile: true } },
  dark: { preset: "futuristic-dark", colors: { muted: "#64748b" }, background: { type: "image", imageUrl: "https://wallpaper.example.com/night.svg", tile: true } },
  yellow: { preset: "crisp-white", colors: { primary: "#facc15", primaryFg: "#1c1917", muted: "#a3a3a3", link: "#eab308" } },
};

async function seed(page: Page) {
  const { subAccountId } = await newWorkspace(page, "Readable");
  const [s] = await db<{ agency_id: string }[]>`select agency_id from sub_accounts where id = ${subAccountId}`;
  const t = { agency_id: s!.agency_id, sub_account_id: subAccountId };
  const portal = { ...t, portal_id: subAccountId };
  const add = async (table: string, row: Record<string, unknown>) => (await db<{ id: string }[]>`insert into ${db(table)} ${db({ ...t, ...row })} returning *`)[0]!.id;
  const email = `${unique("anya")}@gmail.com`;
  const anya = await add("contacts", { first_name: "Anya", last_name: "Rao", email });
  const kabir = await add("contacts", { first_name: "Kabir", last_name: "Shah", email: `${unique("kabir")}@example.com` });

  const course = await add("courses", { title: "The Inner Tribe Foundations", description: "Six weeks of small daily practices, with a live call every Sunday.", status: "published" });
  const other = await add("courses", { title: "Breath and Rest", description: "A short course for better sleep.", status: "published" });
  await add("courses", { title: "Deep Practice", description: "For members of the paid programme.", status: "published" });
  for (const [c, k] of [[course, anya], [other, anya], [course, kabir]] as const) await add("course_enrollments", { course_id: c, contact_id: k });
  let lesson = "";
  for (const [i, m] of ["Week 1: Arrive", "Week 2: Listen"].entries()) {
    const mod = await add("course_modules", { course_id: course, title: m, position: i });
    for (const [j, title] of ["Welcome and how this works", "Your first practice"].entries()) {
      const id = await add("course_lessons", { course_id: course, module_id: mod, title, position: j, body: "Sit somewhere quiet. Watch the video, then write three lines about what you noticed." });
      lesson ||= id;
    }
  }

  const [{ id: general }] = (await db<{ id: string }[]>`select id from communities where sub_account_id = ${subAccountId} and kind = 'general'`) as [{ id: string }];
  const channel = await add("community_channels", { community_id: general, name: "Introductions", icon: "hand", description: "Say hello and tell us where you are.", position: 1 });
  let post = "";
  for (const [author, title] of [[kabir, "Hello from Pune"], [null, "Start here"], [anya, "My first week"]] as const)
    post = await add("community_posts", { community_id: general, channel_id: channel, author_contact_id: author, title, body: "I sat for ten minutes every morning this week. #wins\n\nIt was harder than I thought, and better." });
  await add("community_comments", { post_id: post, author_contact_id: kabir, body: "Lovely to read this, well done!" });
  const group = await add("communities", { name: "Sunday Circle", kind: "group", status: "published", position: 10, description: "Weekly practice and feedback." });
  await add("community_channels", { community_id: group, name: "General", position: 0 });
  await add("community_members", { community_id: group, contact_id: anya });

  let event = "";
  for (const [title, days, extra] of [
    ["Sunday live call", 2, { series_label: "Weekly calls", rsvp_enabled: true }],
    ["Question hour with the coaches", 9, {}],
    ["Opening call", -7, { replay_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }],
  ] as const) {
    const id = await add("community_events", { community_id: general, title, description: "Bring a notebook and one question about your week.", starts_at: new Date(Date.now() + days * 86_400_000), duration_minutes: 60, ...extra });
    event ||= id;
  }

  const badge = await add("community_badges", { ...portal, name: "Early Bird", description: "Joined in the first week", icon: "flame", color: "#fbbf24", criteria: "manual" });
  await add("community_member_badges", { ...portal, badge_id: badge, contact_id: kabir, automatic: false });
  const tier = await add("community_tiers", { ...portal, name: "Gold", rank: 1, badge_label: "Gold", badge_color: "#fde047" });
  for (const k of [anya, kabir]) await db`insert into community_member_tiers ${db({ ...portal, contact_id: k, tier_id: tier })}`;
  await add("community_point_rewards", { ...portal, name: "Bonus badge", description: "For steady practice.", min_points: 50, reward_type: "badge", badge_id: badge });
  await add("community_journey_steps", { ...portal, phase_name: "Settle in", title: "Introduce yourself", description: "Post in Introductions.", position: 0 });
  await add("community_journey_steps", { ...portal, phase_name: "Practise", title: "Join one live call", description: "Any Sunday.", position: 1 });
  const today = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const challenge = await add("community_challenges", { ...portal, title: "Seven quiet mornings", description: "Ten minutes a day for a week.", status: "published", starts_on: today, days: 7 });
  for (const day of [1, 2]) await add("community_challenge_tasks", { challenge_id: challenge, day, title: "Sit for ten minutes", description: "Anywhere quiet.", position: 0 });
  await db`insert into community_apps ${db({ ...portal, name: "Habit tracker", slug: "habit-tracker", status: "published", html: "<p>Hello</p>", js: "" })}`;
  await db`insert into community_engagement_settings ${db({ ...portal, widgets: db.json({ hero: { enabled: true, title: "Welcome week", body: "Start with a hello.", ctaLabel: "See challenges", ctaUrl: "/challenges" }, countdown: { enabled: true }, events: { enabled: true } }) as never, recordings_page: true })}
           on conflict (portal_id) do update set widgets = excluded.widgets, recordings_page = excluded.recordings_page`;
  return { t, subAccountId, email, anya, kabir, course, lesson, group, channel, general, post, event, challenge };
}

/** What can't be read on the open page (runs in the browser). `sheet` counts the canvases, so a page without one shows. */
const audit = (page: Page) =>
  page.evaluate(() => {
    type C = [number, number, number, number];
    const ctx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
    const cache = new Map<string, C>();
    const parse = (css: string): C => {
      let c = cache.get(css);
      if (!c) {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        cache.set(css, (c = [d[0]!, d[1]!, d[2]!, d[3]! / 255]));
      }
      return c;
    };
    const over = (a: C, b: C): C => [0, 1, 2].map((i) => a[i]! * a[3] + b[i]! * (1 - a[3])).concat(1) as C;
    const lum = (c: C) => [0.2126, 0.7152, 0.0722].reduce((n, w, i) => n + w * ((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))(c[i]! / 255), 0);
    const ratio = (a: C, b: C) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    const wallpaper: C = parse(getComputedStyle(document.querySelector("[data-portal-canvas]")!).backgroundColor);
    const pictures = Array.from(document.querySelectorAll("img,video,iframe,canvas")).map((el) => ({ el, r: el.getBoundingClientRect() })).filter((x) => x.r.width > 40 && x.r.height > 40);
    const out = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent!.trim();
      const el = n.parentElement!;
      if (!text || !/[\p{L}\p{N}]/u.test(text) || el.closest("script,style,noscript,option,.sr-only,[aria-hidden=true],[hidden],:disabled,svg")) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      // Menus have their own colours and check (docs/PORTAL-THEME.md "Menu styling").
      if (el.closest("[data-portal-sidebar],[data-portal-header],#portal-drawer,[data-portal-bottom-tabs]")) continue;
      const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
      const s = getComputedStyle(el);
      const size = parseFloat(s.fontSize);
      // Counts, badges and the small label over a card count as notes.
      const heading = !!el.closest("h1,h2") && size >= 16 && !/^[\d/]+$/.test(text);
      const what = `"${text.slice(0, 40)}" (${size}px)`;
      const layers: C[] = [];
      let alpha = 1;
      let ground: "solid" | "picture" | "wallpaper" = "wallpaper";
      for (let p: Element | null = el; p; p = p.parentElement) {
        const ps = getComputedStyle(p);
        alpha *= parseFloat(ps.opacity);
        if (p.matches("[data-portal-canvas]")) break;
        const bg = parse(ps.backgroundColor);
        if (ps.backgroundImage !== "none" && bg[3] < 1) { ground = "picture"; break; }
        if (bg[3] > 0) layers.push(bg);
        if (bg[3] === 1) { ground = "solid"; break; }
        if (p.matches(".portal-sheet")) {
          layers.push(parse(getComputedStyle(p, "::before").backgroundColor));
          ground = "solid";
          break;
        }
        if (bg[3] >= 0.85) { ground = "solid"; break; }
      }
      if (ground === "picture" || pictures.some((x) => !x.el.contains(el) && cx > x.r.left && cx < x.r.right && cy > x.r.top && cy < x.r.bottom)) continue;
      if (ground === "wallpaper") { out.add(`on the wallpaper: ${what}`); continue; }
      const back = layers.reduceRight((b, l) => over(l, b), wallpaper);
      const ink = parse(s.color);
      const got = ratio(over([ink[0], ink[1], ink[2], ink[3] * alpha], back), back);
      // Headings on a filled button or banner keep the button's rule.
      const onFill = Math.abs(lum(back) - lum(wallpaper)) > 0.35 || !heading;
      const need = onFill ? 4.5 : 7;
      if (got < need) out.add(`${got.toFixed(2)}:1, needs ${need}: ${what}`);
      if (size < 12 || (size < 13 && Number(s.fontWeight) < 700)) out.add(`too small: ${what}`);
    }
    return { problems: [...out], sheets: document.querySelectorAll("[data-portal-sheet]").length };
  });

test("every member portal page is readable on a wallpaper, a dark and a pale-brand theme", async ({ page, browser }) => {
  test.setTimeout(420_000);
  const s = await seed(page);
  mkdirSync(SHOTS, { recursive: true });
  const routes: Record<string, string> = {
    feed: "", channel: `?c=${s.channel}`, post: `/community/${s.general}/p/${s.post}`, learning: "/learning", course: `/c/${s.course}`, lesson: `/c/${s.course}?l=${s.lesson}`,
    calendar: "/calendar", completed: "/calendar?tab=completed", event: `/calendar/${s.event}`, leaderboard: "/leaderboard", members: "/members", member: `/members/${s.kabir}`,
    recordings: "/recordings", rewards: "/rewards", challenges: "/challenges", challenge: `/challenges/${s.challenge}`, journey: "/journey", apps: "/apps",
    saved: "/saved", notifications: "/notifications", search: "/search?q=week", account: "/account", groups: "/groups", group: `/groups/${s.group}`,
  };
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  await ctx.route("https://wallpaper.example.com/**", (r) =>
    r.fulfill({ contentType: "image/svg+xml", body: r.request().url().includes("night") ? floral("#0b1020", "#f8fafc", "#4f46e5") : floral("#f5ecdc", "#c98b6b", "#7a8f5a") }),
  );
  const first = await ctx.newPage();
  await studentSignIn(first, s.subAccountId, s.email);
  const found: string[] = [];
  for (const [theme, spec] of Object.entries(THEMES)) {
    await db`insert into portal_settings ${db({ ...s.t, portal_id: s.subAccountId, theme: db.json(spec) as never })} on conflict (portal_id) do update set theme = excluded.theme`;
    const left = Object.entries(routes);
    // Three pages at a time: each is loaded once and measured at every width.
    await Promise.all(
      [0, 1, 2].map(async () => {
        const p = await ctx.newPage();
        for (let next = left.shift(); next; next = left.shift()) {
          const [name, path] = next;
          await p.setViewportSize({ width: 1280, height: 900 });
          const res = await p.goto(`/learn/${s.subAccountId}${path}`);
          expect(res!.status(), name).toBe(200);
          await expect(p.locator("[data-portal-canvas]").first()).toBeVisible();
          for (const width of WIDTHS) {
            await p.setViewportSize({ width, height: width < 700 ? 844 : 1000 });
            await p.waitForTimeout(150);
            const at = `${theme} ${name} ${width}`;
            const { problems, sheets } = await audit(p);
            if (!sheets) found.push(`${at}: no canvas`);
            found.push(...problems.map((x) => `${at}: ${x}`));
            const extra = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            if (extra > 0) found.push(`${at}: scrolls sideways by ${extra}px`);
            if (process.env.PORTAL_SHOTS || ["feed", "learning", "calendar"].includes(name)) await p.screenshot({ path: `${SHOTS}/${name}-${theme}-${width}.png`, fullPage: true });
          }
        }
        await p.close();
      }),
    );
  }
  expect([...new Set(found)].sort()).toEqual([]);
  await ctx.close();
});
