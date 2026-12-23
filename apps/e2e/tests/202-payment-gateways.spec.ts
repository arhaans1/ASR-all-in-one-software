import { expect, test } from "@playwright/test";
import { createHash, createHmac } from "node:crypto";
import { db, newWorkspace, sentTo, unique } from "./helpers";

// PayU, Cashfree and Instamojo (docs/PAYMENTS.md "PayU, Cashfree and Instamojo"): the gateways' test hosts are the
// local mock (servers/mocks.ts); no request ever reaches a real gateway.

const CF_SECRET = "cfsk_ma_test_e2esecret01";

test("Cashfree (test mode): connect, a one-time product, checkout to the payment link, and the signed webhook marks it paid", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Gateways");

  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Cashfree" }).click();
  let dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Mode")).toHaveValue("test");
  await dialog.getByLabel("App ID").fill("TEST_e2e_app_01");
  await dialog.getByLabel("Secret key").fill(CF_SECRET);
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-gateway="cashfree"]').getByText("Test mode")).toBeVisible();
  await expect(page.locator('[data-gateway="cashfree"] [data-gateway-status]')).toHaveText("Connected");
  const [account] = await db`select provider, public_key, test_mode, key_hint, encrypted_webhook_secret is not null as has_hook from payment_accounts where sub_account_id = ${subAccountId}`;
  expect(account).toMatchObject({ provider: "cashfree", public_key: "TEST_e2e_app_01", test_mode: 1, key_hint: "et01", has_hook: true });
  // The keys were checked against Cashfree's sandbox (the mock).
  expect((await sentTo("cashfree")).some((r) => r.method === "GET" && r.path.startsWith("/pg/links/"))).toBe(true);

  // Subscriptions can't pick Cashfree; a one-time product can.
  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Breathwork class");
  await dialog.getByLabel("Price", { exact: true }).fill("750");
  await dialog.getByLabel("Billing").selectOption("subscription");
  await expect(dialog.getByLabel("Collect with").locator("option", { hasText: "Cashfree" })).toHaveCount(0);
  await dialog.getByLabel("Billing").selectOption("one_time");
  await dialog.getByLabel("Collect with").selectOption("cashfree");
  await dialog.getByLabel("Tag buyers").fill("breathwork");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id, provider from products where sub_account_id = ${subAccountId} and name = 'Breathwork class'`;
  expect(product).toMatchObject({ provider: "cashfree" });

  // The buyer checks out; Cashfree needs a phone number.
  const buyer = await browser.newPage();
  const email = `${unique("cf-buyer")}@gmail.com`;
  await buyer.goto(`/pay/${product!.id}`);
  await expect(buyer.getByText("Secure payment by Cashfree")).toBeVisible();
  await buyer.getByLabel(/name/i).first().fill("Meera Iyer");
  await buyer.getByLabel(/email/i).first().fill(email);
  await expect(buyer.getByLabel(/phone|whatsapp/i).first()).toHaveAttribute("required", "");
  await buyer.getByLabel(/phone|whatsapp/i).first().fill("98450 12347");
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await buyer.waitForURL(/localhost:4010\/cf\//);
  await expect(buyer.locator("[data-amount]")).toHaveText("INR 750.00");
  await expect(buyer.locator("[data-phone]")).toHaveText("9845012347");

  const [order] = await db`select id, status, provider_ref, fallback_ref from orders where sub_account_id = ${subAccountId} and customer->>'email' = ${email}`;
  // Cashfree's window (its script is blocked here) had its own order; the payment link is the fallback made after it.
  expect(order).toMatchObject({ status: "pending", provider_ref: expect.stringMatching(/^asr_[0-9a-f]{32}_[0-9a-f]{6}$/), fallback_ref: String(order!.id).replace(/-/g, "") });

  // Cashfree's webhook (the payment link was paid), signed with the secret key: a bad signature is refused.
  const body = JSON.stringify({
    type: "PAYMENT_LINK_EVENT",
    version: 1,
    event_time: new Date().toISOString(),
    data: { link_id: order!.fallback_ref, link_status: "PAID", link_amount: "750.00", link_amount_paid: "750.00", order: { order_id: "CFPay_e2e_1", order_amount: "750.00", transaction_status: "SUCCESS" } },
  });
  const ts = String(Date.now());
  const headers = (secret: string) => ({ "content-type": "application/json", "x-webhook-timestamp": ts, "x-webhook-signature": createHmac("sha256", secret).update(ts + body).digest("base64") });
  const hook = `/api/payments/webhook/cashfree/${subAccountId}`;
  expect((await page.request.post(hook, { data: body, headers: headers("not-the-secret") })).status()).toBe(400);
  const ok = await page.request.post(hook, { data: body, headers: headers(CF_SECRET) });
  expect(ok.status()).toBe(200);

  const [paid] = await db`select o.status, o.amount, o.provider_payment_id, c.tags from orders o join contacts c on c.id = o.contact_id where o.id = ${order!.id}`;
  expect(paid).toMatchObject({ status: "paid", amount: 75_000, provider_payment_id: "CFPay_e2e_1" });
  expect(paid!.tags).toContain("breathwork");

  // The buyer's thank-you page shows it paid.
  await buyer.goto(`/pay/return?order=${order!.id}`);
  await expect(buyer.getByText("Payment received")).toBeVisible();
});

test("PayU (test mode): the start page posts a correctly signed form to PayU's test host", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "PayU");
  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect PayU" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Merchant key").fill("e2eKey1");
  await dialog.getByLabel("Salt").fill("e2eSalt12345");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(dialog).toBeHidden();
  expect((await sentTo("payu")).some((r) => String(r.body).includes("command=verify_payment"))).toBe(true);
  await expect(page.getByRole("button", { name: "Manage PayU" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/payments`);

  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Yoga mat");
  await dialog.getByLabel("Price", { exact: true }).fill("1200");
  await dialog.getByLabel("Collect with").selectOption("payu");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Yoga mat'`;

  // The checkout's answer is our own start page (PayU takes a browser form post).
  const start = await page.request.post(`/api/pay/${product!.id}`, { data: { name: "Arjun Mehta", email: "arjun@example.com", phone: "+91 98450 12348" } });
  expect(start.status()).toBe(200);
  const { url } = (await start.json()) as { url: string };
  expect(url).toMatch(/\/api\/pay\/payu\/start\/[0-9a-f-]{36}$/);
  const orderId = url.split("/").pop()!;
  const [order] = await db`select provider, provider_ref, status from orders where id = ${orderId}`;
  expect(order).toMatchObject({ provider: "payu", status: "pending" });

  const html = await (await page.request.get(url)).text();
  expect(html).toContain('action="https://test.payu.in/_payment"');
  expect(html).toContain('document.getElementById("payu").submit()');
  const fields = Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1]!, m[2]!.replace(/&amp;/g, "&").replace(/&quot;/g, '"')]));
  expect(fields).toMatchObject({ key: "e2eKey1", txnid: order!.provider_ref, amount: "1200.00", productinfo: "Yoga mat", firstname: "Arjun Mehta", email: "arjun@example.com", phone: "9845012348", udf1: orderId });
  expect(fields.surl).toMatch(new RegExp(`/api/pay/payu/return/${orderId}$`));
  const expected = createHash("sha512").update(`e2eKey1|${fields.txnid}|1200.00|Yoga mat|Arjun Mehta|arjun@example.com|${orderId}||||||||||e2eSalt12345`).digest("hex");
  expect(fields.hash).toBe(expected);
});
