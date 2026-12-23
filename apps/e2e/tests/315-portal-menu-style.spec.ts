import { expect, test, type Locator } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { db, newWorkspace, setPortalTheme, studentSignIn, unique } from "./helpers";

// docs/PORTAL-THEME.md "Menu styling": the portal's left menu sits on a card with darker, bolder text on every theme
// (a dark card on a dark one); the Design tab changes each menu with a live preview and a contrast warning, keeps it as
// a draft until it's published, and resets it; and the largest text in a wide font, long channel names and long menu
// tabs never break the layout. Screenshots go to test-results/portal-menus.
const SHOTS = process.env.PORTAL_SHOTS ?? "test-results/portal-menus";
/** The label shows its whole text: a fraction of a pixel short already cuts a letter ("Fe…"). */
const whole = (l: Locator) =>
  l.evaluate((e) => {
    const text = document.createRange();
    text.selectNodeContents(e);
    return text.getBoundingClientRect().width <= e.getBoundingClientRect().width + 0.02;
  });
const css = (l: Locator, prop: string) => l.evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), prop);

test("Portal menus: readable by default, styled from the Design tab, and tidy at the largest sizes", async ({ page, browser }) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  const { subAccountId } = await newWorkspace(page, "Menus");
  const [t] = await db<{ agency_id: string; sub_account_id: string }[]>`select agency_id, id as sub_account_id from sub_accounts where id = ${subAccountId}`;
  const email = `${unique("riya")}@gmail.com`;
  const [course] = await db<{ id: string }[]>`insert into courses ${db({ ...t!, title: "Pottery", status: "published" })} returning id`;
  const [riya] = await db<{ id: string }[]>`insert into contacts ${db({ ...t!, first_name: "Riya", email })} returning id`;
  await db`insert into course_enrollments ${db({ ...t!, course_id: course!.id, contact_id: riya!.id })}`;
  await db`insert into communities ${db({ ...t!, name: "Community", kind: "general", status: "published" })} on conflict do nothing`;
  const [general] = await db<{ id: string }[]>`select id from communities where sub_account_id = ${subAccountId} and kind = 'general'`;
  const LONG = "Announcements and very important updates for everyone 2026";
  await db`insert into community_channels ${db({ ...t!, community_id: general!.id, name: LONG, position: 1 })}`;
  const [group] = await db<{ id: string }[]>`insert into communities ${db({ ...t!, name: "Thursday Evening Advanced Studio Practice Group", kind: "group", status: "published", position: 10 })} returning id`;
  await db`insert into community_members ${db({ ...t!, community_id: group!.id, contact_id: riya!.id })}`;
  await db`insert into portal_settings (agency_id, sub_account_id, portal_id, menu_tabs) values (${t!.agency_id}, ${subAccountId}, ${subAccountId},
           ${db.json([{ label: "Book a coaching call", url: "https://example.com/a", new_tab: true }, { label: "Resources and more", url: "https://example.com/b", new_tab: true }, { label: "Shop", url: "https://example.com/c", new_tab: true }])})
           on conflict (portal_id) do update set menu_tabs = excluded.menu_tabs`;

  // ── Defaults, on a portal that never had a theme and on a dark one ──
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const m = await ctx.newPage();
  await studentSignIn(m, subAccountId, email);
  const base = `/learn/${subAccountId}`;
  const card = m.locator("[data-portal-menu-card]");
  const members = card.getByRole("link", { name: "Members" });
  const channel = card.getByRole("link", { name: LONG });
  const strip = m.locator("[data-portal-top-menu]");
  const open = async (name: string) => {
    await m.goto(base);
    await expect(card).toBeVisible();
    await m.evaluate(() => document.fonts.ready);
    await m.screenshot({ path: `${SHOTS}/${name}.png` });
  };
  await open("1440-default");
  expect(await css(card, "background-color")).toBe("rgb(255, 255, 255)");
  expect(await css(card, "border-top-left-radius")).toBe("16px");
  expect(await css(members, "color")).toBe("rgb(0, 0, 0)");
  expect(await css(members, "font-size")).toBe("15px");
  expect(await css(channel, "font-size")).toBe("14px");
  for (const item of [members, channel, strip.getByRole("link", { name: "Courses" })]) expect(await css(item, "font-weight")).toBe("600");
  await setPortalTheme(subAccountId, "futuristic-dark");
  await open("1440-dark");
  expect(await css(card, "background-color")).toBe("rgb(17, 19, 25)");
  expect(await css(members, "color")).toBe("rgb(241, 243, 248)");
  await setPortalTheme(subAccountId, null);

  // ── The Design tab: live preview, a contrast warning, a draft, publish ──
  await page.goto(`/s/${subAccountId}/learning/design`);
  const left = page.locator('[data-menu-fields="left"]');
  const top = page.locator('[data-menu-fields="top"]');
  const preview = page.getByTestId("theme-preview");
  const warning = page.locator("[data-menu-contrast-warning]");
  await expect(warning).toHaveCount(0);
  await left.locator('[data-menu-field="color"]').fill("#dddddd");
  await expect(warning).toContainText("Left menu: text on its background");
  expect(await css(preview.locator('.portal-menu-card .portal-menu-item:not([aria-current])').first(), "color")).toBe("rgb(221, 221, 221)");
  await left.locator('[data-menu-field="backgroundColor"]').fill("#1b2559");
  await expect(warning).toHaveCount(0);
  await left.locator('[data-menu-field="size"]').fill("18");
  await left.locator('[data-menu-field="font"]').selectOption("Montserrat");
  await left.getByLabel("Italic").check();
  await top.locator('[data-menu-field="size"]').fill("17");
  await top.locator('[data-menu-field="font"]').selectOption("Montserrat");
  await top.getByLabel("Show a box behind the tabs").check();
  for (const fields of [left, top]) expect(await fields.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await page.locator("[data-menu-style]").screenshot({ path: `${SHOTS}/design-controls.png` });
  await preview.screenshot({ path: `${SHOTS}/design-preview.png` });
  await page.getByTestId("save-menus").click();
  await expect(page.locator('[data-draft-change="theme"]')).toContainText("menu styling");
  await open("1440-still-draft");
  expect(await css(card, "background-color")).toBe("rgb(255, 255, 255)");
  await page.getByTestId("publish-all").click();
  await expect(page.getByTestId("community-draft-none")).toBeVisible();

  // ── Published: the largest text in a wide font, on one line and inside its card at every width ──
  for (const width of [1440, 1280, 1100, 1024]) {
    await m.setViewportSize({ width, height: 900 });
    await open(`${width}-largest`);
    const header = (await m.locator("[data-portal-header]").boundingBox())!;
    const search = (await m.locator("[data-portal-header]").getByRole("link", { name: "Search" }).boundingBox())!;
    const box = (await strip.boundingBox())!;
    expect(header.height, `${width}: one line`).toBe(64);
    expect(box.height, `${width}: one line`).toBeLessThanOrEqual(48);
    expect(box.x + box.width, `${width}: clear of the search button`).toBeLessThanOrEqual(search.x);
    for (const name of ["Feed", "Courses", "Events", "Leaderboard"]) {
      const label = strip.getByRole("link", { name }).locator(".portal-menu-label");
      expect(await whole(label), `${width}: ${name} isn't cut`).toBe(true);
    }
    expect(await strip.evaluate((e) => [...e.children].every((c) => c.getBoundingClientRect().right <= e.getBoundingClientRect().right + 1)), `${width}: inside the box`).toBe(true);
    expect(await card.evaluate((e) => e.scrollWidth <= e.clientWidth), `${width}: left menu`).toBe(true);
    expect((await channel.boundingBox())!.height).toBeLessThanOrEqual(44);
    expect(await css(channel.locator(".portal-menu-label"), "text-overflow")).toBe("ellipsis");
    expect(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  // Every menu tab is still reachable where they don't all fit.
  await strip.getByText("More", { exact: true }).click();
  for (const name of ["Book a coaching call", "Resources and more", "Shop"]) await expect(strip.getByRole("link", { name })).toBeVisible();
  await m.screenshot({ path: `${SHOTS}/1024-more.png` });
  expect(await css(card, "background-color")).toBe("rgb(27, 37, 89)");
  expect(await css(members, "font-style")).toBe("italic");
  await ctx.close();

  // ── Phones ──
  for (const width of [390, 320]) {
    const phone = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true });
    const p = await phone.newPage();
    await studentSignIn(p, subAccountId, email);
    await p.goto(base);
    const tabs = p.locator("[data-portal-bottom-tabs]");
    await expect(tabs).toBeVisible();
    await p.evaluate(() => document.fonts.ready);
    const tidy = async (font: string) => {
      for (const name of ["Feed", "Courses", "Events", "Leaderboard"]) {
        const link = tabs.getByRole("link", { name });
        const box = (await link.boundingBox())!;
        expect(Math.min(box.width, box.height), `${width}, ${font}: ${name} is easy to tap`).toBeGreaterThanOrEqual(44);
        expect(await whole(link.locator(".portal-menu-label")), `${width}, ${font}: ${name} isn't cut`).toBe(true);
      }
      expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    };
    await tidy("Montserrat");
    await p.screenshot({ path: `${SHOTS}/${width}.png` });
    await p.locator("[data-portal-header]").getByRole("button", { name: "Open menu" }).click();
    const drawer = p.locator("#portal-drawer");
    await expect(drawer).toBeVisible();
    expect(await css(drawer, "background-color")).toBe("rgb(27, 37, 89)");
    expect(await drawer.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await p.screenshot({ path: `${SHOTS}/${width}-drawer.png`, animations: "disabled" });
    // A wide fallback font, as before the theme's font has loaded.
    await p.addStyleTag({ content: ".portal-menu-bar .portal-menu-item { font-family: monospace !important }" });
    await tidy("fallback");
    await phone.close();
  }

  // ── Reset: one click puts one menu back, in the draft; the other keeps its styling ──
  await page.reload();
  await page.getByTestId("reset-menu-left").click();
  await expect(page.locator('[data-draft-change="theme"]')).toBeVisible();
  await expect(left.locator('[data-menu-field="size"]')).toHaveValue("15");
  await expect(top.locator('[data-menu-field="size"]')).toHaveValue("17");
  await page.getByTestId("reset-menus").click();
  await expect(top.locator('[data-menu-field="size"]')).toHaveValue("15");
  await page.getByTestId("publish-all").click();
  await expect(page.getByTestId("community-draft-none")).toBeVisible();
  const [after] = await db<{ theme: unknown }[]>`select theme from portal_settings where portal_id = ${subAccountId}`;
  expect(after?.theme ?? null).toBeNull();
});
