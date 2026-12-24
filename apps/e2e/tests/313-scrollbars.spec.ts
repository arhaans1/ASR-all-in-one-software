import { chromium, expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { BOOKING_BASE_CSS } from "../../../packages/core/src/page-tree/booking-look";
import { PORTAL_PRESETS } from "../../../packages/core/src/portal-theme";
import { APP_URL } from "../servers/env";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// Scrollbars (docs/UI.md "Scrollbars"): thin, on a clear track and in the theme's own colour, in the app (light and dark)
// and in the member portal (page, sidebar, right rail, the Upcoming events row); none on tab strips. Playwright hides
// scrollbars, so this starts a browser that draws them. Set SCROLLBAR_SHOTS to a folder to keep screenshots.
const SHOTS = process.env.SCROLLBAR_SHOTS;
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

/** The room a scrollbar takes on each side of a box, and its colours as the browser worked them out. */
const bars = (box: Locator) =>
  box.evaluate((el) => {
    const s = getComputedStyle(el);
    const root = el === document.documentElement;
    const thumb = getComputedStyle(el, "::-webkit-scrollbar-thumb");
    return {
      side: root ? innerWidth - el.clientWidth : (el as HTMLElement).offsetWidth - el.clientWidth - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth),
      bottom: root ? innerHeight - el.clientHeight : (el as HTMLElement).offsetHeight - el.clientHeight - parseFloat(s.borderTopWidth) - parseFloat(s.borderBottomWidth),
      thumb: thumb.backgroundColor,
      radius: thumb.borderTopLeftRadius,
      track: getComputedStyle(el, "::-webkit-scrollbar-track").backgroundColor,
    };
  });

/** "color(srgb r g b / a)" (how Chrome reports a color-mix with transparent) as "#rrggbb a". */
const hexAlpha = (color: string) => {
  const [r, g, b, a] = (color.match(/[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
  return `#${[r, g, b].map((v) => Math.round((v ?? 0) * 255).toString(16).padStart(2, "0")).join("")} ${a}`;
};

test("scrollbars are thin and in the theme's colour, in the app and in the member portal", async () => {
  test.setTimeout(240_000);
  const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"], ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}) });
  try {
    const page = await browser.newPage({ baseURL: APP_URL, viewport: { width: 1280, height: 420 }, colorScheme: "light" });
    const { subAccountId } = await newWorkspace(page, "Bars");

    // The app: its sidebar, light then dark; the tab strip has none.
    await page.goto(`/s/${subAccountId}/contacts`);
    const nav = page.locator('[data-safe-area="side"] .overflow-y-auto').first();
    await expect(nav).toBeVisible();
    for (const [scheme, ink] of [["light", "#111318"], ["dark", "#f3f4f6"]] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const b = await bars(nav);
      expect(b).toMatchObject({ side: 6, bottom: 0, radius: "999px", track: "rgba(0, 0, 0, 0)" });
      expect(hexAlpha(b.thumb)).toBe(`${ink} 0.18`);
      await shot(page, `app-${scheme}`);
    }

    // A big page stays quick: a rule that searched the whole page once per element took over 30 s here, now well under 1 s.
    const ms = await page.evaluate(() => {
      const box = document.body.appendChild(document.createElement("div"));
      box.innerHTML = "<p><span></span></p>".repeat(6000);
      const start = performance.now();
      for (const el of box.querySelectorAll("*")) void getComputedStyle(el, "::before").content;
      const took = performance.now() - start;
      box.remove();
      return took;
    });
    expect(ms).toBeLessThan(5000);

    // The booking calendar's own look (the block's `look` sets these variables) wins over the app's.
    await page.evaluate((css) => {
      const style = document.head.appendChild(document.createElement("style"));
      style.textContent = css;
      document.body.insertAdjacentHTML("beforeend", '<div class="asr-bk-scroll" data-bk-probe style="--bk-sb-w:10px;--bk-sb-thumb:#ff0000;--bk-sb-track:#00ff00;--bk-sb-r:3px;height:50px;overflow-y:auto"><div style="height:500px"></div></div>');
    }, BOOKING_BASE_CSS);
    expect(await bars(page.locator("[data-bk-probe]"))).toMatchObject({ side: 10, thumb: "rgb(255, 0, 0)", track: "rgb(0, 255, 0)", radius: "3px" });

    // The portal, with enough in it to scroll everywhere.
    const [account] = await db<{ agency_id: string }[]>`select agency_id from sub_accounts where id = ${subAccountId}`;
    const t = { agency_id: account!.agency_id, sub_account_id: subAccountId };
    const email = `${unique("riya")}@example.com`;
    const [riya] = await db<{ id: string }[]>`insert into contacts ${db({ ...t, first_name: "Riya", last_name: "Das", email })} returning id`;
    const [course] = await db<{ id: string }[]>`insert into courses ${db({ ...t, title: "Pottery", status: "published" })} returning id`;
    await db`insert into course_enrollments ${db({ ...t, course_id: course!.id, contact_id: riya!.id })}`;
    await db`insert into communities ${db({ ...t, name: "Community", kind: "general", status: "published" })} on conflict do nothing`;
    const [general] = await db<{ id: string }[]>`select id from communities where sub_account_id = ${subAccountId} and kind = 'general'`;
    for (let i = 0; i < 12; i++) await db`insert into community_channels ${db({ ...t, community_id: general!.id, name: `Channel ${i + 1}`, position: i + 1 })}`;
    for (let i = 0; i < 6; i++) {
      await db`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at, duration_minutes)
               values (${t.agency_id}, ${subAccountId}, ${general!.id}, ${`Live session ${i + 1}`}, now() + make_interval(days => ${i + 2}), 60)`;
    }

    await db`insert into community_engagement_settings ${db({ ...t, portal_id: subAccountId, widgets: db.json({ events: { enabled: true } }) })}
             on conflict (portal_id) do update set widgets = excluded.widgets`;

    const member = await browser.newPage({ baseURL: APP_URL, viewport: { width: 1280, height: 420 }, colorScheme: "dark" });
    await studentSignIn(member, subAccountId, email);
    for (const preset of ["warm-beige", "futuristic-dark"] as const) {
      const theme = PORTAL_PRESETS[preset];
      await db`insert into portal_settings ${db({ ...t, theme: db.json(theme as never) })} on conflict (portal_id) do update set theme = excluded.theme`;
      await member.goto(`/learn/${subAccountId}`);
      const rail = member.locator("[data-portal-rail]");
      const row = member.locator("[data-events-carousel] ul");
      await expect(row).toBeVisible();
      for (const [name, box, want] of [
        ["page", member.locator("html"), { side: 6, bottom: 0 }],
        ["sidebar", member.locator("[data-portal-sidebar]"), { side: 6, bottom: 0 }],
        ["rail", rail, { side: 6, bottom: 0 }],
        ["events", row, { side: 0, bottom: 6 }],
      ] as const) {
        const b = await bars(box);
        expect.soft(b, `${preset} ${name}`).toMatchObject({ ...want, radius: "999px", track: "rgba(0, 0, 0, 0)" });
        expect.soft(hexAlpha(b.thumb), `${preset} ${name}`).toBe(`${theme.colors.primary} 0.32`);
      }
      await shot(member, `portal-${preset}`);
      await row.scrollIntoViewIfNeeded();
      await shot(member, `portal-${preset}-events`);
      await member.goto(`/learn/${subAccountId}/search?q=session`);
      expect(await bars(member.locator("[data-search-tabs]"))).toMatchObject({ side: 0, bottom: 0 });
    }
  } finally {
    await browser.close();
  }
});
