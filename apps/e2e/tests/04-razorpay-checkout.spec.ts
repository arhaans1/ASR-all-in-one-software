import { expect, test } from "@playwright/test";
import { db, newWorkspace, sentTo, unique } from "./helpers";

test("checkout with Razorpay (test mode): order paid, tags, and a GST invoice for the buyer", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Shop");

  // Business profile with a GSTIN, so paid orders get GST invoices.
  await page.goto(`/s/${subAccountId}/profile?tab=gst`);
  await page.getByLabel("GSTIN").fill("29ABCDE1234F1ZW");
  await page.getByLabel("Legal name").fill("Shop Clinic Private Limited");
  await page.locator("#gst-address").fill("12 MG Road, Bengaluru, Karnataka 560001");
  await page.getByLabel("HSN/SAC").fill("999293");
  await page.getByRole("button", { name: "Save" }).last().click();
  await expect(page.getByText(/saved/i).first()).toBeVisible();

  // Razorpay test keys: checked against Razorpay (the mock) before they're saved.
  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("wrong");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(dialog.getByText(/key|secret|authentication/i).last()).toBeVisible();
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);

  // A product with GST added on top of the price (₹1,000 + 18%).
  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Teeth whitening session");
  await dialog.getByLabel("Price", { exact: true }).fill("1000");
  await dialog.getByLabel("Tag buyers").fill("whitening-customer");
  await dialog.getByRole("checkbox", { name: /GST applicable/ }).check();
  await dialog.getByLabel("The price above").selectOption("exclusive");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Teeth whitening session'`;
  expect(product).toBeTruthy();

  // The buyer checks out.
  const buyer = await browser.newPage();
  const email = `${unique("buyer")}@gmail.com`;
  await buyer.goto(`/pay/${product!.id}`);
  await expect(buyer.getByText("Teeth whitening session").first()).toBeVisible();
  await expect(buyer.getByText(/1,180/).first()).toBeVisible();
  await buyer.getByLabel(/name/i).first().fill("Kavya Rao");
  await buyer.getByLabel(/email/i).first().fill(email);
  await expect(buyer.locator(".asr-dial")).toHaveText("🇮🇳 +91");
  await buyer.getByLabel(/phone|whatsapp/i).first().fill("98450 12347");
  await buyer.getByRole("button", { name: /pay/i }).first().click();

  // Razorpay's hosted page (the mock) shows the amount with GST, then pays and returns to the app.
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await expect(buyer.locator("[data-amount]")).toHaveText("INR 1180.00");
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received|paid/i).first()).toBeVisible();

  const [order] = await db`select o.id, o.status, o.amount, o.tax_amount, o.currency, c.tags from orders o join contacts c on c.id = o.contact_id where o.sub_account_id = ${subAccountId} and c.email = ${email}`;
  expect(order).toMatchObject({ status: "paid", amount: 118000, tax_amount: 18000, currency: "INR" });
  expect(order!.tags).toContain("whitening-customer");
  const created = (await sentTo("razorpay")).filter((r) => r.method === "POST" && r.path === "/v1/payment_links");
  expect(created.at(-1)!.body).toMatchObject({ amount: 118000, currency: "INR" });

  // The GST invoice: from the thank-you page, numbered for the account and financial year.
  await buyer.getByRole("link", { name: /View your GST invoice/ }).click();
  await expect(buyer.getByText("Tax invoice").first()).toBeVisible();
  await expect(buyer.getByText("29ABCDE1234F1ZW").first()).toBeVisible();
  await expect(buyer.getByText(/SHO\/20\d\d-\d\d\/0001/).first()).toBeVisible();
  await expect(buyer.getByText("Kavya Rao").first()).toBeVisible();
  const [invoice] = await db`select number, taxable, cgst, sgst, igst, total from invoices where order_id = ${order!.id}`;
  // Intra-state B2C sale (the seller's state is the place of supply): 9% CGST + 9% SGST.
  expect(invoice).toMatchObject({ taxable: 100000, cgst: 9000, sgst: 9000, igst: 0, total: 118000 });

  // Staff see the paid order and its invoice number on Transactions.
  await page.goto(`/s/${subAccountId}/payments/transactions`);
  await expect(page.getByText(invoice!.number).first()).toBeVisible();
});
