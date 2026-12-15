import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

// docs/FUNNELS.md "Order confirmation": the thank-you page a checkout returns to shows the order just paid.
test("pages: Order confirmation section shows the buyer's order on the thank-you page, and nothing without a payment", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "OrderConfirm");

  // The thank-you page with the section (a sample order in the editor).
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Thank you");
  await dialog.getByLabel("Web address").fill("thanks-order");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Welcome aboard", body: "Your access is on its way." }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  await page.getByRole("button", { name: "Add section" }).first().click();
  const add = page.getByRole("dialog", { name: "Add a section" });
  await add.getByRole("button", { name: "Order confirmation", exact: true }).click();
  const section = page.locator("div.group\\/section").filter({ has: page.getByText("Order confirmation", { exact: true }) });
  await expect(section.getByText("Sample order. Visitors see their own order after paying.")).toBeVisible();
  await expect(section.getByText("Your product")).toBeVisible();
  await expect(section.getByText("₹2,498.00")).toBeVisible();
  await eventually(async () => {
    const [row] = await db`select content from pages where id = ${pageId}`;
    return (row!.content.sections as { type: string }[]).some((s) => s.type === "orderConfirmation");
  }, "the saved section");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  // Opened without paying: the section isn't there.
  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/thanks-order`);
  await expect(visitor.getByRole("heading", { name: "Welcome aboard" })).toBeVisible();
  await expect(visitor.locator("[data-order-confirmation]")).toHaveCount(0);
  await visitor.goto(`/p/${subAccountId}/thanks-order?asr_ty=o.00000000-0000-4000-8000-000000000000.forged`);
  await expect(visitor.getByRole("heading", { name: "Welcome aboard" })).toBeVisible();
  await expect(visitor.locator("[data-order-confirmation]")).toHaveCount(0);
  await visitor.close();

  // Razorpay test keys and a product that returns buyers to the thank-you page.
  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let keys = page.getByRole("dialog");
  await keys.getByLabel("Key id").fill("rzp_test_e2e123");
  await keys.getByLabel("Key secret").fill("e2e_test_secret");
  await keys.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await keys.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "New product" }).first().click();
  keys = page.getByRole("dialog");
  await keys.getByLabel("Name", { exact: true }).fill("Fertility starter course");
  await keys.getByLabel("Price", { exact: true }).fill("1999");
  await keys.getByRole("button", { name: "Create product" }).click();
  await expect(keys).toBeHidden();
  const [product] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Fertility starter course'`;
  const thanks = `${new URL(page.url()).origin}/p/${subAccountId}/thanks-order`;
  await db`update products set redirect_url = ${thanks} where id = ${product!.id}`;

  // The buyer pays and lands on the thank-you page with their order.
  const buyer = await browser.newPage();
  await buyer.goto(`/pay/${product!.id}`);
  await buyer.getByLabel(/name/i).first().fill("Kavya Rao");
  await buyer.getByLabel(/email/i).first().fill(`${unique("buyer")}@gmail.com`);
  await buyer.getByLabel(/phone|whatsapp/i).first().fill("98450 12348");
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/p\/[0-9a-f-]{36}\/thanks-order\?.*asr_ty=o\./);
  const order = buyer.locator("[data-order-confirmation]");
  await expect(order.getByRole("heading", { name: "Thank you, Kavya! Your order is confirmed" })).toBeVisible();
  await expect(order.getByText("Fertility starter course")).toBeVisible();
  await expect(order.getByText("Total paid")).toBeVisible();
  await expect(order.getByText("₹1,999.00").first()).toBeVisible();
  const [paid] = await db`select id from orders where sub_account_id = ${subAccountId} and status = 'paid'`;
  await expect(order.getByText(`Order #${paid!.id.slice(0, 8).toUpperCase()}`)).toBeVisible();
  // No email or phone on the page.
  await expect(order.getByText("98450")).toHaveCount(0);
  await buyer.close();
});
