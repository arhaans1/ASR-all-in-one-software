import { expect, test } from "@playwright/test";
import { createHmac } from "node:crypto";
import { db, newWorkspace, sentTo, unique } from "./helpers";

// Razorpay Checkout's script, replaced by one that goes to the mock's stand-in (it pays and posts the signed result back).
const CHECKOUT_JS = `window.Razorpay = function (o) {
  this.open = function () {
    location.href = "http://localhost:4010/rzp-sub/" + o.subscription_id + "/pay?callback=" + encodeURIComponent(o.callback_url);
  };
};`;

test("instalments: three monthly payments; Razorpay is asked for exactly three; after the third the plan is complete", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Aligners");

  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);

  // ₹5,000 a month, three times.
  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Clear aligner plan");
  await dialog.getByLabel("Price", { exact: true }).fill("5000");
  await dialog.getByLabel("Billing").selectOption("instalments");
  await dialog.getByLabel("Number of instalments").fill("3");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id, billing, instalment_count from products where sub_account_id = ${subAccountId} and name = 'Clear aligner plan'`;
  expect(product).toMatchObject({ billing: "instalments", instalment_count: 3 });

  // The buyer is told what they're agreeing to, and pays the first instalment.
  const buyer = await browser.newPage();
  await buyer.route("https://checkout.razorpay.com/v1/checkout.js", (route) => route.fulfill({ contentType: "application/javascript", body: CHECKOUT_JS }));
  const email = `${unique("patient")}@gmail.com`;
  await buyer.goto(`/pay/${product!.id}`);
  await expect(buyer.getByText(/3 payments of ₹5,000(\.00)? in all: one now, then every month/)).toBeVisible();
  await buyer.getByLabel(/name/i).first().fill("Farah Khan");
  await buyer.getByLabel(/email/i).first().fill(email);
  await buyer.getByLabel(/phone|whatsapp/i).first().fill("98450 12377");
  await buyer.getByRole("button", { name: /pay|subscribe|start/i }).first().click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received|paid|active/i).first()).toBeVisible();

  // Razorpay was asked for a monthly plan of ₹5,000 and a subscription of exactly 3 charges.
  const rzp = await sentTo("razorpay");
  const plan = rzp.filter((r) => r.method === "POST" && r.path === "/v1/plans").at(-1)!.body as { period: string; interval: number; item: { amount: number } };
  expect(plan).toMatchObject({ period: "monthly", interval: 1, item: { amount: 500000 } });
  const sub = rzp.filter((r) => r.method === "POST" && r.path === "/v1/subscriptions").at(-1)!.body as { total_count: number };
  expect(sub.total_count).toBe(3);

  const subOf = async () => (await db`select s.id, s.status, s.paid_count, s.total_count, s.provider_subscription_id from subscriptions s join contacts c on c.id = s.contact_id where s.sub_account_id = ${subAccountId} and c.email = ${email}`)[0];
  await expect.poll(subOf).toMatchObject({ status: "active", paid_count: 1, total_count: 3 });
  const s = (await subOf())!;

  // Months two and three arrive as Razorpay's signed "subscription.charged" webhooks.
  const charge = async (n: number) => {
    const body = JSON.stringify({
      event: "subscription.charged",
      payload: {
        subscription: { entity: { id: s.provider_subscription_id, notes: { subscription_id: s.id }, current_end: Math.floor(Date.now() / 1000) + (n + 1) * 30 * 86_400 } },
        payment: { entity: { id: unique(`pay_inst${n}`).replace(/-/g, ""), amount: 500000, status: "captured" } },
      },
    });
    const res = await page.request.post(`/api/payments/webhook/razorpay/${subAccountId}`, {
      data: body,
      headers: { "content-type": "application/json", "x-razorpay-signature": createHmac("sha256", "e2e_webhook_secret").update(body).digest("hex") },
    });
    expect(res.ok()).toBe(true);
  };
  await charge(2);
  await expect.poll(subOf).toMatchObject({ status: "active", paid_count: 2 });
  await charge(3);
  await expect.poll(subOf).toMatchObject({ status: "completed", paid_count: 3 });
  const orders = await db`select status, amount, subscription_seq from orders where subscription_id = ${s.id} order by subscription_seq`;
  expect(orders.map((o) => ({ ...o }))).toEqual([1, 2, 3].map((n) => ({ status: "paid", amount: 500000, subscription_seq: n })));

  // The contact's timeline says so, and staff see it as complete, with nothing to cancel.
  const [note] = await db`select n.body from contact_notes n join contacts c on c.id = n.contact_id where c.email = ${email} and n.body like 'All 3 instalments%'`;
  expect(note!.body).toBe('All 3 instalments of "Clear aligner plan" paid');
  await page.goto(`/s/${subAccountId}/payments`);
  const row = page.getByRole("row").filter({ hasText: "Farah" }).filter({ hasText: "Clear aligner plan" });
  await expect(row.getByText(/complete/i)).toBeVisible();
  await expect(row.getByRole("button", { name: "Cancel" })).toHaveCount(0);
});
