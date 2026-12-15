import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("payment options: the checkout offers pay in full or a deposit plan, and the buyer pays for the one picked", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Options");

  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);

  for (const [name, price] of [["Mastery programme", "9999"], ["Mastery deposit", "2999"]] as const) {
    await page.getByRole("button", { name: "New product" }).first().click();
    dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog.getByLabel("Price", { exact: true }).fill(price);
    await dialog.getByRole("button", { name: "Create product" }).click();
    await expect(dialog).toBeHidden();
  }
  const [main] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Mastery programme'`;
  const [deposit] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Mastery deposit'`;

  // The full-price product offers the deposit as a second choice.
  const row = page.getByRole("row").filter({ hasText: "Mastery programme" });
  await row.getByRole("button", { name: /^Settings for / }).click();
  await page.getByRole("menuitem", { name: "Payment options" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel(/Label for Mastery programme/).fill("Pay in full");
  await dialog.getByLabel("Choice 2").selectOption(deposit!.id);
  await dialog.locator('input[name="label1"]').fill("Start with a deposit");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(row.locator("[data-payment-options]")).toHaveText("Payment options: Start with a deposit");

  // The buyer opens the shared link, switches to the deposit (the link's other parameters come along) and pays for it.
  const buyer = await browser.newPage();
  await buyer.goto(`/pay/${main!.id}?utm_source=ig`);
  const choices = buyer.locator("[data-payment-options] a");
  await expect(choices).toHaveCount(2);
  await expect(choices.nth(0)).toHaveAttribute("aria-current", "page");
  await expect(choices.nth(0)).toContainText("Pay in full");
  await choices.nth(1).click();
  await buyer.waitForURL((u) => u.pathname === `/pay/${deposit!.id}` && u.searchParams.get("from") === main!.id && u.searchParams.get("utm_source") === "ig");
  await expect(buyer.getByRole("heading", { name: "Mastery deposit" })).toBeVisible();
  await expect(buyer.locator("[data-payment-options] a").nth(1)).toHaveAttribute("aria-current", "page");
  await buyer.getByLabel(/name/i).first().fill("Kavya Rao");
  await buyer.getByLabel(/email/i).first().fill(`${unique("opt")}@gmail.com`);
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received|paid/i).first()).toBeVisible();
  const [order] = await db`select product_id, amount from orders where sub_account_id = ${subAccountId} and status = 'paid'`;
  expect(order).toMatchObject({ product_id: deposit!.id, amount: 299900 });

  // The deposit's own link (no ?from) is a plain checkout.
  await buyer.goto(`/pay/${deposit!.id}`);
  await expect(buyer.locator("[data-payment-options]")).toHaveCount(0);
});
