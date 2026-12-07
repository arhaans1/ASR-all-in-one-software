import { expect, test } from "@playwright/test";
import { db, newWorkspace, sentTo, unique } from "./helpers";

// PayPal (docs/PAYMENTS.md "PayPal"): PayPal's sandbox is the local mock (servers/mocks.ts); nothing reaches PayPal.

const PP_CLIENT = "AeE2EclientIdForTheSandbox0001";
const PP_SECRET = "EGe2eSecretForTheSandbox_000001";
const WEBHOOK_ID = "8PT597110X687430LKGECATA";

test("PayPal (test mode): connect, a USD product, approve on PayPal, captured on return; webhooks are checked with PayPal", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PayPal");

  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "Connect PayPal" }).click();
  let dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Mode")).toHaveValue("test");
  await dialog.getByLabel("Client ID").fill(PP_CLIENT);
  await dialog.getByLabel("Secret", { exact: true }).fill(PP_SECRET);
  await dialog.getByLabel(/Webhook ID/).fill(WEBHOOK_ID);
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(dialog).toBeHidden();
  const [account] = await db`select provider, public_key, test_mode, key_hint, encrypted_webhook_secret is not null as has_hook from payment_accounts where sub_account_id = ${subAccountId}`;
  expect(account).toMatchObject({ provider: "paypal", public_key: PP_CLIENT, test_mode: 1, key_hint: "0001", has_hook: true });
  expect((await sentTo("paypal")).some((r) => r.method === "POST" && r.path === "/v1/oauth2/token")).toBe(true);

  // PayPal doesn't take rupees here; dollars it does.
  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Online masterclass");
  await dialog.getByLabel("Price", { exact: true }).fill("49");
  await dialog.getByLabel("Collect with").selectOption("paypal");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog.getByText(/PayPal takes USD, EUR, GBP, SGD, AUD prices/)).toBeVisible();
  await dialog.getByLabel("Currency").first().selectOption("USD");
  await dialog.getByLabel("Tag buyers").fill("masterclass");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  const [product] = await db`select id, provider, currency from products where sub_account_id = ${subAccountId} and name = 'Online masterclass'`;
  expect(product).toMatchObject({ provider: "paypal", currency: "USD" });

  // The buyer pays on PayPal (no phone needed) and comes back: the order is captured and paid.
  const buyer = await browser.newPage();
  const email = `${unique("pp-buyer")}@gmail.com`;
  await buyer.goto(`/pay/${product!.id}`);
  await expect(buyer.getByText("Secure payment by PayPal")).toBeVisible();
  await buyer.getByLabel(/name/i).first().fill("Jane Doe");
  await buyer.getByLabel(/email/i).first().fill(email);
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await buyer.waitForURL(/localhost:4010\/pp\//);
  await expect(buyer.locator("[data-amount]")).toHaveText("USD 49.00");
  const [pending] = await db`select id, status, provider_ref from orders where sub_account_id = ${subAccountId} and customer->>'email' = ${email}`;
  expect(pending).toMatchObject({ status: "pending" });
  await buyer.getByRole("link", { name: "Pay with PayPal" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText("Payment received")).toBeVisible();
  const [paid] = await db`select o.status, o.amount, o.currency, o.provider_payment_id, c.tags from orders o join contacts c on c.id = o.contact_id where o.id = ${pending!.id}`;
  expect(paid).toMatchObject({ status: "paid", amount: 4_900, currency: "USD" });
  expect(paid!.provider_payment_id).toMatch(/^[A-Z0-9]{17}$/);
  expect(paid!.tags).toContain("masterclass");
  expect((await sentTo("paypal")).filter((r) => r.method === "POST" && r.path.endsWith("/capture"))).toHaveLength(1);

  // Webhooks: PayPal is asked whether each is genuine; a refund made in PayPal is recorded.
  const hook = `/api/payments/webhook/paypal/${subAccountId}`;
  const headers = (sig: string) => ({
    "content-type": "application/json",
    "paypal-auth-algo": "SHA256withRSA",
    "paypal-cert-url": "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-e2e",
    "paypal-transmission-id": "e2e-transmission-1",
    "paypal-transmission-sig": sig,
    "paypal-transmission-time": new Date().toISOString(),
  });
  const refund = JSON.stringify({
    id: "WH-e2e-1",
    event_type: "PAYMENT.CAPTURE.REFUNDED",
    resource: { id: "REFUNDE2E00000001", status: "COMPLETED", amount: { value: "10.00", currency_code: "USD" }, links: [{ rel: "up", href: `https://api.sandbox.paypal.com/v2/payments/captures/${paid!.provider_payment_id}` }] },
  });
  expect((await page.request.post(hook, { data: refund, headers: headers("forged") })).status()).toBe(400);
  expect((await page.request.post(hook, { data: refund, headers: headers("e2e-valid") })).status()).toBe(200);
  const [after] = await db`select refunded_amount from orders where id = ${pending!.id}`;
  expect(after).toMatchObject({ refunded_amount: 1_000 });
  const verify = (await sentTo("paypal")).filter((r) => r.path === "/v1/notifications/verify-webhook-signature");
  expect(verify.at(-1)!.body).toMatchObject({ webhook_id: WEBHOOK_ID, webhook_event: { id: "WH-e2e-1" } });
});
