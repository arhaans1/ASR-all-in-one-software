import { expect, test } from "@playwright/test";
import { createHmac } from "node:crypto";
import { db, newWorkspace, sentTo, unique } from "./helpers";

const CHECKOUT_JS = `window.Razorpay = function (o) {
  this.open = function () {
    location.href = "http://localhost:4010/rzp-sub/" + o.subscription_id + "/pay?callback=" + encodeURIComponent(o.callback_url);
  };
};`;

test("free trial: the buyer starts a 7-day trial (no charge, tagged straight away), the first charge comes when it ends; one trial per buyer", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Trial");

  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);

  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Aligner coaching");
  await dialog.getByLabel("Price", { exact: true }).fill("1499");
  await dialog.getByLabel("Tag buyers").fill("coaching");
  await dialog.getByLabel("Billing").selectOption("subscription");
  await dialog.getByLabel("Free trial (days)").fill("7");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Aligner coaching'`;

  const email = `${unique("trial")}@gmail.com`;
  const subscribe = async () => {
    const buyer = await browser.newPage();
    await buyer.route("https://checkout.razorpay.com/v1/checkout.js", (route) => route.fulfill({ contentType: "application/javascript", body: CHECKOUT_JS }));
    await buyer.goto(`/pay/${product!.id}`);
    await expect(buyer.getByText(/7-day free trial|7 days free|free trial/i).first()).toBeVisible();
    await buyer.getByLabel(/name/i).first().fill("Leela Nair");
    await buyer.getByLabel(/email/i).first().fill(email);
    await buyer.getByLabel(/phone|whatsapp/i).first().fill("98450 12398");
    await buyer.getByRole("button", { name: /pay|subscribe|start|trial/i }).first().click();
    return buyer;
  };
  const buyer = await subscribe();
  await buyer.waitForURL(/\/pay\/return/);

  // Razorpay was asked to start charging in 7 days.
  const created = (await sentTo("razorpay")).filter((r) => r.method === "POST" && r.path === "/v1/subscriptions").at(-1)!.body as { start_at?: number };
  expect(created.start_at! - Date.now() / 1000).toBeGreaterThan(6.9 * 86_400);

  // Trial running: active, no charge, access (tags) straight away.
  const subOf = async () => (await db`select s.id, s.status, s.paid_count, s.trial_ends_at, s.provider_subscription_id, c.tags from subscriptions s join contacts c on c.id = s.contact_id where s.sub_account_id = ${subAccountId} and c.email = ${email}`)[0];
  await expect.poll(async () => (await subOf())?.trial_ends_at ?? null).not.toBeNull();
  const s = (await subOf())!;
  expect(s).toMatchObject({ status: "active", paid_count: 0 });
  expect(s.tags).toEqual(expect.arrayContaining(["coaching", "trial"]));
  expect((new Date(s.trial_ends_at).getTime() - Date.now()) / 86_400_000).toBeGreaterThan(6.9);
  expect((await db`select count(*)::int n from orders where subscription_id = ${s.id}`)[0]!.n).toBe(0);

  // The trial ends: Razorpay charges and sends "subscription.charged" → the first paid order.
  const body = JSON.stringify({
    event: "subscription.charged",
    payload: {
      subscription: { entity: { id: s.provider_subscription_id, notes: { subscription_id: s.id }, current_end: Math.floor(Date.now() / 1000) + 37 * 86_400 } },
      payment: { entity: { id: unique("pay_trialend").replace(/-/g, ""), amount: 149900, status: "captured" } },
    },
  });
  const res = await page.request.post(`/api/payments/webhook/razorpay/${subAccountId}`, {
    data: body,
    headers: { "content-type": "application/json", "x-razorpay-signature": createHmac("sha256", "e2e_webhook_secret").update(body).digest("hex") },
  });
  expect(res.ok()).toBe(true);
  await expect.poll(async () => (await db`select status, amount, subscription_seq from orders where subscription_id = ${s.id}`).map((o) => ({ ...o }))).toEqual([{ status: "paid", amount: 149900, subscription_seq: 1 }]);
  expect((await subOf())!.paid_count).toBe(1);

  // The same buyer can't take a second free trial of it.
  const again = await browser.newPage();
  await again.route("https://checkout.razorpay.com/v1/checkout.js", (route) => route.fulfill({ contentType: "application/javascript", body: CHECKOUT_JS }));
  await again.goto(`/pay/${product!.id}`);
  await again.getByLabel(/name/i).first().fill("Leela Nair");
  await again.getByLabel(/email/i).first().fill(email);
  await again.getByLabel(/phone|whatsapp/i).first().fill("98450 12398");
  const subsSent = async () => (await sentTo("razorpay")).filter((r) => r.method === "POST" && r.path === "/v1/subscriptions");
  const before = (await subsSent()).length;
  await again.getByRole("button", { name: /pay|subscribe|start|trial/i }).first().click();
  await expect.poll(async () => (await subsSent()).length).toBe(before + 1);
  expect(((await subsSent()).at(-1)!.body as { start_at?: number }).start_at).toBeUndefined();
});
