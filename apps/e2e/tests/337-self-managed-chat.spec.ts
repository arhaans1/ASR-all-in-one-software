import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { createInviteLink, db, newWorkspace, signUp, unique } from "./helpers";

// Self-managed accounts have no Team Chat with the agency (docs/COMM-HUB.md "Self-managed accounts"): the client's people
// keep My team and reach the agency with a support ticket; the agency's Client Hub keeps the client without a chat. A
// managed account has both tabs, and switching back brings the chat back. Screenshots go to test-results/self-managed-chat/.
const SHOTS = join(process.cwd(), "test-results", "self-managed-chat");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

/** One of the client account's own people, signed in with their own browser. */
async function person(page: Page, browser: Browser, subAccountId: string, name: string) {
  const email = `${unique(name.split(" ")[0]!.toLowerCase())}@e2e.test`;
  const path = await createInviteLink(page, subAccountId, email);
  const them = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  await signUp(them, name, email);
  await them.goto(path);
  await them.getByRole("button", { name: "Accept invitation" }).click();
  await them.waitForURL(new RegExp(`/s/${subAccountId}`));
  const id = (await db<{ id: string }[]>`select id from auth.users where email = ${email}`)[0]!.id;
  return { page: them, id };
}
async function send(p: Page, text: string) {
  const box = p.getByRole("textbox", { name: /^Message/ }).last();
  await box.fill(text);
  await box.press("Enter");
  await expect(p.getByTestId("comm-messages").getByText(text)).toBeVisible();
}
/** Agency → the account's Settings → "Who manages it". */
async function setManagement(page: Page, sub: string, to: "managed" | "self") {
  await page.goto(`/s/${sub}/profile`);
  await page.getByLabel("Who manages it").selectOption(to);
  await page.getByRole("button", { name: "Save" }).first().click();
  await expect(page.getByText("Saved.").first()).toBeVisible();
  expect((await db`select management from sub_accounts where id = ${sub}`)[0]!.management).toBe(to);
}
const chatTabs = (p: Page) => p.locator("[data-team-chat-tab]");
const fits = async (p: Page) => expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);

test("a self-managed account has My team and support tickets, but no chat with the agency", async ({ page, browser }) => {
  test.setTimeout(300_000);
  await page.setViewportSize(DESKTOP);
  const { agencyId, subAccountId: sub } = await newWorkspace(page, "Solo");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`; // room for more people
  const base = `/s/${sub}/team-chat`;
  const hub = `/agency/${agencyId}/chat`;
  const mia = await person(page, browser, sub, "Mia Front");
  const raj = await person(page, browser, sub, "Raj Back");

  // ── Managed: the Agency tab, and the chat works from both sides ──
  await mia.page.goto(base);
  await expect(chatTabs(mia.page)).toHaveText([/Agency/, /My team/]);
  await send(mia.page, "Hello agency, are you there?");
  await page.goto(`${hub}?c=${sub}`);
  await expect(page.getByTestId("comm-messages").getByText("Hello agency, are you there?")).toBeVisible();
  const clientNav = page.getByRole("navigation", { name: "Client", exact: true });
  await expect(clientNav.getByRole("link")).toHaveText(["Chat", "Projects & Tasks", "Library", "Calls", "Tickets"]);
  const [conv] = await db<{ id: string; topic: string }[]>`select c.id, t.id as topic from comm_conversations c join comm_topics t on t.conversation_id = c.id and t.is_default where c.kind = 'client' and c.sub_account_id = ${sub}`;
  const feed = `/api/comm-hub/feed?conversation=${conv!.id}&topic=${conv!.topic}`;
  expect((await mia.page.request.get(feed)).status()).toBe(200);

  await setManagement(page, sub, "self");

  // ── The client's side: Team Chat is My team alone, whatever address is opened; the old chat's feed is gone ──
  await mia.page.goto(`/s/${sub}/dashboard`);
  await mia.page.getByRole("link", { name: /^Team Chat/ }).first().click();
  await mia.page.waitForURL((u) => u.pathname === base && u.search === "?tab=team");
  await expect(mia.page.locator("[data-team-chat-alone]")).toContainText("Chat with the people on your account");
  await expect(chatTabs(mia.page)).toHaveCount(0);
  await expect(mia.page.getByText("Hello agency, are you there?")).toHaveCount(0);
  await expect(mia.page.getByRole("button", { name: /Call Account Manager/ })).toHaveCount(0);
  await shot(mia.page, "client-desktop");
  const [owner] = await db<{ id: string }[]>`select user_id as id from agency_members where agency_id = ${agencyId} limit 1`;
  for (const q of ["?view=messages", "?view=calls", `?dm=${owner!.id}`, `?topic=${conv!.topic}`]) {
    await mia.page.goto(`${base}${q}`);
    await expect(mia.page).toHaveURL(new RegExp(`${base}\\?tab=team$`));
  }
  expect((await mia.page.request.get(feed)).status()).toBe(404);

  // My team works as before: a direct message from one teammate to the other.
  await mia.page.locator("[data-my-team-rail]").getByRole("link", { name: /Raj Back/ }).click();
  await send(mia.page, "Standup at 10, Raj?");
  await raj.page.goto(base);
  await raj.page.locator("[data-my-team-rail]").getByRole("link", { name: /Mia Front/ }).click();
  await expect(raj.page.getByTestId("comm-messages").getByText("Standup at 10, Raj?")).toBeVisible();
  await send(raj.page, "I'll be there");

  // Help from the agency is a support ticket, one click away.
  await mia.page.goto(base);
  await mia.page.getByRole("link", { name: "Open a support ticket" }).click();
  await mia.page.waitForURL(new RegExp(`/s/${sub}/help/tickets/new`));
  await mia.page.getByLabel("Subject").fill("Domain not working");
  await mia.page.getByLabel(/Describe the problem/).fill("Our website address shows an error since this morning.");
  await mia.page.getByRole("button", { name: "Send to support" }).click();
  await mia.page.waitForURL(new RegExp(`/s/${sub}/help/tickets/[0-9a-f-]{36}`));

  // ── On a phone: the Chat tab opens My team, and nothing is wider than the screen ──
  await mia.page.setViewportSize(PHONE);
  await mia.page.goto(`/s/${sub}/dashboard`);
  await mia.page.locator("nav").getByRole("link", { name: /^Chat/ }).last().click();
  await expect(mia.page).toHaveURL(new RegExp(`${base}\\?tab=team$`));
  await expect(mia.page.locator("[data-team-chat-alone]")).toBeVisible();
  await expect(chatTabs(mia.page)).toHaveCount(0);
  await fits(mia.page);
  await shot(mia.page, "client-390");

  // ── The agency: no Team Chat in the account's menu; the Client Hub has the client, without Chat or Calls ──
  await page.goto(`/s/${sub}/dashboard`);
  await expect(page.getByRole("link", { name: "Contacts" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: /^Team Chat/ })).toHaveCount(0);
  await page.goto(base);
  await page.waitForURL((u) => u.pathname === hub && u.searchParams.get("c") === sub);
  const row = page.getByTestId("comm-client-row").filter({ hasText: "Self-managed · no chat" });
  await expect(row).toHaveCount(1);
  await expect(clientNav.getByRole("link")).toHaveText(["Projects & Tasks", "Library", "Tickets"]);
  await expect(clientNav.getByRole("link", { name: "Projects & Tasks" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("Hello agency, are you there?")).toHaveCount(0);
  await shot(page, "agency-desktop");
  for (const q of ["&tab=calls", `&dm=${mia.id}`, `&topic=${conv!.topic}`]) {
    await page.goto(`${hub}?c=${sub}${q}`);
    await expect(clientNav.getByRole("link", { name: "Projects & Tasks" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("textbox", { name: /^Message/ })).toHaveCount(0);
  }
  expect((await page.request.get(feed)).status()).toBe(404);
  await clientNav.getByRole("link", { name: "Library" }).click();
  await expect(clientNav.getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
  await clientNav.getByRole("link", { name: "Tickets" }).click();
  await expect(page.getByTestId("comm-client-tickets")).toContainText("No tickets from the chat");
  await shot(page, "agency-tickets-desktop");
  await page.getByRole("link", { name: "Open Client tickets" }).click();
  await page.waitForURL(new RegExp(`/agency/${agencyId}/help/clients`));
  await expect(page.getByText("Domain not working").first()).toBeVisible();
  await page.setViewportSize(PHONE);
  await page.goto(hub);
  await expect(row).toBeVisible();
  await fits(page);
  await shot(page, "agency-list-390");
  await row.click();
  await expect(clientNav.getByRole("link")).toHaveText(["Projects & Tasks", "Library", "Tickets"]);
  await fits(page);
  await shot(page, "agency-client-390");
  await page.setViewportSize(DESKTOP);

  // ── Managed again: the chat is back with its history, on both sides ──
  await setManagement(page, sub, "managed");
  await mia.page.setViewportSize(DESKTOP);
  await mia.page.goto(base);
  await expect(chatTabs(mia.page)).toHaveText([/Agency/, /My team/]);
  await expect(mia.page.getByTestId("comm-messages").getByText("Hello agency, are you there?")).toBeVisible();
  await page.goto(`${hub}?c=${sub}`);
  await send(page, "We're back, hello Mia");
});
