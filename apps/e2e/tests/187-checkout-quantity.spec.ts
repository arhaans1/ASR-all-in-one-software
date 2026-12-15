import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("checkout quantity: buyers pick how many, the total follows and the order keeps the quantity", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Honey");

  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);

  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Honey jar");
  await dialog.getByLabel("Price", { exact: true }).fill("250");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Honey jar'`;

  // Without a maximum the checkout sells one, with no picker.
  const buyer = await browser.newPage();
  await buyer.goto(`/pay/${product!.id}`);
  await expect(buyer.locator("[data-quantity]")).toHaveCount(0);

  await page.getByRole("row").filter({ hasText: "Honey jar" }).getByRole("button", { name: /^Settings for / }).click();
  await page.getByRole("menuitem", { name: "Stock" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Most a buyer can choose per order").fill("3");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  const [saved] = await db`select quantity_max from products where id = ${product!.id}`;
  expect(saved!.quantity_max).toBe(3);

  await buyer.goto(`/pay/${product!.id}`);
  const picker = buyer.locator("[data-quantity]");
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: "One more" }).click();
  await picker.getByRole("button", { name: "One more" }).click();
  await expect(picker.getByLabel("Quantity")).toHaveValue("3");
  // The picker stops at the product's maximum.
  await expect(picker.getByRole("button", { name: "One more" })).toBeDisabled();
  await expect(buyer.getByRole("button", { name: "Pay ₹750.00" })).toBeVisible();

  await buyer.getByLabel(/name/i).first().fill("Meera Iyer");
  await buyer.getByLabel(/email/i).first().fill(`${unique("qty")}@gmail.com`);
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);

  const [order] = await db`select quantity, amount, status from orders where product_id = ${product!.id}`;
  expect(order).toMatchObject({ quantity: 3, amount: 75000, status: "paid" });
  await page.goto(`/s/${subAccountId}/payments/transactions`);
  await expect(page.locator("[data-order-quantity]").first()).toHaveText("× 3");
});
