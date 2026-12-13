import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

// docs/CONVERSATIONS.md "Blocking a contact".
test("Conversations: block a contact's messages from the thread, see them under Blocked, unblock", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Blocker");
  const email = `${unique("spam")}@gmail.com`;

  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Spammy");
  await dialog.getByLabel("Last name").fill("Sender");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
  const contact = await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");
  await page.goto(`/s/${subAccountId}/contacts/${contact.id}`);
  await page.getByRole("button", { name: "Message", exact: true }).click();
  await page.waitForURL(/conversations\?c=/);
  await page.getByLabel("Send as").selectOption("note");
  await page.getByLabel("Message").fill("Keeps sending offers");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Keeps sending offers")).toBeVisible();
  const row = page.locator('aside ul li a[href*="c="]', { hasText: "Spammy Sender" });
  await expect(row).toBeVisible();

  // Block from the ⋯ menu: the confirm says nothing is sent and nothing changes at Meta / WhatsApp.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Block messages from this contact" }).click();
  const confirm = page.getByRole("dialog", { name: "Block messages from Spammy Sender?" });
  await expect(confirm).toContainText("Nothing is sent to them and nothing changes on Facebook, Instagram or WhatsApp.");
  await confirm.getByRole("button", { name: "Block messages" }).click();
  await expect(page.getByText("Messages from Spammy Sender are blocked.")).toBeVisible();
  await expect(page.locator("[data-messages-blocked]")).toBeVisible();
  await expect(row).toHaveCount(0); // gone from the inbox
  await expect.poll(async () => (await db`select messages_blocked_at is not null as b from contacts where id = ${contact.id}`)[0]!.b).toBe(true);

  // The contact page shows it; Conversations → Blocked lists them with Unblock.
  await page.goto(`/s/${subAccountId}/contacts/${contact.id}`);
  await expect(page.getByText("Messages blocked", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Unblock contact" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/conversations`);
  await page.getByRole("link", { name: "Blocked" }).click();
  await page.waitForURL(/conversations\/blocked/);
  const blockedRow = page.getByRole("row", { name: /Spammy Sender/ });
  await expect(blockedRow).toBeVisible();
  await blockedRow.getByRole("button", { name: "Unblock contact" }).click();
  await expect(page.getByText("Messages from Spammy Sender are unblocked.")).toBeVisible();
  await expect(page.getByText("No blocked contacts")).toBeVisible();
  await expect.poll(async () => (await db`select messages_blocked_at is null as b from contacts where id = ${contact.id}`)[0]!.b).toBe(true);

  // Back in the inbox.
  await page.goto(`/s/${subAccountId}/conversations`);
  await expect(page.locator('aside ul li a[href*="c="]', { hasText: "Spammy Sender" })).toBeVisible();
});
