import { expect, test, type Page } from "@playwright/test";
import { createHmac } from "node:crypto";
import { createAgency, createLogin, db, sentTo, signUp, unique } from "./helpers";

// Razorpay Checkout's script, replaced by one that goes to the mock's stand-in (it pays and posts the signed result back).
const CHECKOUT_JS = `window.Razorpay = function (o) {
  this.open = function () {
    location.href = "http://localhost:4010/rzp-sub/" + o.subscription_id + "/pay?callback=" + encodeURIComponent(o.callback_url);
  };
};`;

async function subscribe(browser: import("@playwright/test").Browser, productId: string, email: string) {
  const buyer = await browser.newPage();
  await buyer.route("https://checkout.razorpay.com/v1/checkout.js", (route) => route.fulfill({ contentType: "application/javascript", body: CHECKOUT_JS }));
  await buyer.goto(`/pay/${productId}`);
  await buyer.getByLabel(/name/i).first().fill("Meera Iyer");
  await buyer.getByLabel(/email/i).first().fill(email);
  await buyer.getByLabel(/phone|whatsapp/i).first().fill("98450 12377");
  await buyer.getByRole("button", { name: /pay|subscribe|start/i }).first().click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received|paid|active/i).first()).toBeVisible();
  await buyer.close();
}

test("selling client accounts on a subscription: the first charge creates the account; a failed payment pauses it straight away, a payment clears it; cancelling pauses it; subscribing again brings it back", async ({ page, browser }) => {
  await signUp(page, "Seller Owner", `${unique("seller")}@e2e.test`);
  const agencyId = await createAgency(page, `Seller Agency ${unique("a")}`);
  // The platform owner puts the agency on Starter (5 accounts): Free's one place goes to its own workspace.
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;

  await page.goto(`/agency/${agencyId}/features`);
  await page.getByRole("button", { name: "New plan" }).first().click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Growth");
  await dialog.getByLabel("Price (₹)").fill("2999");
  await dialog.getByLabel("Billed").selectOption("month");
  await dialog.getByRole("button", { name: "Create plan" }).click();
  await expect.poll(async () => (await db`select count(*)::int n from plans where agency_id = ${agencyId} and name = 'Growth'`)[0]!.n).toBe(1);
  const [plan] = await db`select id from plans where agency_id = ${agencyId} and name = 'Growth'`;

  // The agency's own workspace sells it monthly, with live keys (test-mode payments never create accounts).
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Seller HQ");
  await dialog.getByLabel("Kind").selectOption("internal");
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}/);
  const hq = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.goto(`/s/${hq}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_live_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();
  await page.goto(`/s/${hq}/payments`);
  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Growth monthly");
  await dialog.getByLabel("Price", { exact: true }).fill("2999");
  await dialog.getByLabel("Billing").selectOption("subscription");
  await dialog.getByLabel("Sells a client plan").selectOption(plan!.id);
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id from products where sub_account_id = ${hq} and name = 'Growth monthly'`;

  // The first charge: a client account on Growth, paid for by the subscription, and one owner invitation.
  const buyerEmail = `${unique("dr-iyer")}@gmail.com`;
  await subscribe(browser, product!.id, buyerEmail);
  const accounts = async () => (await db`select id, plan_id, billing_subscription_id, billing_paused_at, billing_pause_reason from sub_accounts where agency_id = ${agencyId} and kind = 'client'`).map((r) => ({ ...r }));
  await expect.poll(async () => (await accounts()).length).toBe(1);
  const [account] = await accounts();
  const [sub] = await db`select id, provider_subscription_id from subscriptions where sub_account_id = ${hq}`;
  expect(account).toMatchObject({ plan_id: plan!.id, billing_subscription_id: sub!.id, billing_paused_at: null });
  const invites = async () => (await sentTo("resend")).filter((r) => JSON.stringify(r.body).includes(buyerEmail));
  await expect.poll(async () => (await invites()).length).toBe(1);
  const link = /https?:\/\/[^"\s<>]+\/invite\/[\w-]{20,}/.exec(JSON.stringify((await invites())[0]!.body))![0]!;

  const ctx = await browser.newContext();
  const owner = await ctx.newPage();
  await createLogin(owner, "Meera Iyer", buyerEmail);
  await owner.waitForURL(new RegExp(`/s/${account!.id}`));
  await owner.goto(new URL(link).pathname);
  await owner.waitForURL(new RegExp(`/s/${account!.id}`));

  // Razorpay's signed webhooks for the subscription.
  const webhook = async (event: string, extra: Record<string, unknown> = {}) => {
    const body = JSON.stringify({ event, payload: { subscription: { entity: { id: sub!.provider_subscription_id, notes: { subscription_id: sub!.id }, current_end: Math.floor(Date.now() / 1000) + 30 * 86_400 } }, ...extra } });
    const res = await page.request.post(`/api/payments/webhook/razorpay/${hq}`, {
      data: body,
      headers: { "content-type": "application/json", "x-razorpay-signature": createHmac("sha256", "e2e_webhook_secret").update(body).digest("hex") },
    });
    expect(res.ok()).toBe(true);
  };
  const card = (p: Page) => p.locator("div.rounded-xl").filter({ has: p.getByText("Meera", { exact: false }) }).filter({ hasText: "Client business" });

  // A payment fails: paused straight away (the default, no grace period); the client's team is shut out.
  await webhook("subscription.pending");
  await expect.poll(async () => (await accounts())[0]!.billing_pause_reason).toBe("payment_failed");
  expect(new Date((await accounts())[0]!.billing_paused_at!).getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
  await page.goto(`/agency/${agencyId}`);
  await expect(card(page).getByText("Paused: payment failed")).toBeVisible();
  await owner.reload();
  await expect(owner.getByRole("heading", { name: "This account is paused" })).toBeVisible();

  // Razorpay retries and the payment goes through: the account is back on.
  await webhook("subscription.charged", { payment: { entity: { id: unique("pay_retry").replace(/-/g, ""), amount: 299900, status: "captured" } } });
  await expect.poll(async () => (await accounts())[0]!).toMatchObject({ billing_paused_at: null });
  await page.reload();
  await expect(card(page).getByText(/Payment failed|Paused/)).toHaveCount(0);
  await owner.reload();
  await expect(owner.getByRole("navigation").first()).toBeVisible();
  await expect(owner.getByRole("heading", { name: "This account is paused" })).toHaveCount(0);

  // Cancelled: paused straight away. The client's team is shut out; the agency still gets in, with a banner.
  await webhook("subscription.cancelled");
  await expect.poll(async () => (await accounts())[0]!.billing_pause_reason).toBe("cancelled");
  await owner.reload();
  await expect(owner.getByRole("heading", { name: "This account is paused" })).toBeVisible();
  await page.reload();
  await expect(card(page).getByText(/Paused: subscription ended/)).toBeVisible();
  await page.goto(`/s/${account!.id}`);
  await expect(page.getByText(/This account is paused for its client's team \(subscription ended\)/)).toBeVisible();

  // She subscribes again: the same account comes back on, with no second account and no second invitation.
  await subscribe(browser, product!.id, buyerEmail);
  await expect.poll(async () => (await accounts())[0]!.billing_paused_at).toBeNull();
  expect(await accounts()).toHaveLength(1);
  expect((await accounts())[0]!.billing_subscription_id).not.toBe(sub!.id);
  expect(await invites()).toHaveLength(1);
  await owner.reload();
  await expect(owner.getByRole("heading", { name: "This account is paused" })).toHaveCount(0);
  await ctx.close();
});
