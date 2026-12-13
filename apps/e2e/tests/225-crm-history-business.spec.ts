import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("deal window shows its History (stage and value changes, when and by whom); the contact's Activity shows the move; Settings → Account saves the business phone and address", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "History");

  // A contact and a deal on it.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const contactDialog = page.getByRole("dialog");
  await contactDialog.getByLabel("First name").fill("Anita");
  await contactDialog.getByRole("button", { name: "Add contact" }).click();
  await expect(contactDialog).toBeHidden();
  await page.goto(`/s/${subAccountId}/opportunities`);
  await page.getByRole("button", { name: "Add deal" }).first().click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Deal name").fill("Braces");
  await dialog.getByLabel("Contact").selectOption({ label: "Anita" });
  await dialog.getByLabel("Value (₹)").fill("1200");
  await dialog.getByRole("button", { name: "Add deal" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await db`select id from opportunities where sub_account_id = ${subAccountId}`).length, { timeout: 15_000 }).toBe(1);

  // Open it: History shows when it was added. Change its stage and value.
  await page.reload();
  const openDeal = () => page.getByRole("button", { name: /^Braces, .*Open deal$/ }).click();
  await openDeal();
  dialog = page.getByRole("dialog");
  const history = dialog.locator("[data-deal-history]");
  await expect(history.getByRole("heading", { name: "History" })).toBeVisible();
  await expect(history).toContainText("Added in Sales pipeline · New lead");
  await dialog.getByLabel("Stage").selectOption({ label: "Qualified" });
  await dialog.getByLabel("Value (₹)").fill("5000");
  await dialog.getByRole("button", { name: "Save deal" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await db`select field from deal_changes where sub_account_id = ${subAccountId}`).map((r) => r.field), { timeout: 15_000 }).toContain("value");

  await openDeal();
  await expect(history).toContainText("Stage: New lead → Qualified");
  await expect(history).toContainText("Value: ₹1,200 → ₹5,000");
  await expect(history).toContainText("History Owner");
  await page.keyboard.press("Escape");

  // The contact's Activity shows the move, not only "Deal added".
  const [anita] = await db`select id from contacts where sub_account_id = ${subAccountId} and first_name = 'Anita'`;
  await page.goto(`/s/${subAccountId}/contacts/${anita!.id}`);
  await expect(page.getByText("Deal moved: Braces · New lead → Qualified").first()).toBeVisible();
  await expect(page.getByText(/Deal updated: Braces · Value: ₹1,200 → ₹5,000/).first()).toBeVisible();

  // Settings → Account: business phone and address, saved and shown again.
  await page.goto(`/s/${subAccountId}/profile`);
  const account = page.locator("form").filter({ has: page.getByLabel("Time zone") });
  await account.getByLabel("Business phone").fill("+91 22 4000 1234");
  await account.getByLabel("Business address").fill("12 MG Road, Bengaluru 560001");
  await expect(account.getByText("{{location.phone}}")).toBeVisible();
  await account.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(async () => (await db`select business_phone, business_address from sub_accounts where id = ${subAccountId}`)[0], { timeout: 15_000 })
    .toEqual({ business_phone: "+91 22 4000 1234", business_address: "12 MG Road, Bengaluru 560001" });
  await page.reload();
  await expect(account.getByLabel("Business phone")).toHaveValue("+91 22 4000 1234");
  await expect(account.getByLabel("Business address")).toHaveValue("12 MG Road, Bengaluru 560001");
});
