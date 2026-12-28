import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { cleanUpPlatformAdmin, db, gotoSettled, newWorkspace } from "./helpers";

// The phone's bottom tabs on the pages outside one workspace (docs/UI.md "Bottom tabs on phones"): My profile keeps the
// tabs of the agency or client account they came from; workspaces and super admin have their own. Settings pages too.
const SHOTS = join(process.cwd(), "test-results", "bottom-tabs");
mkdirSync(SHOTS, { recursive: true });
const PROFILE = ["", "/email", "/calendar", "/notifications", "/security", "/apps"].map((p) => `/account${p}`);

const bar = (p: Page) => p.getByRole("navigation", { name: "Tabs" });
const tab = (p: Page, name: string) => bar(p).getByRole("link", { name: new RegExp(`${name}$`) });
const more = (p: Page) => bar(p).getByRole("button", { name: "More" });
const labels = (p: Page) => bar(p).locator("a > span:last-child, button > span:last-child").allTextContents();

/** The bar is at the screen's edge, its labels fit, and scrolled to the end nothing of the page is under it. */
async function shows(p: Page, url: string, tabs: string[]) {
  await gotoSettled(p, url);
  await expect(bar(p), url).toBeVisible();
  expect(await labels(p), url).toEqual([...tabs, "More"]);
  await expect
    .poll(
      () =>
        p.evaluate(() => {
          window.scrollTo(0, document.documentElement.scrollHeight);
          const nav = document.querySelector("[data-bottom-tabs]")!;
          const main = document.querySelector("main")!;
          return {
            edge: Math.round(innerHeight - nav.getBoundingClientRect().bottom),
            pageEndsAbove: main.getBoundingClientRect().bottom - parseFloat(getComputedStyle(main).paddingBottom) <= nav.getBoundingClientRect().top,
            sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            tight: [...nav.children].filter((t) => t.scrollWidth > t.clientWidth).length,
          };
        }),
      { message: url },
    )
    .toEqual({ edge: 0, pageEndsAbove: true, sideways: 0, tight: 0 });
}

test("bottom tabs on My profile, settings, workspaces and super admin", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { agencyId, subAccountId, email } = await newWorkspace(page, "Everywhere");
  const agency = `/agency/${agencyId}`;
  const account = `/s/${subAccountId}`;
  const AGENCY = ["Hub", "Board", "Clients", "Meta Ads"];
  const ACCOUNT = ["Inbox", "Opportunities", "Reporting", "Chat"];
  const [me] = await db<{ id: string }[]>`select id from profiles where email = lower(${email})`;
  const ctx = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  const phone = await ctx.newPage();

  // Straight to My profile, no workspace opened in this browser yet: their only agency's tabs.
  await ctx.clearCookies({ name: "asr_last_ws" });
  await shows(phone, "/account", AGENCY);

  // From the agency: every section of My profile, More lit.
  await shows(phone, `${agency}/settings`, AGENCY);
  for (const url of PROFILE) {
    await shows(phone, url, AGENCY);
    await expect(more(phone), url).toHaveAttribute("data-active", "true");
    await expect(bar(phone).locator("[aria-current]"), url).toHaveCount(0);
  }

  // The profile form's Save, scrolled into view, is above the bar and takes the tap; typing hides the bar.
  await gotoSettled(phone, "/account");
  const save = phone.locator("main").getByRole("button", { name: /^Save/ }).first();
  await save.scrollIntoViewIfNeeded();
  const [saveBox, barBox] = [(await save.boundingBox())!, (await bar(phone).boundingBox())!];
  expect(saveBox.y + saveBox.height).toBeLessThanOrEqual(barBox.y);
  await phone.screenshot({ path: join(SHOTS, "profile.png") });
  const name = phone.locator('main input[name="fullName"]');
  await name.focus();
  await expect(bar(phone)).toBeHidden();
  await name.blur();
  await expect(bar(phone)).toBeVisible();
  await save.tap();
  await expect(phone.getByText("Profile saved.").first()).toBeVisible();

  // The menu opens over the bar: what's on top at the bar's place is the drawer or its backdrop.
  await more(phone).tap();
  const menu = phone.getByRole("dialog", { name: "Menu" });
  await expect(menu).toBeVisible();
  expect(await phone.evaluate(() => [20, innerWidth - 20].map((x) => !!document.elementFromPoint(x, innerHeight - 20)?.closest("[data-bottom-tabs]")))).toEqual([false, false]);
  await menu.getByRole("button", { name: "Close menu" }).tap();
  await expect(menu).toHaveCount(0);
  await tab(phone, "Board").tap();
  await phone.waitForURL(new RegExp(`${agency}/board`));
  await expect(tab(phone, "Board")).toHaveAttribute("aria-current", "page");

  // From the client account: its settings, then My profile with its tabs.
  for (const p of ["/profile", "/settings/email", "/settings/ai", "/team"]) await shows(phone, `${account}${p}`, ACCOUNT);
  await shows(phone, "/account/security", ACCOUNT);
  await tab(phone, "Opportunities").tap();
  await phone.waitForURL(new RegExp(`${account}/opportunities`));

  // Never from 768px up.
  await gotoSettled(phone, "/account");
  await phone.setViewportSize({ width: 768, height: 900 });
  await expect(bar(phone)).toBeHidden();
  await phone.setViewportSize({ width: 375, height: 740 });

  // Someone with none of the tabs' items still has More.
  const [role] = await db<{ id: string }[]>`insert into roles (level, agency_id, name, is_system, cloned_from, rank) select level, ${agencyId}, 'No tabs', false, id, rank from roles where key = 'agency_owner' and agency_id is null returning id`;
  await db`insert into role_permissions (role_id, permission_key) select ${role!.id}, rp.permission_key from role_permissions rp join roles r on r.id = rp.role_id where r.key = 'agency_owner' and r.agency_id is null and rp.permission_key <> all(${["chat", "board", "clients", "meta_ads"].map((s) => `agency_sections.${s}`)})`;
  const [old] = await db<{ role_id: string | null }[]>`select role_id from memberships where user_id = ${me!.id} and agency_id = ${agencyId} and sub_account_id is null`;
  await db`update memberships set role_id = ${role!.id} where user_id = ${me!.id} and agency_id = ${agencyId} and sub_account_id is null`;
  await shows(phone, `${agency}/team`, []);
  await db`update memberships set role_id = ${old!.role_id} where user_id = ${me!.id} and agency_id = ${agencyId} and sub_account_id is null`;

  // Super admin and the workspace chooser: the home sidebar's own tabs.
  await db`insert into platform_admins (user_id, role) values (${me!.id}, 'owner')`;
  try {
    const HOME = ["Workspaces", "Agencies", "Revenue", "Support"];
    for (const [url, lit] of [["/workspaces", "Workspaces"], ["/admin", "Agencies"], ["/admin/revenue", "Revenue"], ["/admin/support", "Support"]] as const) {
      await shows(phone, url, HOME);
      await expect(tab(phone, lit), url).toHaveAttribute("aria-current", "page");
    }
    await phone.screenshot({ path: join(SHOTS, "admin.png") });
  } finally {
    await cleanUpPlatformAdmin(me!.id);
  }

  // Signed out: no app navigation.
  const out = await browser.newContext({ viewport: { width: 375, height: 740 } });
  const visitor = await out.newPage();
  await visitor.goto("/login");
  await expect(bar(visitor)).toHaveCount(0);
  await out.close();
  await ctx.close();
});
