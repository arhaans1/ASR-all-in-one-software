import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// docs/PAYMENTS.md "Coupons": edit a coupon, a start date, and once per customer.
test("Coupons: once per customer, a start date, and editing a coupon", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "CouponEdit");
  const products = `/s/${subAccountId}/payments`;

  await page.goto(`${products}/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(products);

  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Masterclass");
  await dialog.getByLabel("Price", { exact: true }).fill("1000");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Masterclass'`;

  // A 10% code, once per customer.
  await page.getByRole("button", { name: "New coupon" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Code").fill("welcome");
  await dialog.getByLabel("Value").fill("10");
  await dialog.getByLabel(/Once per customer/).check();
  await dialog.getByRole("button", { name: "Create coupon" }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole("row").filter({ hasText: "WELCOME" });
  await expect(row).toContainText("Once per customer");

  const email = `${unique("meera")}@gmail.com`;
  const checkout = async (buyer: Page) => {
    await buyer.goto(`/pay/${product!.id}`);
    await buyer.getByLabel("Your name").fill("Meera Nair");
    await buyer.getByLabel("Email").fill(email);
    await buyer.getByLabel("Phone").fill("98450 44444");
    await buyer.getByRole("button", { name: "Have a coupon code?" }).click();
    await buyer.getByLabel("Coupon code").fill("welcome");
    await buyer.getByRole("button", { name: "Apply" }).click();
  };

  // The first order with it is fine.
  const buyer = await browser.newPage();
  await checkout(buyer);
  await expect(buyer.getByText(/WELCOME: ₹100(\.00)? off/)).toBeVisible();
  await buyer.getByRole("button", { name: /Pay ₹900/ }).click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received|paid/i).first()).toBeVisible();

  // The same buyer again: refused when they pay.
  await checkout(buyer);
  await buyer.getByRole("button", { name: /Pay ₹900/ }).click();
  await expect(buyer.getByText("You've already used that code.")).toBeVisible();
  await expect(buyer).toHaveURL(new RegExp(`/pay/${product!.id}`));

  // Edit: 20% off from tomorrow. The row shows it's scheduled; the checkout says it isn't active yet.
  await page.reload();
  await row.getByRole("button", { name: "Edit WELCOME" }).click();
  dialog = page.getByRole("dialog", { name: "Edit WELCOME" });
  await expect(dialog.getByLabel("Code")).toHaveValue("WELCOME");
  await expect(dialog.getByLabel("Value")).toHaveValue("10");
  await expect(dialog.getByLabel(/Once per customer/)).toBeChecked();
  const tomorrow = new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await dialog.getByLabel("Value").fill("20");
  await dialog.getByLabel("Starts on").fill(tomorrow);
  await dialog.getByLabel(/Once per customer/).uncheck();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText("Scheduled");
  await expect(row).toContainText("20% off");
  await expect(row.locator("[data-coupon-starts]")).toBeVisible();
  await expect(row).not.toContainText("Once per customer");

  // No active code, so the checkout shows no coupon box; a link that carries the code is still checked.
  await buyer.goto(`/pay/${product!.id}`);
  await expect(buyer.getByRole("button", { name: "Have a coupon code?" })).toHaveCount(0);
  await buyer.goto(`/pay/${product!.id}?coupon=welcome`);
  await expect(buyer.getByText("That code isn't active yet.")).toBeVisible();

  // Clear the start date: it works again, at 20%, for the same buyer (no longer once per customer).
  await row.getByRole("button", { name: "Edit WELCOME" }).click();
  dialog = page.getByRole("dialog", { name: "Edit WELCOME" });
  await dialog.getByLabel("Starts on").fill("");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).not.toContainText("Scheduled");
  await checkout(buyer);
  await expect(buyer.getByText(/WELCOME: ₹200(\.00)? off/)).toBeVisible();

  // The paid order kept its 10%.
  const [order] = await db`select discount from orders where sub_account_id = ${subAccountId} and status = 'paid'`;
  expect(order!.discount).toBe(10000);
});
