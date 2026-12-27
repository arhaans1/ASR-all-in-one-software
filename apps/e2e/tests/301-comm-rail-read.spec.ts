import { expect, test, type Browser, type Page } from "@playwright/test";
import { db, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

// The Client Hub rail's unread badges (docs/COMM-HUB.md "Rail, unread and search"), on a phone: opening a chat clears
// its badge at once, and going back to the list (the "All chats" arrow or the browser's Back) never shows the old count
// again while the list waits for its next refresh.

/** Invites someone to the client account and returns their signed-in page. */
async function clientPerson(page: Page, browser: Browser, subAccountId: string, name: string) {
  const email = `${unique(name.split(" ")[0]!.toLowerCase())}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  await signUp(p, name, email);
  await p.goto(new URL((await linkIn())!).pathname);
  await p.getByRole("button", { name: "Accept invitation" }).click();
  await p.waitForURL(new RegExp(`/s/${subAccountId}`));
  const [user] = await db<{ id: string }[]>`select id from auth.users where email = ${email}`;
  return { page: p, id: user!.id };
}

test("on a phone, opening a client's chat clears its unread badge at once, and Back doesn't bring it back", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Badge");
  const [client] = await db<{ name: string }[]>`select name from sub_accounts where id = ${subAccountId}`;
  const cara = await clientPerson(page, browser, subAccountId, "Cara Client");
  const say = async (text: string) => {
    const box = cara.page.getByRole("textbox", { name: "Message #General" });
    await box.fill(text);
    await box.press("Enter");
    await expect(cara.page.getByTestId("comm-messages").getByText(text)).toBeVisible();
  };
  await cara.page.goto(`/s/${subAccountId}/team-chat`);
  await say("Is the new landing page live?");
  await say("And the thank-you page?");

  await page.setViewportSize({ width: 390, height: 844 });
  const row = page.getByTestId("comm-client-row").filter({ hasText: client!.name });
  const clientsTab = page.getByRole("tab", { name: /^Clients/ });
  // Well inside the list's own refresh (every 8 s here, without Realtime): the badge must already be gone.
  const AT_ONCE = { timeout: 1_500 };

  await page.goto(`/agency/${agencyId}/chat`);
  await expect(row.getByLabel("2 unread")).toBeVisible();
  await expect(clientsTab.getByLabel("2 unread")).toBeVisible();

  // ── Open the chat, then the "All chats" arrow ──
  await row.click();
  await expect(page.getByTestId("comm-messages").getByText("And the thank-you page?")).toBeVisible();
  await expect(row).toBeHidden(); // the list is behind the chat on a phone
  await page.getByRole("link", { name: "All chats" }).click();
  await expect(row).toBeVisible();
  await expect(row.getByLabel(/unread/)).toHaveCount(0, AT_ONCE);
  await expect(clientsTab.getByLabel(/unread/)).toHaveCount(0, AT_ONCE);

  // ── A new message, then the browser's Back from the chat ──
  await say("One more thing: the logo.");
  await expect(row.getByLabel("1 unread")).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(page.getByTestId("comm-messages").getByText("One more thing: the logo.")).toBeVisible();
  await page.goBack();
  await expect(row).toBeVisible();
  await expect(row.getByLabel(/unread/)).toHaveCount(0, AT_ONCE);
  // It stays cleared: the server agrees, and later refreshes don't bring it back.
  await page.waitForTimeout(9_000);
  await expect(row.getByLabel(/unread/)).toHaveCount(0);
  await page.reload();
  await expect(row).toBeVisible();
  await expect(row.getByLabel(/unread/)).toHaveCount(0);
  await cara.page.context().close();
});
