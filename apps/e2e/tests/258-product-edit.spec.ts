import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/PAYMENTS.md "Editing a product": Settings → Edit details changes the name, description, price, currency, gateway,
// buyer tags and what happens after paying; the checkout shows the new details. Linked offers keep currency and gateway.
test("Products → Edit details: rename, reprice and the checkout follows; linked offers keep their currency", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "EditProduct");
  const products = `/s/${subAccountId}/payments`;

  await page.goto(`${products}/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(products);

  for (const [name, price] of [["Starter call", "999"], ["Call workbook", "199"]] as const) {
    await page.getByRole("button", { name: "New product" }).first().click();
    dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog.getByLabel("Price", { exact: true }).fill(price);
    await dialog.getByRole("button", { name: "Create product" }).click();
    await expect(dialog).toBeHidden();
  }
  const [call] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Starter call'`;
  const [book] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Call workbook'`;

  // Edit details: the form starts from the product's own values.
  let row = page.getByRole("row").filter({ hasText: "Starter call" });
  await row.getByRole("button", { name: /^Settings for / }).click();
  await page.getByRole("menuitem", { name: "Edit details" }).click();
  dialog = page.getByRole("dialog", { name: "Edit Starter call" });
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Starter call");
  await expect(dialog.getByLabel("Price", { exact: true })).toHaveValue("999");
  await expect(dialog.getByLabel("Collect with")).toHaveValue("razorpay");
  // Only connected gateways (and Razorpay / Stripe, which can be connected later) are offered.
  await expect(dialog.getByLabel("Collect with").locator("option")).toHaveText(["Razorpay", "Stripe (not connected yet)"]);
  // PayPal is there to see for a currency it takes, and gone again for INR.
  await dialog.getByLabel("Currency").selectOption("USD");
  await expect(dialog.getByLabel("Collect with").locator("option")).toHaveText(["Razorpay", "Stripe (not connected yet)", "PayPal (not connected yet)"]);
  await dialog.getByLabel("Currency").selectOption("INR");
  await expect(dialog.getByLabel("Collect with").locator("option")).toHaveCount(2);

  await dialog.getByLabel("Name", { exact: true }).fill("Strategy call");
  await dialog.getByLabel("Description").fill("A 45-minute call to plan your next launch.");
  await dialog.getByLabel("Price", { exact: true }).fill("1499");
  await dialog.getByLabel("Tag buyers").fill("vip, strategy-call");
  await dialog.getByLabel("Thank-you message").fill("See you on the call!");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  row = page.getByRole("row").filter({ hasText: "Strategy call" });
  await expect(row).toBeVisible();
  await expect(row).toContainText("1,499");
  await expect(page.getByRole("row").filter({ hasText: "Starter call" })).toHaveCount(0);
  const [saved] = await db`select name, description, amount, tags, success_message from products where id = ${call!.id}`;
  expect(saved).toMatchObject({ name: "Strategy call", description: "A 45-minute call to plan your next launch.", amount: 149900, tags: ["vip", "strategy-call"], success_message: "See you on the call!" });

  // The checkout shows the new name, description and price.
  const buyer = await page.context().newPage();
  await buyer.goto(`/pay/${call!.id}`);
  await expect(buyer.getByRole("heading", { name: "Strategy call" })).toBeVisible();
  await expect(buyer.getByText("A 45-minute call to plan your next launch.")).toBeVisible();
  await expect(buyer.getByText(/1,499/).first()).toBeVisible();
  await buyer.close();

  // Bad input is explained in the dialog.
  await row.getByRole("button", { name: /^Settings for / }).click();
  await page.getByRole("menuitem", { name: "Edit details" }).click();
  dialog = page.getByRole("dialog", { name: "Edit Strategy call" });
  await dialog.getByLabel("Or send buyers to").fill("not a link");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Use a full https:// link");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // The workbook becomes the call's order bump, so it can't switch currency while linked.
  await row.getByRole("button", { name: /^Settings for / }).click();
  await page.getByRole("menuitem", { name: "Order bump" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Offer").selectOption(book!.id);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  const workbook = page.getByRole("row").filter({ hasText: "Call workbook" }).filter({ hasNotText: "Strategy call" });
  await workbook.getByRole("button", { name: /^Settings for / }).click();
  await page.getByRole("menuitem", { name: "Edit details" }).click();
  dialog = page.getByRole("dialog", { name: "Edit Call workbook" });
  await dialog.getByLabel("Currency").selectOption("USD");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText('"Strategy call" offers this product');
  const [still] = await db`select currency from products where id = ${book!.id}`;
  expect(still!.currency).toBe("INR");
});
