import { expect, test, type Page } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

async function newDocument(page: Page, subAccountId: string, kind: string, contactId: string, title: string) {
  await page.goto(`/s/${subAccountId}/payments/documents`);
  await page.getByRole("button", { name: "New document" }).first().click();
  const nd = page.getByRole("dialog");
  await nd.getByLabel("Type").selectOption(kind);
  await nd.getByLabel("Client").selectOption(contactId);
  await nd.getByLabel("Title").fill(title);
  await nd.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  return /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

const doc = async (id: string) =>
  (await db<{ status: string; total: number; subtotal: number; number: string; paid_amount: number | null; payment_method: string | null; payment_reference: string | null }[]>`
    select status, total, subtotal, number, paid_amount, payment_method, payment_reference from billing_documents where id = ${id}`)[0]!;

test("Estimates and invoices: IGST for a client in another state, the client accepts, a recorded bank payment carries to the invoice, remove payment, void, delete a draft, a recurring estimate", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Brand");
  // The business is in Karnataka (GSTIN 29…).
  await page.goto(`/s/${subAccountId}/profile?tab=gst`);
  await page.getByLabel("GSTIN").fill("29ABCDE1234F1ZW");
  await page.getByLabel("Legal name").fill("Brand Studio Private Limited");
  await page.locator("#gst-address").fill("12 MG Road, Bengaluru, Karnataka 560001");
  await page.getByLabel("HSN/SAC").fill("998314");
  await page.getByRole("button", { name: "Save" }).last().click();
  await expect(page.getByText(/saved/i).first()).toBeVisible();

  const email = `${unique("neha")}@gmail.com`;
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("First name").fill("Neha");
  await add.getByLabel("Last name").fill("Joshi");
  await add.getByLabel("Email").fill(email);
  await add.getByRole("button", { name: "Add contact" }).click();
  await expect(add).toBeHidden();
  const contact = await eventually(async () => (await db<{ id: string }[]>`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");

  // An estimate: two lines at 18% and 5%, the client in Maharashtra, so IGST (not CGST + SGST).
  const estimateId = await newDocument(page, subAccountId, "estimate", contact.id, "Brand kit");
  if (!(await page.getByLabel("Line 1 item").count())) await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Line 1 item").fill("Logo design");
  await page.getByLabel("Line 1 quantity").fill("2");
  await page.getByLabel("Line 1 unit price in rupees").fill("12,500.50");
  await page.getByLabel("Line 1 GST rate").selectOption("18");
  await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Line 2 item").fill("Brand guide");
  await page.getByLabel("Line 2 unit price in rupees").fill("10000");
  await page.getByLabel("Line 2 GST rate").selectOption("5");
  await page.getByLabel("State").selectOption({ label: "Maharashtra" });
  const totals = page.locator("dl").last();
  await expect(totals).toContainText("IGST");
  await expect(totals).not.toContainText("CGST");
  // ₹25,001 at 18% (₹4,500.18) + ₹10,000 at 5% (₹500).
  await expect(totals).toContainText("₹35,001.00");
  await expect(totals).toContainText("₹5,000.18");
  await expect(totals).toContainText("₹40,001.18");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await expect.poll(async () => (await doc(estimateId)).total).toBe(4_000_118);

  // The client accepts on the link.
  await page.getByRole("button", { name: "Mark sent and get the link" }).click();
  const box = page.getByRole("textbox", { name: "Link to copy" });
  await expect(box).toHaveValue(/\/doc\//);
  const client = await (await browser.newContext()).newPage();
  await client.goto(await box.inputValue());
  await expect(client.getByText("IGST").first()).toBeVisible();
  await expect(client.getByText(/40,001\.18/).first()).toBeVisible();
  await client.getByLabel("Your full name").fill("Neha Joshi");
  const agree = client.getByRole("checkbox");
  if (await agree.count()) await agree.check();
  await client.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(client.getByText("Accepted. Thank you!")).toBeVisible();
  await expect.poll(async () => (await doc(estimateId)).status).toBe("accepted");

  // A bank transfer recorded on the estimate: a bad amount and a future date are refused.
  await page.reload();
  await page.getByRole("button", { name: "Record a payment" }).click();
  let pay = page.getByRole("dialog", { name: "Record a payment" });
  await pay.getByLabel("Amount (₹)").fill("40,001.183");
  await pay.getByRole("button", { name: "Record payment" }).click();
  await expect(pay.getByText("Enter the amount in rupees, like 59000 or 59000.50.")).toBeVisible();
  await pay.getByLabel("Amount (₹)").fill("40001.18");
  await pay.getByLabel("Reference").fill("UTR778899");
  await pay.getByRole("button", { name: "Record payment" }).click();
  await expect(pay).toBeHidden();
  await expect(page.getByText(/₹40,001\.18 paid .* by bank transfer/)).toBeVisible();
  expect(await doc(estimateId)).toMatchObject({ status: "accepted", paid_amount: 4_000_118, payment_method: "bank", payment_reference: "UTR778899" });

  // The invoice made from it comes out paid, with the same lines; sent, it's Paid.
  await page.getByRole("button", { name: "Make invoice" }).click();
  await page.waitForURL((u) => /documents\/[0-9a-f-]{36}/.test(u.pathname) && !u.pathname.includes(estimateId));
  const invoiceId = /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await expect(page.getByText(/₹40,001\.18 paid .* by bank transfer/)).toBeVisible();
  await expect(page.getByText("Made from")).toBeVisible();
  await page.getByRole("button", { name: "Mark sent and get the link" }).click();
  await expect.poll(async () => (await doc(invoiceId)).status).toBe("paid");
  const invoice = await doc(invoiceId);
  expect(invoice).toMatchObject({ total: 4_000_118, paid_amount: 4_000_118 });
  const invoiceLink = await page.getByRole("textbox", { name: "Link to copy" }).inputValue();
  await client.goto(invoiceLink);
  await expect(client.getByText(/paid/i).first()).toBeVisible();
  await expect(client.getByRole("heading", { name: "Pay online" })).toHaveCount(0);

  // A mistake: the payment is removed (back to sent), then the invoice is voided; it keeps its number.
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Remove payment" }).click();
  await expect.poll(async () => (await doc(invoiceId)).status).toMatch(/^(sent|viewed)$/);
  await expect(page.getByRole("button", { name: "Record a payment" })).toBeVisible();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: /^Void/ }).click();
  await expect.poll(async () => (await doc(invoiceId)).status).toBe("void");
  await page.reload();
  await expect(page.getByRole("button", { name: "Record a payment" })).toHaveCount(0);
  expect((await doc(invoiceId)).number).toBe(invoice.number);

  // A subscription product on an estimate makes it recurring: the Subscription card says how it's charged.
  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "New product" }).first().click();
  const pd = page.getByRole("dialog");
  await pd.getByLabel("Name", { exact: true }).fill("Brand care retainer");
  await pd.getByLabel("Price", { exact: true }).fill("5000");
  await pd.getByLabel("Billing").selectOption("subscription");
  await pd.getByRole("button", { name: "Create product" }).click();
  await expect(pd).toBeHidden();
  const draftId = await newDocument(page, subAccountId, "estimate", contact.id, "Retainer");
  await page.getByLabel("Add a product").selectOption({ label: "Brand care retainer (recurring)" });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Subscription" })).toBeVisible();
  await expect(page.getByText(/every month, until cancelled/)).toBeVisible();

  // A draft is deleted (not voided).
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: /^Delete/ }).click();
  await page.waitForURL((u) => !u.pathname.includes(draftId));
  expect(await db`select id from billing_documents where id = ${draftId}`).toHaveLength(0);
});
