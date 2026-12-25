import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { createInviteLink, db, eventually, gotoSettled, newWorkspace, signUp, unique } from "./helpers";

// The phone's bottom tabs (docs/UI.md "Bottom tabs on phones"): the agency's Hub, Board, Clients, Meta Ads and More, and
// a client account's Inbox, Opportunities, Reporting, Chat and More. Below 768px only, only what the menu lists for the
// person, gone in an open chat, an editor and while typing. Screenshots go to test-results/bottom-tabs/.
const SHOTS = join(process.cwd(), "test-results", "bottom-tabs");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });

const bar = (p: Page) => p.getByRole("navigation", { name: "Tabs" });
const tab = (p: Page, name: string) => bar(p).getByRole("link", { name: new RegExp(`${name}$`) });
const more = (p: Page) => bar(p).getByRole("button", { name: "More" });
const labels = (p: Page) => bar(p).locator("a > span:last-child, button > span:last-child").allTextContents();

async function phoneOf(browser: Browser, page: Page, width = 390) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  return ctx.newPage();
}

/** The bar sits at the bottom edge, every label fits its tab, and nothing scrolls sideways, on both phone widths. */
async function fits(p: Page) {
  for (const width of [375, 390]) {
    await p.setViewportSize({ width, height: 844 });
    const seen = await bar(p).evaluate((nav) => {
      const box = nav.getBoundingClientRect();
      return {
        bottom: Math.round(window.innerHeight - box.bottom),
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        tight: [...nav.children].filter((t) => t.scrollWidth > t.clientWidth || t.lastElementChild!.getBoundingClientRect().width > t.getBoundingClientRect().width - 4).map((t) => t.textContent),
      };
    });
    expect(seen, `${width}px`).toEqual({ bottom: 0, sideways: 0, tight: [] });
  }
}

/** Scrolled to its end, the page's content stops above the bar. */
async function clear(p: Page) {
  await expect
    .poll(() =>
      p.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        const main = document.querySelector("main")!;
        const end = main.getBoundingClientRect().bottom - parseFloat(getComputedStyle(main).paddingBottom);
        return end <= document.querySelector("[data-bottom-tabs]")!.getBoundingClientRect().top;
      }),
    )
    .toBe(true);
}

/** "More" opens the menu; it closes again and leaves the page as it was. */
async function opensMenu(p: Page, item: string) {
  await more(p).tap();
  const menu = p.getByRole("dialog", { name: "Menu" });
  await expect(menu.getByRole("link", { name: item, exact: true })).toBeVisible();
  await menu.getByRole("button", { name: "Close menu" }).tap();
  await expect(menu).toHaveCount(0);
}

/** A copy of a built-in role without some permissions. */
async function roleWithout(level: "agency" | "sub_account", agencyId: string, key: string, gone: string[]) {
  const [role] = await db<{ id: string }[]>`insert into roles (level, agency_id, name, is_system, cloned_from, rank) select level, ${agencyId}, ${unique("Less")}, false, id, rank from roles where key = ${key} and agency_id is null and level = ${level} returning id`;
  await db`insert into role_permissions (role_id, permission_key) select ${role!.id}, rp.permission_key from role_permissions rp join roles r on r.id = rp.role_id where r.key = ${key} and r.agency_id is null and rp.permission_key <> all(${gone})`;
  return role!.id;
}

async function post(p: Page, box: Locator, text: string) {
  await box.fill(text);
  await p.getByRole("button", { name: "Send", exact: true }).click();
  await expect(p.getByTestId("comm-messages").getByText(text)).toBeVisible();
}

test("bottom tabs: the agency's and a client account's, on phones only", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Tabby");
  const agency = `/agency/${agencyId}`;
  const account = `/s/${subAccountId}`;

  // ── The client's own person, with a role of the account's admin ──
  const email = `${unique("cara")}@e2e.test`;
  const path = await createInviteLink(page, subAccountId, email);
  const first = await browser.newContext();
  const cara = await first.newPage();
  await signUp(cara, "Cara Client", email);
  await cara.goto(path);
  await cara.getByRole("button", { name: "Accept invitation" }).click();
  await cara.waitForURL(new RegExp(account));
  const [person] = await db<{ id: string }[]>`select id from auth.users where email = ${email}`;
  await db`update memberships set role_id = (select id from roles where key = 'sub_owner' and agency_id is null) where user_id = ${person!.id} and sub_account_id = ${subAccountId}`;
  const client = await phoneOf(browser, cara);
  const owner = await phoneOf(browser, page);

  // ── Client: tabs, the active one, room under the page ──
  await gotoSettled(client, `${account}/opportunities`);
  await expect(bar(client)).toBeVisible();
  expect(await labels(client)).toEqual(["Inbox", "Opportunities", "Reporting", "Chat", "More"]);
  await expect(tab(client, "Opportunities")).toHaveAttribute("aria-current", "page");
  await expect(bar(client).locator("[aria-current]")).toHaveCount(1);
  await expect(more(client)).not.toHaveAttribute("data-active");
  await fits(client);
  await clear(client);
  await shot(client, "client-opportunities");
  await tab(client, "Reporting").tap();
  await client.waitForURL(new RegExp(`${account}/reporting`));
  await expect(tab(client, "Reporting")).toHaveAttribute("aria-current", "page");
  await clear(client);

  // Any other page lights More, which opens the whole menu.
  await gotoSettled(client, `${account}/dashboard`);
  await expect(more(client)).toHaveAttribute("data-active", "true");
  await expect(bar(client).locator("[aria-current]")).toHaveCount(0);
  await opensMenu(client, "Contacts");
  await more(client).tap();
  await client.getByRole("dialog", { name: "Menu" }).getByRole("link", { name: "Contacts", exact: true }).tap();
  await client.waitForURL(new RegExp(`${account}/contacts`));
  await expect(client.getByRole("dialog", { name: "Menu" })).toHaveCount(0);

  // ── Typing: the bar steps aside while a text box has the focus, and comes back ──
  const search = client.locator("main").getByRole("textbox").or(client.locator("main").getByRole("searchbox")).first();
  await search.focus();
  await expect(bar(client)).toBeHidden();
  await search.blur();
  await expect(bar(client)).toBeVisible();

  // ── Team Chat: its open chat has no bar (the message box is at the bottom), its lists do ──
  await tab(client, "Chat").tap();
  const clientBox = client.getByRole("textbox", { name: "Message #General" });
  await expect(clientBox).toBeVisible();
  await expect(bar(client)).toHaveCount(0);
  await post(client, clientBox, "Hello from Cara");
  await shot(client, "client-chat");
  await gotoSettled(client, `${account}/team-chat?tab=team`);
  await expect(bar(client)).toBeVisible();
  await expect(tab(client, "Chat")).toHaveAttribute("aria-current", "page");
  await fits(client);
  await shot(client, "client-my-team");

  // ── Agency: tabs, Hub's unread badge from that message, the menu ──
  await gotoSettled(owner, agency);
  expect(await labels(owner)).toEqual(["Hub", "Board", "Clients", "Meta Ads", "More"]);
  await expect(tab(owner, "Clients")).toHaveAttribute("aria-current", "page");
  await expect(tab(owner, "Hub").locator("[data-tab-badge]")).toHaveText("1");
  await fits(owner);
  await clear(owner);
  await shot(owner, "agency-clients");
  await opensMenu(owner, "Agency settings");
  await tab(owner, "Board").tap();
  await owner.waitForURL(new RegExp(`${agency}/board`));
  await expect(tab(owner, "Board")).toHaveAttribute("aria-current", "page");
  await tab(owner, "Meta Ads").tap();
  await owner.waitForURL(new RegExp(`${agency}/meta-ads`));
  await expect(tab(owner, "Meta Ads")).toHaveAttribute("aria-current", "page");
  await owner.goto(`${agency}/team`);
  await expect(more(owner)).toHaveAttribute("data-active", "true");

  // The Client Hub's list has the bar under it; a client's chat doesn't. Read there, the badge goes.
  await tab(owner, "Hub").tap();
  await owner.waitForURL(new RegExp(`${agency}/chat$`));
  await expect(bar(owner)).toBeVisible();
  await fits(owner);
  await shot(owner, "agency-hub");
  await owner.locator("main").getByRole("link", { name: /Tabby Clinic/ }).first().tap();
  const ownerBox = owner.getByRole("textbox", { name: "Message #General" });
  await expect(ownerBox).toBeVisible();
  await expect(bar(owner)).toHaveCount(0);
  await post(owner, ownerBox, "Hello Cara");
  await owner.getByRole("link", { name: "All chats" }).tap();
  await expect(bar(owner)).toBeVisible();
  await expect(tab(owner, "Hub").locator("[data-tab-badge]")).toHaveCount(0);

  // ── Conversations: the inbox counts unread conversations; an open thread has no bar ──
  await page.goto(`${account}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Asha");
  await dialog.getByLabel("Email").fill(`${unique("asha")}@gmail.com`);
  await dialog.getByRole("button", { name: "Add contact" }).click();
  const contact = await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId}`)[0], "the contact");
  await client.goto(`${account}/contacts/${contact.id}`);
  await expect(client.getByTestId("contact-action-bar")).toBeVisible();
  await expect(bar(client)).toHaveCount(0); // the contact's own bar is there
  await client.getByTestId("contact-action-bar").getByRole("button", { name: "Message" }).tap();
  await client.waitForURL(/conversations\?c=/);
  await expect(client.getByRole("link", { name: "Back to conversations" })).toBeVisible();
  await expect(bar(client)).toHaveCount(0);
  await client.getByRole("link", { name: "Back to conversations" }).tap();
  await expect(tab(client, "Inbox")).toHaveAttribute("aria-current", "page");
  await db`update conversations set unread_count = 3 where sub_account_id = ${subAccountId}`;
  await client.reload();
  await expect(tab(client, "Inbox").locator("[data-tab-badge]")).toHaveText("1");
  await expect(tab(client, "Chat").locator("[data-tab-badge]")).toHaveText("1"); // the owner's reply
  await shot(client, "client-inbox");
  await client.emulateMedia({ colorScheme: "dark" });
  await shot(client, "client-inbox-dark");
  await owner.emulateMedia({ colorScheme: "dark" });
  await shot(owner, "agency-hub-dark");

  // ── From 768px up there's no bar ──
  for (const [p, url] of [[client, `${account}/opportunities`], [owner, agency]] as const) {
    await p.goto(url);
    for (const [width, shown] of [[767, true], [768, false], [1024, false], [1280, false]] as const) {
      await p.setViewportSize({ width, height: 900 });
      await expect(bar(p)).toBeVisible({ visible: shown });
      expect(await p.evaluate(() => parseFloat(getComputedStyle(document.querySelector("main")!).paddingBottom) > 60), `${width}px`).toBe(shown);
    }
    await p.setViewportSize({ width: 390, height: 844 });
  }

  // ── Only what the person can open ──
  const lessClient = await roleWithout("sub_account", agencyId, "sub_owner", ["opportunities.view", "reporting.view"]);
  await db`update memberships set role_id = ${lessClient} where user_id = ${person!.id} and sub_account_id = ${subAccountId}`;
  await client.goto(`${account}/conversations`);
  expect(await labels(client)).toEqual(["Inbox", "Chat", "More"]);
  await fits(client);
  const lessAgency = await roleWithout("agency", agencyId, "agency_owner", ["agency_sections.board", "agency_sections.meta_ads"]);
  await db`update memberships set role_id = ${lessAgency} where agency_id = ${agencyId} and sub_account_id is null`;
  await owner.goto(agency);
  expect(await labels(owner)).toEqual(["Hub", "Clients", "More"]);
  await fits(owner);

  for (const p of [client, owner]) await p.context().close();
  await first.close();
});
