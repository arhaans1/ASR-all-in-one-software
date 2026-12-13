import { expect, test, type Page } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

async function contactWithNotes(page: Page, subAccountId: string, first: string, notes: string[]) {
  const email = `${unique(first.toLowerCase())}@gmail.com`;
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill(first);
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
  const contact = await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");
  await page.goto(`/s/${subAccountId}/contacts/${contact.id}`);
  await page.getByRole("button", { name: "Message", exact: true }).click();
  await page.waitForURL(/conversations\?c=/);
  for (const body of notes) {
    await page.getByLabel("Send as").selectOption("note");
    await page.getByLabel("Message").fill(body);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("paragraph").filter({ hasText: body })).toBeVisible();
    await expect(page.getByLabel("Message")).toHaveValue("");
  }
  return contact.id as string;
}

// docs/CONVERSATIONS.md "Deleting messages and conversations".
test("Conversations: delete a message, a conversation, and several at once (from the app only)", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Deleter");
  const meera = await contactWithNotes(page, subAccountId, "Meera", ["Keep this one", "Typo note"]);

  // One message, from its ⋯ menu.
  await page.getByRole("button", { name: "Options for this note" }).nth(1).click();
  await page.getByRole("menuitem", { name: "Delete note" }).click();
  const confirmMsg = page.getByRole("dialog", { name: "Delete this note?" });
  await expect(confirmMsg).toContainText("The internal note is removed for everyone on your team.");
  await confirmMsg.getByRole("button", { name: "Delete note" }).click();
  await expect(page.getByText("Typo note")).toHaveCount(0);
  await expect(page.getByRole("paragraph").filter({ hasText: "Keep this one" })).toBeVisible();
  await expect(page.locator('aside ul li a[href*="c="]', { hasText: "Meera" })).toContainText("Keep this one"); // the list shows what's left
  await expect.poll(async () => (await db`select count(*)::int as n from messages m join conversations c on c.id = m.conversation_id where c.contact_id = ${meera}`)[0]!.n).toBe(1);

  // The whole conversation, from the thread's ⋯ menu. The contact stays.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete conversation" }).click();
  const confirmConv = page.getByRole("dialog", { name: "Delete the conversation with Meera?" });
  await expect(confirmConv).toContainText("isn't deleted from the original email, WhatsApp, Facebook or Instagram");
  await confirmConv.getByRole("button", { name: "Delete conversation" }).click();
  await expect(page.locator('aside ul li a[href*="c="]', { hasText: "Meera" })).toHaveCount(0);
  await expect.poll(async () => (await db`select count(*)::int as n from conversations where contact_id = ${meera}`)[0]!.n).toBe(0);
  expect((await db`select count(*)::int as n from contacts where id = ${meera}`)[0]!.n).toBe(1);

  // Several at once from the bulk bar.
  const a = await contactWithNotes(page, subAccountId, "Arjun", ["One"]);
  const b = await contactWithNotes(page, subAccountId, "Bina", ["Two"]);
  await page.goto(`/s/${subAccountId}/conversations`);
  await page.getByRole("checkbox", { name: "Select Arjun" }).check();
  await page.getByRole("checkbox", { name: "Select Bina" }).check();
  await page.getByLabel("Bulk action").selectOption("delete");
  await page.getByRole("button", { name: "Apply" }).click();
  const confirmBulk = page.getByRole("dialog", { name: "Delete 2 conversations?" });
  await expect(confirmBulk).toContainText("The contacts stay");
  await confirmBulk.getByRole("button", { name: "Delete conversations" }).click();
  await expect(page.getByText("2 conversations deleted.")).toBeVisible();
  await expect.poll(async () => (await db`select count(*)::int as n from conversations where contact_id in (${a}, ${b})`)[0]!.n).toBe(0);

  // The activity log says who deleted what.
  await page.goto(`/s/${subAccountId}/activity`);
  await expect(page.getByText("Conversation with Meera")).toBeVisible();
  await expect(page.getByText("Note on Meera")).toBeVisible();
});
