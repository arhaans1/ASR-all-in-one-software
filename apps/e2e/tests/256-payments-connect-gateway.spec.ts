import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/PAYMENTS.md "Tabs": the gateways live on their own Connect Gateway tab, a card each (logo, methods and region,
// status, Connect or Manage); Products only shows a one-line banner while none is connected.
test("Payments → Connect Gateway: cards, deep links, connect, manage and disconnect", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "GatewayTab");
  const products = `/s/${subAccountId}/payments`;
  const gateways = `${products}/gateways`;

  // Products is clean: no gateway cards, a one-line banner that links to the new tab.
  await page.goto(products);
  await expect(page.locator("[data-gateways]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Connect Razorpay" })).toHaveCount(0);
  const banner = page.locator("[data-no-gateway]");
  await expect(banner).toContainText("No payment gateway connected yet");
  await banner.getByRole("link", { name: "Connect a gateway" }).click();
  await page.waitForURL(new RegExp(`${gateways}$`));
  const tabs = page.getByRole("navigation", { name: "Payments sections" });
  await expect(tabs.getByRole("link", { name: "Connect Gateway" })).toHaveAttribute("aria-current", "page");

  // One card per gateway, none connected yet, each with its own Connect button.
  const cards = page.locator("[data-gateway]");
  await expect(cards).toHaveCount(5);
  for (const [key, name, methods] of [
    ["razorpay", "Razorpay", "UPI, cards and netbanking (India)."],
    ["stripe", "Stripe", "Cards worldwide."],
    ["payu", "PayU", "UPI, cards, netbanking and wallets (India)."],
    ["cashfree", "Cashfree", "UPI, cards, netbanking and wallets (India)."],
    ["instamojo", "Instamojo", "UPI, cards and netbanking (India)."],
  ] as const) {
    const card = page.locator(`[data-gateway="${key}"]`);
    await expect(card.getByRole("heading", { name })).toBeVisible();
    await expect(card).toContainText(methods);
    await expect(card.locator("[data-gateway-status]")).toHaveText("Not connected");
    await expect(card.getByRole("button", { name: `Connect ${name}` })).toBeVisible();
  }

  // Desktop: cards side by side.
  const [a, b] = await Promise.all([cards.nth(0).boundingBox(), cards.nth(1).boundingBox()]);
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
  expect(b!.x).toBeGreaterThan(a!.x + a!.width - 1);

  // Deep links: ?tab=gateways and the old #gateways anchor both open the tab.
  await page.goto(`${products}?tab=gateways`);
  await page.waitForURL(new RegExp(`${gateways}$`));
  await page.goto(`${products}#gateways`);
  await page.waitForURL(new RegExp(`${gateways}$`));
  await expect(page.locator("[data-gateway]")).toHaveCount(5);

  // Connect Razorpay (test keys, checked against the mock).
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  const connect = page.getByRole("dialog");
  await connect.getByLabel("Key id").fill("rzp_test_e2e123");
  await connect.getByLabel("Key secret").fill("e2e_test_secret");
  await connect.getByRole("button", { name: "Check and save" }).click();
  await expect(connect).toBeHidden();
  const rzp = page.locator('[data-gateway="razorpay"]');
  await expect(rzp.locator("[data-gateway-status]")).toHaveText("Connected");
  await expect(rzp).toContainText("Key ending");
  await expect(rzp).toContainText("webhook secret missing");
  await expect(page.locator("[data-gateways-summary]")).toHaveText("1 of 5 connected");

  // Manage: the webhook URL, new keys and Disconnect.
  await rzp.getByRole("button", { name: "Manage Razorpay" }).click();
  const manage = page.getByRole("dialog", { name: "Manage Razorpay" });
  await expect(manage.getByLabel("Razorpay webhook URL")).toHaveValue(new RegExp(`/api/payments/webhook/razorpay/${subAccountId}$`));
  await expect(manage.locator("[data-webhook-secret-missing]")).toBeVisible();
  await manage.getByRole("button", { name: "Replace keys" }).click();
  await manage.getByLabel("Key id").fill("rzp_test_e2e123");
  await manage.getByLabel("Key secret").fill("e2e_test_secret");
  await manage.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await manage.getByRole("button", { name: "Check and save" }).click();
  await expect(manage.locator("[data-webhook-secret-missing]")).toHaveCount(0);
  const [saved] = await db`select encrypted_webhook_secret is not null as has_hook from payment_accounts where sub_account_id = ${subAccountId} and provider = 'razorpay'`;
  expect(saved).toMatchObject({ has_hook: true });

  // Products: the banner is gone once a gateway is connected.
  await page.goto(products);
  await expect(page.getByRole("button", { name: "New product" }).first()).toBeVisible();
  await expect(page.locator("[data-no-gateway]")).toHaveCount(0);

  // Disconnect asks first, then the card is back to Not connected.
  await page.goto(gateways);
  await page.getByRole("button", { name: "Manage Razorpay" }).click();
  await page.getByRole("dialog", { name: "Manage Razorpay" }).getByRole("button", { name: "Disconnect" }).click();
  const confirm = page.getByRole("dialog", { name: "Disconnect Razorpay?" });
  await confirm.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.locator('[data-gateway="razorpay"] [data-gateway-status]')).toHaveText("Not connected");
  expect(await db`select 1 from payment_accounts where sub_account_id = ${subAccountId}`).toHaveLength(0);
});

test("Payments → Connect Gateway on a phone (390px): one card per row", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "GatewayPhone");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/s/${subAccountId}/payments/gateways`);
  const cards = page.locator("[data-gateway]");
  await expect(cards).toHaveCount(5);
  const [a, b] = await Promise.all([cards.nth(0).boundingBox(), cards.nth(1).boundingBox()]);
  expect(Math.abs(a!.x - b!.x)).toBeLessThan(2);
  expect(b!.y).toBeGreaterThan(a!.y + a!.height - 1);
  expect(a!.width).toBeGreaterThan(300);
  // Nothing scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
