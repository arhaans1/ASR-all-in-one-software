import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// From the order's page under Payments → Transactions.
async function refund(page: Page, subAccountId: string, orderId: string, amount?: string) {
  await page.goto(`/s/${subAccountId}/payments/transactions/${orderId}`);
  await page.getByRole("button", { name: "Refund" }).click();
  const dialog = page.getByRole("dialog");
  if (amount) await dialog.getByLabel("Amount").fill(amount);
  await dialog.getByLabel("Reason").fill("Session not needed");
  await dialog.getByRole("button", { name: "Refund" }).click();
  await expect(dialog).toBeHidden();
}

test("GST credit notes: a refund of a GST order gets a credit note for its share of the invoice, a second one for the rest, numbered in their own series", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Credit");
  await page.goto(`/s/${subAccountId}/profile?tab=gst`);
  await page.getByLabel("GSTIN").fill("29ABCDE1234F1ZW");
  await page.getByLabel("Legal name").fill("Credit Clinic Private Limited");
  await page.locator("#gst-address").fill("12 MG Road, Bengaluru, Karnataka 560001");
  await page.getByLabel("HSN/SAC").fill("999293");
  await page.getByRole("button", { name: "Save" }).last().click();
  await expect(page.getByText(/saved/i).first()).toBeVisible();

  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e456");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);

  // ₹1,000 + 18% GST.
  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Skin consult");
  await dialog.getByLabel("Price", { exact: true }).fill("1000");
  await dialog.getByRole("checkbox", { name: /GST applicable/ }).check();
  await dialog.getByLabel("The price above").selectOption("exclusive");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db<{ id: string }[]>`select id from products where sub_account_id = ${subAccountId} and name = 'Skin consult'`;

  const buyer = await (await browser.newContext()).newPage();
  const email = `${unique("anjali")}@gmail.com`;
  await buyer.goto(`/pay/${product!.id}`);
  await buyer.getByLabel(/name/i).first().fill("Anjali Nair");
  await buyer.getByLabel(/email/i).first().fill(email);
  await buyer.getByLabel(/phone|whatsapp/i).first().fill("98450 12399");
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  const [order] = await db<{ id: string }[]>`select o.id from orders o join contacts c on c.id = o.contact_id where o.sub_account_id = ${subAccountId} and c.email = ${email}`;
  const [invoice] = await db<{ id: string; number: string }[]>`select id, number from invoices where order_id = ${order!.id}`;
  expect(invoice).toBeTruthy();

  // ₹295 back (a quarter of ₹1,180): the credit note takes back ₹250 + ₹22.50 CGST + ₹22.50 SGST.
  await refund(page, subAccountId, order!.id, "295");
  const list = `/s/${subAccountId}/payments/transactions?q=Anjali`;
  await page.goto(list);
  const sale = page.locator("[data-transaction-type=sale]").filter({ hasText: "Anjali Nair" });
  await expect(sale.getByText("₹295.00 refunded")).toBeVisible();
  await expect(sale.getByRole("link", { name: invoice!.number })).toBeVisible();
  const notes = async () =>
    db<{ id: string; number: string; taxable: number; cgst: number; sgst: number; igst: number; total: number }[]>`
      select id, number, taxable, cgst, sgst, igst, total from credit_notes where invoice_id = ${invoice!.id} order by created_at`;
  // Issued by itself with the refund.
  let cn = await notes();
  expect(cn).toHaveLength(1);
  expect(cn[0]).toMatchObject({ taxable: 25000, cgst: 2250, sgst: 2250, igst: 0, total: 29500 });
  expect(cn[0]!.number).not.toBe(invoice!.number);
  await page.reload();
  await page.locator("[data-transaction-type=refund]").filter({ hasText: "Anjali Nair" }).first().getByRole("link", { name: cn[0]!.number }).click();
  await expect(page).toHaveURL(new RegExp(`/payments/credit-notes/${cn[0]!.id}`));
  await expect(page.getByText(/credit note/i).first()).toBeVisible();
  await expect(page.getByText(invoice!.number).first()).toBeVisible();
  await expect(page.getByText(/295\.00/).first()).toBeVisible();

  // The rest (₹885): a second credit note; together they add up to the invoice.
  await refund(page, subAccountId, order!.id);
  await expect(page.locator("[data-order-detail]").getByText("Refunded", { exact: true })).toBeVisible();
  cn = await notes();
  expect(cn).toHaveLength(2);
  expect(cn[1]).toMatchObject({ taxable: 75000, cgst: 6750, sgst: 6750, total: 88500 });
  expect(cn[1]!.number).not.toBe(cn[0]!.number);
  // The order's page lists its invoice and both credit notes; the list shows it Refunded.
  await page.reload();
  const links = page.getByRole("main").getByRole("link");
  for (const n of [invoice!.number, cn[0]!.number, cn[1]!.number]) await expect(links.filter({ hasText: n })).toBeVisible();
  await page.goto(list);
  await expect(page.locator("[data-transaction-type=sale]").filter({ hasText: "Anjali Nair" }).getByText("Refunded", { exact: true })).toBeVisible();
});
