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
  await expect(banner).toContainText("No gateway connected yet");
  await banner.getByRole("link", { name: "Connect Gateway" }).click();
  await page.waitForURL(new RegExp(`${gateways}$`));
  const tabs = page.getByRole("navigation", { name: "Payments sections" });
  await expect(tabs.getByRole("link", { name: "Connect Gateway" })).toHaveAttribute("aria-current", "page");

  // One card per gateway, none connected yet, each with its own Connect button.
  const cards = page.locator("[data-gateway]");
  await expect(cards).toHaveCount(6);
  for (const [key, name, methods] of [
    ["razorpay", "Razorpay", "UPI, cards and netbanking (India)."],
    ["stripe", "Stripe", "Cards worldwide."],
    ["payu", "PayU", "UPI, cards, netbanking and wallets (India)."],
    ["cashfree", "Cashfree", "UPI, cards, netbanking and wallets (India)."],
    ["instamojo", "Instamojo", "UPI, cards and netbanking (India)."],
    ["paypal", "PayPal", "Not for INR or AED."],
  ] as const) {
    const card = page.locator(`[data-gateway="${key}"]`);
    await expect(card.getByRole("heading", { name })).toBeVisible();
    await expect(card).toContainText(methods);
    await expect(card.locator("[data-gateway-status]")).toHaveText("Not connected");
    await expect(card.getByRole("button", { name: `Connect ${name}` })).toBeVisible();
  }

  // PayU, Cashfree, Instamojo and PayPal show their official logos (local files), loaded.
  for (const [key, file] of [["payu", "payu.svg"], ["cashfree", "cashfree.svg"], ["instamojo", "instamojo.png"], ["paypal", "paypal.svg"]] as const) {
    const img = page.locator(`[data-gateway="${key}"] [data-logo="${key}"] img`);
    await expect(img).toHaveAttribute("src", `/brand/gateways/${file}`);
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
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
  await expect(page.locator("[data-gateway]")).toHaveCount(6);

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
  await expect(page.locator("[data-gateways-summary]")).toHaveText("1 of 6 connected");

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

  // Products: the line is gone once a gateway is connected.
  await page.goto(products);
  await expect(page.getByRole("button", { name: "New product" }).first()).toBeVisible();
  await expect(page.locator("[data-no-gateway]")).toHaveCount(0);

  // A product on a gateway that isn't connected: no per-product gateway link, one slim line to its card instead.
  await page.getByRole("button", { name: "New product" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Name", { exact: true }).fill("Stripe workshop");
  await add.getByLabel("Price", { exact: true }).fill("500");
  await add.getByLabel("Collect with").selectOption("stripe");
  await add.getByRole("button", { name: "Create product" }).click();
  await expect(add).toBeHidden();
  const row = page.locator("tbody tr", { hasText: "Stripe workshop" });
  await expect(row).toBeVisible();
  await expect(row.getByText(/Connect (Razorpay|Stripe)/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Connect (Razorpay|Stripe)/ })).toHaveCount(0);
  const note = page.locator("[data-no-gateway]");
  await expect(note).toHaveCount(1);
  await expect(note).toContainText("Stripe isn't connected");
  await expect(note.getByRole("link", { name: "Connect Gateway" })).toHaveAttribute("href", `${gateways}#gateway-stripe`);

  // Disconnect asks first, then the card is back to Not connected.
  await page.goto(gateways);
  await page.getByRole("button", { name: "Manage Razorpay" }).click();
  await page.getByRole("dialog", { name: "Manage Razorpay" }).getByRole("button", { name: "Disconnect" }).click();
  const confirm = page.getByRole("dialog", { name: "Disconnect Razorpay?" });
  await confirm.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.locator('[data-gateway="razorpay"] [data-gateway-status]')).toHaveText("Not connected");
  expect(await db`select 1 from payment_accounts where sub_account_id = ${subAccountId}`).toHaveLength(0);
});

test("Connecting PayPal: a wrong-looking key and keys PayPal refuses each say so", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "PayPalKeys");
  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect PayPal" }).click();
  const dialog = page.getByRole("dialog");
  const save = async (id: string, secret: string) => {
    await dialog.getByLabel(/^Client ID/).fill(id);
    await dialog.getByLabel(/^Secret/).fill(secret);
    await dialog.getByRole("button", { name: "Check and save" }).click();
  };
  await save("test", "test");
  await expect(dialog.getByText("That doesn't look like a PayPal client ID. Copy it from developer.paypal.com → Apps & Credentials.")).toBeVisible();
  await save("AYe2eClientId-0123456789_abcdefghij", "wrong-secret-0123456789_abcdefghij");
  await expect(dialog.getByText("PayPal rejected these keys.")).toBeVisible();
  expect(await db`select 1 from payment_accounts where sub_account_id = ${subAccountId}`).toHaveLength(0);
});

test("Payments on a phone: all four tabs show in full on every tab", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "PhoneTabs");
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    for (const path of ["", "/transactions", "/revenue", "/gateways"]) {
      await page.goto(`/s/${subAccountId}/payments${path}`);
      const nav = page.getByRole("navigation", { name: "Payments sections" });
      await expect(nav.getByRole("link")).toHaveText(["Products", "Transactions", "Analytics", "Connect Gateway"]);
      for (const link of await nav.getByRole("link").all()) await expect(link).toBeInViewport({ ratio: 1 });
      // Nothing left to scroll to, so no edge is faded either.
      await expect(nav.locator("..")).not.toHaveAttribute("data-fade");
    }
  }
});

test("Payments → Connect Gateway on a phone (390px): one card per row", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "GatewayPhone");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/s/${subAccountId}/payments/gateways`);
  const cards = page.locator("[data-gateway]");
  await expect(cards).toHaveCount(6);
  const [a, b] = await Promise.all([cards.nth(0).boundingBox(), cards.nth(1).boundingBox()]);
  expect(Math.abs(a!.x - b!.x)).toBeLessThan(2);
  expect(b!.y).toBeGreaterThan(a!.y + a!.height - 1);
  expect(a!.width).toBeGreaterThan(300);
  // Nothing scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
