import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

test("limited stock: only N left, sold out after the last paid order, and raising the limit reopens it", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Cohort");

  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);

  // One seat, with "Only N left" on the checkout page.
  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Live cohort seat");
  await dialog.getByLabel("Price", { exact: true }).fill("4999");
  await dialog.getByLabel("Limited stock").fill("1");
  await dialog.getByRole("checkbox", { name: /Only N left/ }).check();
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("[data-product-stock]")).toHaveText("1 of 1 left");
  const [product] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Live cohort seat'`;

  // The first buyer sees it's the last one and pays.
  const buyer = await browser.newPage();
  await buyer.goto(`/pay/${product!.id}`);
  await expect(buyer.locator("[data-stock-left]")).toHaveText("Only 1 left");
  await buyer.getByLabel(/name/i).first().fill("Kavya Rao");
  await buyer.getByLabel(/email/i).first().fill(`${unique("seat")}@gmail.com`);
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received|paid/i).first()).toBeVisible();

  // Now it's sold out, for the team and for the next buyer.
  await page.reload();
  await expect(page.locator("[data-product-stock]")).toHaveText("Sold out (1)");
  const next = await browser.newPage();
  await next.goto(`/pay/${product!.id}`);
  await expect(next.locator("[data-sold-out]")).toHaveText("Sold out. All 1 have been taken.");
  await expect(next.getByRole("button", { name: /pay/i })).toHaveCount(0);

  // A second seat opens it again.
  await page.getByRole("button", { name: /^Settings for / }).click();
  await page.getByRole("menuitem", { name: "Stock" }).click();
  dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Sold so far: 1 of 1.")).toBeVisible();
  await dialog.getByLabel("How many can be sold").fill("2");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("[data-product-stock]")).toHaveText("1 of 2 left");
  await next.reload();
  await expect(next.locator("[data-stock-left]")).toHaveText("Only 1 left");
  await expect(next.getByRole("button", { name: /pay/i }).first()).toBeVisible();
});
