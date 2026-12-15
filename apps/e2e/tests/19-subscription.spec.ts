import { expect, test } from "@playwright/test";
import { createHmac } from "node:crypto";
import { db, newWorkspace, sentTo, unique } from "./helpers";

// Razorpay Checkout's script, replaced by one that goes to the mock's stand-in (it pays and posts the signed result back).
const CHECKOUT_JS = `window.Razorpay = function (o) {
  this.open = function () {
    location.href = "http://localhost:4010/rzp-sub/" + o.subscription_id + "/pay?callback=" + encodeURIComponent(o.callback_url);
  };
};`;

test("subscription: the buyer pays the first month through Razorpay Checkout (signed callback), a signed renewal webhook (delivered twice) adds month two once; staff cancel at period end", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Club");

  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);

  // ₹999 a month, charged until cancelled.
  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Smile Club membership");
  await dialog.getByLabel("Price", { exact: true }).fill("999");
  await dialog.getByLabel("Tag buyers").fill("club-member");
  await dialog.getByLabel("Billing").selectOption("subscription");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Smile Club membership'`;

  // The buyer subscribes.
  const buyer = await browser.newPage();
  await buyer.route("https://checkout.razorpay.com/v1/checkout.js", (route) => route.fulfill({ contentType: "application/javascript", body: CHECKOUT_JS }));
  const email = `${unique("member")}@gmail.com`;
  await buyer.goto(`/pay/${product!.id}`);
  await expect(buyer.getByText("Smile Club membership").first()).toBeVisible();
  await buyer.getByLabel(/name/i).first().fill("Nisha Pai");
  await buyer.getByLabel(/email/i).first().fill(email);
  await buyer.getByLabel(/phone|whatsapp/i).first().fill("98450 12399");
  await buyer.getByRole("button", { name: /pay|subscribe|start/i }).first().click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received|paid|active/i).first()).toBeVisible();

  // Razorpay saw a monthly plan for ₹999 and a subscription on it.
  const rzp = await sentTo("razorpay");
  const plan = rzp.filter((r) => r.method === "POST" && r.path === "/v1/plans").at(-1)!.body as { period: string; interval: number; item: { amount: number } };
  expect(plan).toMatchObject({ period: "monthly", interval: 1, item: { amount: 99900 } });

  // The signed callback recorded the first charge: subscription active, one paid order, buyer tagged.
  const subOf = async () => (await db`select s.id, s.status, s.paid_count, s.provider_subscription_id, c.tags from subscriptions s join contacts c on c.id = s.contact_id where s.sub_account_id = ${subAccountId} and c.email = ${email}`)[0];
  await expect.poll(subOf).toMatchObject({ status: "active", paid_count: 1 });
  const s = await subOf();
  expect(s!.tags).toContain("club-member");
  const orders = await db`select status, amount, subscription_seq from orders where subscription_id = ${s!.id}`;
  expect(orders).toEqual([{ status: "paid", amount: 99900, subscription_seq: 1 }]);

  // Next month: Razorpay's signed "subscription.charged" webhook records the renewal, once even if it's delivered twice.
  const nextEnd = Math.floor(Date.now() / 1000) + 60 * 86_400;
  const renewal = JSON.stringify({
    event: "subscription.charged",
    payload: {
      subscription: { entity: { id: s!.provider_subscription_id, notes: { subscription_id: s!.id }, current_end: nextEnd } },
      payment: { entity: { id: unique("pay_renewal").replace(/-/g, ""), amount: 99900, status: "captured" } },
    },
  });
  const signature = createHmac("sha256", "e2e_webhook_secret").update(renewal).digest("hex");
  for (let i = 0; i < 2; i++) {
    const res = await page.request.post(`/api/payments/webhook/razorpay/${subAccountId}`, { data: renewal, headers: { "content-type": "application/json", "x-razorpay-signature": signature } });
    expect(res.ok()).toBe(true);
  }
  const bad = await page.request.post(`/api/payments/webhook/razorpay/${subAccountId}`, { data: renewal, headers: { "content-type": "application/json", "x-razorpay-signature": "0".repeat(64) } });
  expect(bad.ok()).toBe(false);
  await expect
    .poll(async () => (await db`select status, amount, subscription_seq from orders where subscription_id = ${s!.id} order by subscription_seq`).map((o) => ({ ...o })))
    .toEqual([
      { status: "paid", amount: 99900, subscription_seq: 1 },
      { status: "paid", amount: 99900, subscription_seq: 2 },
    ]);
  const [renewed] = await db`select paid_count, current_period_end from subscriptions where id = ${s!.id}`;
  expect(renewed!.paid_count).toBe(2);
  expect(Math.round(new Date(renewed!.current_period_end).getTime() / 1000)).toBe(nextEnd);

  // Staff cancel it at the end of the paid period: Razorpay is told, the subscription stays active until then.
  await page.reload();
  const row = page.getByRole("row").filter({ hasText: "Nisha" }).filter({ hasText: "Smile Club" });
  await row.getByRole("button", { name: "Cancel" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("When").selectOption("period_end");
  await dialog.getByRole("button", { name: "Cancel it" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await sentTo("razorpay")).some((r) => r.method === "POST" && r.path === `/v1/subscriptions/${s!.provider_subscription_id}/cancel`)).toBe(true);
  const [after] = await db`select status, cancel_at_period_end from subscriptions where id = ${s!.id}`;
  expect(after).toMatchObject({ status: "active", cancel_at_period_end: true });
});
