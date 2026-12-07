import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("shipping address: a physical product's checkout asks where to send it and the order shows it", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Kits");

  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Replace keys" })).toBeVisible();

  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Whitening kit");
  await dialog.getByLabel("Price", { exact: true }).fill("1499");
  await dialog.getByRole("checkbox", { name: /shipping address/ }).check();
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id, collect_address from products where sub_account_id = ${subAccountId} and name = 'Whitening kit'`;
  expect(product!.collect_address).toBe(true);

  const buyer = await browser.newPage();
  await buyer.goto(`/pay/${product!.id}`);
  const address = buyer.locator("[data-shipping-address]");
  await expect(address).toBeVisible();
  await buyer.getByLabel(/name/i).first().fill("Kavya Rao");
  await buyer.getByLabel(/email/i).first().fill(`${unique("ship")}@gmail.com`);
  await address.getByLabel("Address", { exact: true }).fill("12 MG Road");
  await address.getByLabel("City", { exact: true }).fill("Bengaluru");
  await address.getByLabel("State", { exact: true }).fill("Karnataka");
  // A short PIN is refused by the server with a clear message.
  await address.getByLabel("PIN code", { exact: true }).fill("5600");
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await expect(buyer.getByText("Enter a 6-digit PIN code")).toBeVisible();
  await address.getByLabel("PIN code", { exact: true }).fill("560038");
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received|paid/i).first()).toBeVisible();

  await page.reload();
  await expect(page.locator("[data-ship-to]").first()).toHaveText("Ship to: 12 MG Road, Bengaluru, Karnataka 560038, IN");

  // Turned off on the row, the checkout stops asking.
  await page.getByRole("row").filter({ hasText: "Whitening kit" }).getByRole("button", { name: "Shipping" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: /shipping address/ }).uncheck();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await buyer.goto(`/pay/${product!.id}`);
  await expect(buyer.locator("[data-shipping-address]")).toHaveCount(0);
});
