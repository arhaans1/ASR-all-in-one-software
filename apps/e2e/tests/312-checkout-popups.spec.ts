import { expect, test, type Page } from "@playwright/test";
import { createHmac } from "node:crypto";
import { connectGateway, gatewayWindows, inWindow, lastWindow, paypalPage, type Gateway } from "./gateway-windows";
import { db, newWorkspace, sentTo, tick, unique } from "./helpers";

// docs/PAYMENTS.md "Checkout pop-ups": one-time payments open the gateway's own window on our page. The gateways' scripts
// are stand-ins (gateway-windows.ts) and their servers the local mock; no real gateway is ever reached.

async function newProduct(page: Page, subAccountId: string, name: string, price: string, gateway: Gateway, tag: string, currency = "INR") {
  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "New product" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Price", { exact: true }).fill(price);
  if (currency !== "INR") await dialog.getByLabel("Currency").selectOption(currency);
  await dialog.getByLabel("Collect with").selectOption(gateway);
  await dialog.getByLabel("Tag buyers").fill(tag);
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  return String((await db`select id from products where sub_account_id = ${subAccountId} and name = ${name}`)[0]!.id);
}

async function fillIn(buyer: Page, email: string) {
  await buyer.getByLabel("Your name").fill("Kavya Rao");
  await buyer.getByLabel("Email").fill(email);
  await buyer.getByLabel("Phone").fill("98450 12347");
}
const payButton = (buyer: Page) => buyer.getByRole("button", { name: /^Pay/ }).first();
const orderOf = async (email: string) => (await db`select o.id, o.status, o.amount, o.provider_ref, o.fallback_ref, o.provider_payment_id, c.tags from orders o left join contacts c on c.id = o.contact_id where o.customer->>'email' = ${email}`)[0]!;

test("Razorpay's window: filled in, closed and failed tries keep the details, paid once however often it's confirmed", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const { subAccountId } = await newWorkspace(page, "Popup");
  await connectGateway(page, subAccountId, "razorpay");
  // What to change at Razorpay is on the gateway's own page.
  await page.getByRole("button", { name: "Manage Razorpay" }).click();
  const how = page.locator('[data-gateway-popup]');
  await expect(how).toContainText("order.paid");
  await expect(how).toContainText("payment.captured");
  const product = await newProduct(page, subAccountId, "Teeth whitening", "1000", "razorpay", "whitening");

  const buyer = await browser.newPage();
  await gatewayWindows(buyer);
  const email = `${unique("popup")}@gmail.com`;
  await buyer.goto(`/pay/${product}`);
  await fillIn(buyer, email);
  await payButton(buyer).click();
  await expect(inWindow(buyer, "Close")).toBeVisible();
  const first = await lastWindow(buyer);
  expect(first.options).toMatchObject({ key: "rzp_test_e2epop", amount: 100_000, currency: "INR", name: "Popup Clinic", description: "Teeth whitening", prefill: { name: "Kavya Rao", email, contact: "+919845012347" } });
  expect(JSON.stringify(first.options)).not.toContain("e2e_test_secret");

  // Closed: still here, everything filled in, and the payment page is there for a window that doesn't work.
  await inWindow(buyer, "Close").click();
  const notice = buyer.locator("[data-pay-notice]");
  await expect(notice).toContainText("You closed the payment window");
  await expect(notice.getByRole("link", { name: /Pay on Razorpay's page/ })).toHaveAttribute("href", /\/api\/pay\/fallback\//);
  await expect(buyer).toHaveURL(new RegExp(`/pay/${product}$`));
  await expect(buyer.getByLabel("Email")).toHaveValue(email);
  await expect(buyer.getByLabel("Phone")).toHaveValue(/98450 ?12347/);

  // Again, at once: the same order. It fails, then they give up on that window, and try a third time.
  await payButton(buyer).click();
  await inWindow(buyer, "Fail").click();
  await inWindow(buyer, "Close").click();
  await expect(notice).toContainText("didn't go through");
  await payButton(buyer).click();
  const third = await lastWindow(buyer);
  expect(third.count).toBe(3);
  expect(third.options.order_id).toBe(first.options.order_id);
  expect(await db`select id from orders where customer->>'email' = ${email}`).toHaveLength(1);
  expect((await orderOf(email)).status).toBe("pending");

  await inWindow(buyer, "Pay").click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received/i).first()).toBeVisible();
  const paid = await orderOf(email);
  expect(paid).toMatchObject({ status: "paid", amount: 100_000, provider_ref: first.options.order_id });
  expect(paid.tags).toContain("whitening");

  // Razorpay's two webhooks for the same payment change nothing more.
  const paidAt = (await db`select paid_at from orders where id = ${paid.id}`)[0]!.paid_at;
  for (const event of ["order.paid", "payment.captured"]) {
    const body = JSON.stringify({ event, payload: { order: { entity: { id: paid.provider_ref } }, payment: { entity: { id: paid.provider_payment_id, order_id: paid.provider_ref } } } });
    const res = await page.request.post(`/api/payments/webhook/razorpay/${subAccountId}`, { data: body, headers: { "content-type": "application/json", "x-razorpay-signature": createHmac("sha256", "e2e_webhook_secret").update(body).digest("hex") } });
    expect(res.status()).toBe(200);
  }
  expect((await db`select paid_at from orders where id = ${paid.id}`)[0]!.paid_at).toEqual(paidAt);
});

test("Razorpay without its window: the script blocked goes to the payment page; Instagram's browser comes back by itself; a closed tab is still counted", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const { subAccountId } = await newWorkspace(page, "PopFall");
  await connectGateway(page, subAccountId, "razorpay");
  const product = await newProduct(page, subAccountId, "Skin consult", "500", "razorpay", "skin");

  // 1. Blocked script: on to Razorpay's payment page by itself, already filled in.
  const blocked = await browser.newPage();
  const one = `${unique("blocked")}@gmail.com`;
  await blocked.goto(`/pay/${product}`);
  await fillIn(blocked, one);
  await payButton(blocked).click();
  await blocked.waitForURL(/localhost:4010\/rzp\//);
  await expect(blocked.locator("[data-amount]")).toHaveText("INR 500.00");
  const link = (await sentTo("razorpay")).filter((r) => r.path === "/v1/payment_links" && JSON.stringify(r.body).includes(one));
  expect(link).toHaveLength(1);
  expect(link[0]!.body).toMatchObject({ customer: { name: "Kavya Rao", email: one, contact: "+919845012347" } });
  await blocked.getByRole("link", { name: "Pay now" }).click();
  await blocked.waitForURL(/\/pay\/return/);
  await expect.poll(async () => (await orderOf(one)).status).toBe("paid");
  expect((await orderOf(one)).provider_ref).toMatch(/^plink_/);

  // 2. Instagram's browser: Razorpay posts back to us. A failed try returns to the checkout, still filled in.
  const app = await (await browser.newContext({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 350.0.0" })).newPage();
  await gatewayWindows(app);
  const two = `${unique("insta")}@gmail.com`;
  await app.goto(`/pay/${product}`);
  await fillIn(app, two);
  await payButton(app).click();
  expect((await lastWindow(app)).options).toMatchObject({ redirect: true });
  await inWindow(app, "Fail").click();
  await app.waitForURL(/\/pay\/[0-9a-f-]{36}\?asr_pay=failed/);
  await expect(app.getByLabel("Email")).toHaveValue(two);
  await expect(app.getByLabel("Your name")).toHaveValue("Kavya Rao");
  await payButton(app).click();
  await inWindow(app, "Pay").click();
  await app.waitForURL(/\/pay\/return/);
  await expect.poll(async () => (await db`select status from orders where customer->>'email' = ${two} order by created_at`).map((o) => o.status)).toContain("paid");

  // 3. Paid, then the tab was closed before anything came back, and no webhook is set up: the jobs tick finds it.
  const gone = await browser.newPage();
  await gatewayWindows(gone);
  const three = `${unique("gone")}@gmail.com`;
  await gone.goto(`/pay/${product}`);
  await fillIn(gone, three);
  await payButton(gone).click();
  const ref = String((await lastWindow(gone)).options.order_id);
  await gone.close();
  await page.request.post("http://localhost:4010/__mock/window-pay", { data: { gateway: "razorpay", ref } });
  expect((await orderOf(three)).status).toBe("pending");
  await db`update orders set created_at = now() - interval '10 minutes', checked_at = null where customer->>'email' = ${three}`;
  await expect.poll(async () => (await tick(), (await orderOf(three)).status), { timeout: 30_000 }).toBe("paid");
  expect((await orderOf(three)).tags).toContain("skin");
});

for (const g of [
  { gateway: "cashfree", price: "750", amount: 75_000, seen: { mode: "sandbox", redirectTarget: "_modal" } },
  { gateway: "payu", price: "1200", amount: 120_000, seen: { amount: "1200.00", firstname: "Kavya Rao", phone: "9845012347" } },
  { gateway: "instamojo", price: "300", amount: 30_000, seen: { url: expect.stringMatching(/\/im\/\w+$/) } },
] as const)
  test(`${g.gateway}'s window: closed, tried again, paid`, async ({ page, browser }) => {
    const { subAccountId } = await newWorkspace(page, `Pop${g.gateway}`);
    await connectGateway(page, subAccountId, g.gateway);
    const product = await newProduct(page, subAccountId, "Yoga mat", g.price, g.gateway, "mat");
    const buyer = await browser.newPage();
    await gatewayWindows(buyer);
    const email = `${unique(g.gateway)}@gmail.com`;
    await buyer.goto(`/pay/${product}`);
    await fillIn(buyer, email);
    await payButton(buyer).click();
    await expect(inWindow(buyer, "Fail")).toBeVisible();
    expect((await lastWindow(buyer)).options).toMatchObject(g.seen);
    await inWindow(buyer, "Fail").click();
    await expect(buyer.locator("[data-pay-notice]")).toContainText("didn't go through");
    await expect(buyer.getByLabel("Email")).toHaveValue(email);
    await payButton(buyer).click();
    await inWindow(buyer, "Pay").click();
    await buyer.waitForURL(/\/pay\/return/);
    await expect.poll(async () => (await orderOf(email)).status).toBe("paid");
    expect(await orderOf(email)).toMatchObject({ amount: g.amount });
    expect((await orderOf(email)).tags).toContain("mat");
    expect(await db`select id from orders where customer->>'email' = ${email}`).toHaveLength(1);
  });

test("Stripe opens in our window with the business's name; without the publishable key it keeps its own page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PopStripe");
  await connectGateway(page, subAccountId, "stripe");
  const product = await newProduct(page, subAccountId, "Mini course", "20", "stripe", "mini");
  const buyer = await browser.newPage();
  await gatewayWindows(buyer);
  const email = `${unique("stripe")}@gmail.com`;
  await buyer.goto(`/pay/${product}`);
  await fillIn(buyer, email);
  await payButton(buyer).click();
  const dialog = buyer.getByRole("dialog", { name: "Pay PopStripe Clinic" });
  await expect(dialog).toBeVisible();
  expect((await lastWindow(buyer)).options).toMatchObject({ key: "pk_test_e2epopups0001" });
  await buyer.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(buyer.locator("[data-pay-notice]")).toContainText("You closed the payment window");
  await payButton(buyer).click();
  await dialog.getByRole("button", { name: "Pay in window" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect.poll(async () => (await orderOf(email)).status).toBe("paid");

  await db`update payment_accounts set public_key = null where sub_account_id = ${subAccountId}`;
  const other = await browser.newPage();
  await gatewayWindows(other);
  await other.goto(`/pay/${product}`);
  await fillIn(other, `${unique("hosted")}@gmail.com`);
  await payButton(other).click();
  await other.waitForURL(/localhost:4010\/stripe\//);
});

test("PayPal: its button in our window on a computer, its own page on a phone or in Instagram, never for INR", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const { subAccountId } = await newWorkspace(page, "PopPayPal");
  await connectGateway(page, subAccountId, "paypal");
  const card = page.locator('[data-gateway="paypal"]');
  await expect(card).toContainText("Not for INR or AED");
  const [saved] = await db`select encrypted_secret, encrypted_webhook_secret is not null as hook, test_mode from payment_accounts where sub_account_id = ${subAccountId}`;
  // PayPal only takes https webhook addresses, and this test runs on http: connected, and the card says what is missing.
  expect(saved).toMatchObject({ hook: false, test_mode: 1 });
  await expect(card).toContainText(/webhook/i);
  expect(saved!.encrypted_secret).not.toContain("EGe2eSecret");

  // PayPal is listed for a dollar price and goes away for INR and AED, with the reason.
  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "New product" }).first().click();
  const add = page.getByRole("dialog");
  const collect = add.getByLabel("Collect with");
  await expect(collect.locator("option")).toHaveText(["Razorpay (not connected yet)", "Stripe (not connected yet)"]);
  await expect(add.locator("[data-gateway-currency-note]")).toContainText("PayPal isn't listed because it can't take INR");
  await add.getByLabel("Currency").selectOption("USD");
  await expect(collect.locator("option")).toHaveText(["Razorpay (not connected yet)", "Stripe (not connected yet)", "PayPal"]);
  await expect(collect).toHaveValue("paypal"); // the only one connected
  await add.getByLabel("Currency").selectOption("AED");
  await expect(collect.locator('option[value="paypal"]')).toHaveCount(0);

  const product = await newProduct(page, subAccountId, "Breathwork", "49.50", "paypal", "breath", "USD");

  // A computer: our window with the amount and PayPal's button. Closed, then paid; our server takes the money.
  const buyer = await browser.newPage();
  await gatewayWindows(buyer);
  const one = `${unique("pp")}@gmail.com`;
  await buyer.goto(`/pay/${product}`);
  await fillIn(buyer, one);
  await payButton(buyer).click();
  const dialog = buyer.getByRole("dialog", { name: "Pay PopPayPal Clinic with PayPal" });
  await expect(dialog.locator("[data-paypal-amount]")).toHaveText("$49.50");
  await expect(inWindow(buyer, "Pay")).toBeVisible();
  const opened = await lastWindow(buyer);
  expect(opened.options.src).toContain("currency=USD");
  await buyer.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(buyer.getByLabel("Email")).toHaveValue(one);
  await payButton(buyer).click();
  await inWindow(buyer, "Pay").click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received/i).first()).toBeVisible();
  const paid = await orderOf(one);
  expect(paid).toMatchObject({ status: "paid", amount: 4950, provider_ref: opened.options.orderRef, provider_payment_id: `CAP${opened.options.orderRef}` });
  expect(paid.tags).toContain("breath");
  const captures = async (ref: unknown) => (await sentTo("paypal")).filter((r) => r.path === `/v2/checkout/orders/${ref}/capture`);
  expect(await captures(opened.options.orderRef)).toHaveLength(1);

  // Instagram's browser on a phone: straight to PayPal's page and back, paid.
  const app = await (await browser.newContext({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 350.0.0" })).newPage();
  await gatewayWindows(app);
  await paypalPage(app);
  const two = `${unique("ppig")}@gmail.com`;
  await app.goto(`/pay/${product}`);
  await fillIn(app, two);
  await payButton(app).click();
  await app.waitForURL(/localhost:4010\/pp\//);
  await expect(app.locator("[data-amount]")).toHaveText("USD 49.50");
  await app.getByRole("link", { name: "Pay now" }).click();
  await app.waitForURL(/\/pay\/return/);
  await expect(app.getByText(/thank|payment received/i).first()).toBeVisible();
  expect((await orderOf(two)).status).toBe("paid");
});
