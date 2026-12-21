import { expect, test, type Browser } from "@playwright/test";
import { db } from "./helpers";

/**
 * The most-used pages at phone width (390px), with the data the flows above created: nothing may be wider
 * than the screen (a page that scrolls sideways on a phone). Runs after specs 02–05 (same database).
 */
const owner = async (agencyPrefix: string) =>
  (await db`select p.email, s.id as sub from agencies a join agency_members m on m.agency_id = a.id join profiles p on p.id = m.user_id
    join sub_accounts s on s.agency_id = a.id where a.name like ${agencyPrefix + " Agency%"} order by a.created_at desc limit 1`)[0];

async function phoneAs(browser: Browser, email: string) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto("/login?method=password");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("e2e-password-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  return page;
}

async function expectFits(page: import("@playwright/test").Page, url: string) {
  await page.goto(url);
  await page.waitForLoadState("networkidle").catch(() => {});
  const { scroll, width, widest } = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    let widest = "";
    let right = width;
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const r = el.getBoundingClientRect();
      if (r.width && r.right > right) [right, widest] = [r.right, `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 80)}`];
    }
    return { scroll: document.documentElement.scrollWidth, width, widest };
  });
  expect(scroll, `${url} is ${scroll}px wide on a ${width}px screen (widest: ${widest})`).toBeLessThanOrEqual(width);
}

/** A flow's pages, or null while the spec that creates its data hasn't run yet (specs run on two workers). */
const flows: [string, (sub: string) => Promise<string[] | null>][] = [
  ["Funnel", async (sub) => {
    const [c] = await db`select id from contacts where sub_account_id = ${sub} limit 1`;
    const [f] = await db`select id from funnels where sub_account_id = ${sub} limit 1`;
    if (!c || !f) return null;
    return [`/s/${sub}/contacts`, `/s/${sub}/contacts/${c.id}`, `/s/${sub}/opportunities`, `/s/${sub}/funnels`, `/s/${sub}/funnels/${f.id}`, `/s/${sub}/automations`, `/s/${sub}/forms`, `/s/${sub}/dashboard`];
  }],
  ["Booking", async (sub) => [`/s/${sub}/calendars?tab=calendar`, `/s/${sub}/calendars?tab=calendar&view=month`, `/s/${sub}/calendars?tab=list&range=all`, `/s/${sub}/calendars?tab=calendars`]],
  ["Shop", async (sub) => [`/s/${sub}/payments`, `/s/${sub}/payments/invoices`, `/s/${sub}/payments/revenue`, `/s/${sub}/payments/transactions`]],
  ["Inbox", async (sub) => {
    const [c] = await db`select id from conversations where sub_account_id = ${sub} limit 1`;
    if (!c) return null;
    return [`/s/${sub}/conversations?c=${c.id}`, `/s/${sub}/pages`, `/s/${sub}/settings`];
  }],
];

for (const [kind, urls] of flows) {
  test(`phone width: ${kind.toLowerCase()} pages fit the screen`, async ({ browser }) => {
    const o = await owner(kind);
    test.skip(!o, `run the ${kind} flow first`);
    const list = await urls(o!.sub);
    test.skip(!list, `run the ${kind} flow first`);
    const page = await phoneAs(browser, o!.email);
    for (const url of list!) await expectFits(page, url);
    if (kind === "Booking") {
      // On a phone the Calendar view opens on one day, not seven narrow columns.
      await page.goto(`/s/${o!.sub}/calendars?tab=calendar`);
      await expect(page).toHaveURL(/view=day/);
    }
    await page.context().close();
  });
}
