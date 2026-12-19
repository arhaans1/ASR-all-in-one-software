import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

test("deleting a deal or a contact asks first in the app's dialog; Cancel keeps it", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Confirms");
  const email = `${unique("ravi")}@gmail.com`;

  // A contact with a deal.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Ravi");
  await dialog.getByLabel("Last name").fill("Menon");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
  const [c] = await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`;

  await page.goto(`/s/${subAccountId}/opportunities`);
  await page.getByRole("button", { name: "Add deal" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Deal name").fill("Hair package");
  await dialog.getByLabel("Contact").selectOption({ label: "Ravi Menon" });
  await dialog.getByLabel("Value (₹)").fill("12000");
  await dialog.getByRole("button", { name: /Add deal|Create|Save/ }).click();
  await expect(dialog).toBeHidden();
  const deal = await eventually(async () => (await db`select id from opportunities where contact_id = ${c!.id}`)[0], "the saved deal");

  // Delete deal: the confirm dialog opens; Cancel keeps the deal.
  await page.getByRole("button", { name: /^Hair package, .*Open deal$/ }).click();
  await page.getByRole("button", { name: "Delete deal" }).click();
  const confirmDeal = page.getByRole("dialog", { name: "Delete “Hair package”?" });
  await expect(confirmDeal).toBeVisible();
  await expect(confirmDeal.getByText(/can't be undone/)).toBeVisible();
  await confirmDeal.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmDeal).toBeHidden();
  expect(await db`select id from opportunities where id = ${deal.id}`).toHaveLength(1);

  // Confirmed: the deal is gone.
  await page.getByRole("button", { name: "Delete deal" }).click();
  await confirmDeal.getByRole("button", { name: "Delete deal" }).click();
  await expect(page.getByText("Deal deleted.")).toBeVisible();
  await eventually(async () => (await db`select id from opportunities where id = ${deal.id}`).length === 0, "deal deleted");

  // Delete contact: the confirm dialog opens; Cancel keeps the contact.
  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);
  await page.getByRole("button", { name: "More actions" }).first().click();
  await page.getByRole("menuitem", { name: "Delete contact" }).click();
  const confirmContact = page.getByRole("dialog", { name: "Delete this contact?" });
  await expect(confirmContact).toBeVisible();
  await confirmContact.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmContact).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/contacts/${c!.id}`));
  expect(await db`select id from contacts where id = ${c!.id}`).toHaveLength(1);

  // Confirmed: back to the list and the contact is gone.
  await page.getByRole("button", { name: "More actions" }).first().click();
  await page.getByRole("menuitem", { name: "Delete contact" }).click();
  await confirmContact.getByRole("button", { name: "Delete contact" }).click();
  await page.waitForURL(/\/contacts(\?|$)/);
  await eventually(async () => (await db`select id from contacts where id = ${c!.id}`).length === 0, "contact deleted");
});
