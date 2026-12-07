import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("reminders to sign: set in Document settings, on per document, listed on the document page", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "SignRemind");
  const tag = unique("sr");
  const [client] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agencyId}, ${subAccountId}, 'Vikram', 'Rao', ${`${tag}@gmail.com`}) returning id`;

  // Off until the account turns them on; how often and how many are picked.
  await page.goto(`/s/${subAccountId}/payments/documents/settings`);
  const card = page.locator("[data-sign-reminder-settings]");
  await expect(card.getByLabel("Send reminders to sign or accept")).not.toBeChecked();
  await card.getByLabel("Send reminders to sign or accept").check();
  await card.getByLabel("Every").selectOption("2");
  await card.getByLabel("Up to").selectOption("4");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await page.reload();
  await expect(card.getByLabel("Send reminders to sign or accept")).toBeChecked();
  await expect(card.getByLabel("Every")).toHaveValue("2");
  await expect(card.getByLabel("Up to")).toHaveValue("4");

  // A contract: reminders are on for it by default.
  await page.goto(`/s/${subAccountId}/payments/documents`);
  await page.getByRole("button", { name: "New document" }).first().click();
  const nd = page.getByRole("dialog");
  await nd.getByLabel("Type").selectOption("contract");
  await nd.getByLabel("Client").selectOption(client!.id);
  await nd.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  const id = /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByLabel("Agreement text").fill("We agree to the terms.");
  await expect(page.getByLabel(/^Send reminders to sign/)).toBeChecked();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Mark sent and get the link" }).click();
  const block = page.locator("[data-sign-reminders]");
  await expect(block).toContainText("Reminders to sign: every 2 days, up to 4 per person.");

  // A reminder the tick sent shows on the page.
  await db`insert into billing_document_sign_reminders (agency_id, sub_account_id, document_id, round, n) select agency_id, sub_account_id, id, sent_at, 1 from billing_documents where id = ${id}`;
  await page.reload();
  await expect(block).toContainText(/Reminder 1 to Vikram Rao sent/);

  // Turned off for this contract.
  await page.getByLabel(/^Send reminders to sign/).uncheck();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await db`select reminders from billing_documents where id = ${id}`)[0]!.reminders).toBe(false);
  await page.reload();
  await expect(block).toContainText("Reminders to sign are off for this contract.");
});
