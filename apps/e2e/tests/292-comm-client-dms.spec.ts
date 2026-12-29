import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { db, newWorkspace, signInAdded, unique, uniquePhone } from "./helpers";

// Direct messages with clients (docs/COMM-HUB.md "Direct messages with clients"): the agency opens a person's card in
// the client's chat and messages them privately; the client answers from Team Chat → Messages; the client's other
// people never see it. Screenshots go to test-results/comm-client-dms/.
const SHOTS = join(process.cwd(), "test-results", "comm-client-dms");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });

/** Invites someone to the client account and returns their signed-in page. */
async function clientPerson(page: Page, browser: Browser, subAccountId: string, name: string) {
  const email = `${unique(name.split(" ")[0]!.toLowerCase())}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Add user" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Add to team" }).click();
  await expect(inv).toBeHidden();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  await signInAdded(p, name, email);
  await p.waitForURL(new RegExp(`/s/${subAccountId}`));
  const [user] = await db<{ id: string }[]>`select id from auth.users where email = ${email}`;
  return { page: p, id: user!.id };
}

test("direct messages with clients: person card → Message, the client's Messages tab, private from the client's other people", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { agencyId, subAccountId } = await newWorkspace(page, "Hush");
  const cara = await clientPerson(page, browser, subAccountId, "Cara Client");
  const dan = await clientPerson(page, browser, subAccountId, "Dan Client");

  // Cara writes in the shared chat.
  await cara.page.goto(`/s/${subAccountId}/team-chat`);
  const caraGeneral = cara.page.getByRole("textbox", { name: "Message #General" });
  await caraGeneral.fill("Hi team, quick question about invoices.");
  await caraGeneral.press("Enter");
  await expect(cara.page.getByTestId("comm-messages").getByText("Hi team, quick question about invoices.")).toBeVisible();

  // ── Agency: Cara's card in the client's chat → Message Cara ──
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  const list = page.getByTestId("comm-messages");
  await expect(list.getByText("Hi team, quick question about invoices.")).toBeVisible();
  await list.locator(`button[data-person="${cara.id}"]`).first().click();
  const card = page.locator(`[data-person-card="${cara.id}"]`);
  await expect(card).toContainText("Cara Client");
  await shot(page, "01-person-card-1440");
  await page.getByRole("menuitem", { name: "Message Cara" }).click();
  await page.waitForURL(new RegExp(`c=${subAccountId}&dm=${cara.id}`));
  await expect(page.getByText("Only the two of you see this")).toBeVisible();
  const dmBox = page.getByRole("textbox", { name: "Message #General" });
  await dmBox.fill("Sending your invoice privately, Cara.");
  await dmBox.press("Enter");
  await expect(list.getByText("Sending your invoice privately, Cara.")).toBeVisible();
  // The rail lists it under Client messages.
  await expect(page.locator(`[data-rail-client-dm="${cara.id}"]`)).toContainText("Cara Client");
  await shot(page, "02-agency-client-dm-1440");
  // Client messages follow the stage chips: this client is Active, so its DM isn't under Closed.
  const stage = (key: string) => page.locator(`[data-stage-chip="${key}"]`);
  await expect(stage("active")).toHaveAttribute("aria-pressed", "true");
  await stage("closed").click();
  await expect(page.locator("[data-rail-client-dms]")).toHaveCount(0);
  await stage("active").click();
  await expect(page.locator(`[data-rail-client-dm="${cara.id}"]`)).toBeVisible();

  // ── Cara: the Messages tab (with its unread count), the DM, a reply ──
  await cara.page.goto(`/s/${subAccountId}/team-chat`);
  const tabs = cara.page.getByRole("navigation", { name: "Team Chat" });
  await expect(tabs.getByRole("link")).toHaveText(["Chat", /Messages/, "Calls"]);
  await expect(tabs.locator("[data-messages-unread]")).toHaveText("1");
  await tabs.getByRole("link", { name: /Messages/ }).click();
  await cara.page.waitForURL(/view=messages/);
  const rows = cara.page.locator("[data-client-dms] a");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Sending your invoice privately, Cara.");
  await shot(cara.page, "03-client-messages-1440");
  await rows.first().click();
  await expect(cara.page.getByText("Only the two of you see this")).toBeVisible();
  const caraList = cara.page.getByTestId("comm-messages");
  await expect(caraList.getByText("Sending your invoice privately, Cara.")).toBeVisible();
  const caraDm = cara.page.getByRole("textbox", { name: "Message #General" });
  await caraDm.fill("Got it, thank you!");
  await caraDm.press("Enter");
  await expect(caraList.getByText("Got it, thank you!")).toBeVisible();

  // The agency sees the reply (live, or the poll).
  await expect(list.getByText("Got it, thank you!")).toBeVisible({ timeout: 40_000 });

  // ── Dan, on the same client account, never sees it ──
  await dan.page.goto(`/s/${subAccountId}/team-chat?view=messages`);
  const danRows = dan.page.locator("[data-client-dms] a");
  await expect(danRows).toHaveCount(1);
  await expect(danRows.first()).toContainText("Send a private message");
  await danRows.first().click();
  await expect(dan.page.getByText("This is the start of #General.")).toBeVisible();
  await expect(dan.page.getByText("Sending your invoice privately, Cara.")).toHaveCount(0);
  await dan.page.goto(`/s/${subAccountId}/team-chat`);
  await expect(dan.page.getByTestId("comm-messages").getByText("Hi team, quick question about invoices.")).toBeVisible();
  await expect(dan.page.getByText("Sending your invoice privately, Cara.")).toHaveCount(0);
  // Clients don't message each other here.
  const res = await dan.page.goto(`/s/${subAccountId}/team-chat?dm=${cara.id}`);
  expect(res?.status()).toBe(404);

  // Phone width: Cara's DM.
  await cara.page.setViewportSize({ width: 390, height: 844 });
  await cara.page.reload();
  await expect(caraList.getByText("Got it, thank you!")).toBeVisible();
  expect(await cara.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(cara.page, "04-client-dm-390");
});
