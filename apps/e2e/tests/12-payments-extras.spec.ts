import { expect, test } from "@playwright/test";
import { db, newWorkspace, sentTo, unique } from "./helpers";

test("payments: order bump + coupon at checkout, then a partial refund from the orders list", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Store");

  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e456");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);

  // Two products: the course and a workbook offered as its order bump.
  for (const [name, price] of [["Smile course", "2000"], ["Workbook", "300"]] as const) {
    await page.getByRole("button", { name: "New product" }).first().click();
    dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog.getByLabel("Price", { exact: true }).fill(price);
    await dialog.getByRole("button", { name: "Create product" }).click();
    await expect(dialog).toBeHidden();
  }
  const [course] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Smile course'`;
  const [workbook] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Workbook'`;
  const courseRow = page.getByRole("row").filter({ hasText: "Smile course" });
  await courseRow.getByRole("button", { name: /^Settings for / }).click();
  await page.getByRole("menuitem", { name: "Order bump" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Offer").selectOption(workbook!.id);
  await dialog.getByLabel("Headline").fill("Add the workbook for ₹300");
  await dialog.getByRole("button", { name: /Save/ }).click();
  await expect(dialog).toBeHidden();
  await expect(courseRow.getByText("Order bump: Workbook")).toBeVisible();

  // A 10% coupon.
  await page.getByRole("button", { name: "New coupon" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Code").fill("smile10");
  await dialog.getByLabel("Value").fill("10");
  await dialog.getByRole("button", { name: "Create coupon" }).click();
  await expect(dialog).toBeHidden();

  // Checkout: bump ticked, coupon applied (typed in lower case) → (2,000 + 300) − 10% = ₹2,070.
  const buyer = await browser.newPage();
  const email = `${unique("anil")}@gmail.com`;
  await buyer.goto(`/pay/${course!.id}`);
  await buyer.getByLabel("Your name").fill("Anil Kumar");
  await buyer.getByLabel("Email").fill(email);
  await buyer.getByLabel("Phone").fill("98450 33333");
  await buyer.getByRole("checkbox", { name: /Add the workbook/ }).check();
  await expect(buyer.getByText("₹2,300").first()).toBeVisible();
  await buyer.getByRole("button", { name: "Have a coupon code?" }).click();
  await buyer.getByLabel("Coupon code").fill("nope");
  await buyer.getByRole("button", { name: "Apply" }).click();
  await expect(buyer.getByText(/isn't valid|not valid|doesn't exist|expired/i)).toBeVisible();
  await buyer.getByLabel("Coupon code").fill("smile10");
  await buyer.getByRole("button", { name: "Apply" }).click();
  await expect(buyer.getByText(/SMILE10: ₹230(\.00)? off/)).toBeVisible();
  await buyer.getByRole("button", { name: /Pay ₹2,070/ }).click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await expect(buyer.locator("[data-amount]")).toHaveText("INR 2070.00");
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received|paid/i).first()).toBeVisible();

  const [order] = await db`select o.id, o.status, o.amount, o.subtotal, o.discount, o.bump_amount, o.coupon_code, c.phone from orders o join contacts c on c.id = o.contact_id where o.sub_account_id = ${subAccountId} and c.email = ${email}`;
  expect(order).toMatchObject({ status: "paid", amount: 207000, subtotal: 230000, discount: 23000, bump_amount: 30000, coupon_code: "SMILE10" });

  // The sale on Transactions (bump and coupon on its details), then a partial refund of ₹500 from there.
  await page.goto(`/s/${subAccountId}/payments/transactions?q=Anil`);
  const orderRow = page.getByRole("row").filter({ hasText: "Anil Kumar" }).first();
  await expect(orderRow.getByText("₹2,070.00")).toBeVisible();
  await orderRow.getByRole("link", { name: /^Open sale from Anil Kumar/ }).click();
  await page.waitForURL(new RegExp(`/payments/transactions/${order!.id}$`));
  await expect(page.locator("[data-order-detail]").getByText("SMILE10: −₹230.00")).toBeVisible();
  await page.getByRole("button", { name: "Refund" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Amount").fill("500");
  await dialog.getByLabel("Reason").fill("Workbook not needed");
  await dialog.getByRole("button", { name: "Refund" }).click();
  await expect(dialog).toBeHidden();
  const sent = (await sentTo("razorpay")).filter((r) => r.method === "POST" && /\/refund$/.test(r.path));
  expect(sent.at(-1)!.body).toMatchObject({ amount: 50000 });
  await expect.poll(async () => (await db`select status, amount from refunds where order_id = ${order!.id}`)[0]).toMatchObject({ amount: 50000 });
  const [after] = await db`select status, refunded_amount from orders where id = ${order!.id}`;
  expect(after).toMatchObject({ status: "paid", refunded_amount: 50000 });
  // What's left can still be refunded; the refund is listed with its reason.
  await page.reload();
  await expect(page.getByRole("button", { name: "Refund" })).toBeVisible();
  await expect(page.locator("[data-refund]").getByText("Workbook not needed")).toBeVisible();
  await expect(page.locator("[data-refund]").getByText("−₹500.00")).toBeVisible();
});
