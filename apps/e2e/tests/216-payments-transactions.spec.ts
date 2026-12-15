import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/PAYMENTS.md "Tabs" and "Transactions": Products | Transactions | Analytics; every sale, subscription payment,
// refund and failed payment over the whole history, with search, filters, pages, a CSV and each order's details.
test("payments: tabs, and every transaction with search, filters, pages, CSV and details", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Txn");

  // 55 sales, then Meera's course (refunded in part), a subscription charge, its failed renewal and an unpaid checkout.
  await db`insert into orders (id, agency_id, sub_account_id, product_name, amount, currency, provider, provider_ref, provider_payment_id, status, paid_at, created_at, customer)
    select gen_random_uuid(), ${agencyId}, ${subAccountId}, 'Starter guide', 49900, 'INR', 'razorpay', 'plink_e2e_' || g || '_' || ${subAccountId}, 'pay_E2E' || g, 'paid',
      now() - make_interval(days => 3, hours => g), now() - make_interval(days => 3, hours => g), jsonb_build_object('name', 'Buyer ' || g, 'email', 'buyer' || g || '@e2e.test')
    from generate_series(1, 55) g`;
  const [meera] = await db<{ id: string }[]>`insert into orders (id, agency_id, sub_account_id, product_name, amount, currency, provider, provider_ref, provider_payment_id, status, paid_at, refunded_amount, customer)
    values (gen_random_uuid(), ${agencyId}, ${subAccountId}, 'Yoga course', 118000, 'INR', 'razorpay', ${`plink_meera_${subAccountId}`}, 'pay_MEERA42', 'paid', now() - interval '2 days', 29500,
      ${db.json({ name: "Meera Iyer", email: "meera@e2e.test" })}) returning id`;
  await db`insert into refunds (agency_id, sub_account_id, order_id, amount, currency, source, status, reason, provider_refund_id, created_at)
    values (${agencyId}, ${subAccountId}, ${meera!.id}, 29500, 'INR', 'app', 'succeeded', 'Session not needed', 'rfnd_MEERA', now() - interval '1 day')`;
  const [club] = await db<{ id: string }[]>`insert into subscriptions (id, agency_id, sub_account_id, product_name, provider, provider_ref, billing, status, amount, currency, interval, interval_count, paid_count, customer)
    values (gen_random_uuid(), ${agencyId}, ${subAccountId}, 'Smile Club', 'razorpay', ${`sub_e2e_${subAccountId}`}, 'subscription', 'past_due', 100000, 'INR', 'month', 1, 1,
      ${db.json({ name: "Farah Khan", email: "farah@e2e.test" })}) returning id`;
  await db`insert into orders (id, agency_id, sub_account_id, product_name, amount, currency, provider, provider_ref, status, paid_at, subscription_id, subscription_seq, customer)
    values (gen_random_uuid(), ${agencyId}, ${subAccountId}, 'Smile Club', 100000, 'INR', 'razorpay', ${`charge_e2e_${subAccountId}`}, 'paid', now() - interval '20 hours', ${club!.id}, 1,
      ${db.json({ name: "Farah Khan", email: "farah@e2e.test" })})`;
  await db`insert into subscription_payment_failures (agency_id, sub_account_id, subscription_id, provider, provider_ref, amount, currency, reason, failed_at)
    values (${agencyId}, ${subAccountId}, ${club!.id}, 'razorpay', ${`fail_e2e_${subAccountId}`}, 100000, 'INR', 'Card declined', now() - interval '1 hour')`;
  await db`insert into orders (id, agency_id, sub_account_id, product_name, amount, currency, provider, provider_ref, status, customer)
    values (gen_random_uuid(), ${agencyId}, ${subAccountId}, 'Starter guide', 49900, 'INR', 'razorpay', ${`pending_e2e_${subAccountId}`}, 'pending', ${db.json({ name: "Kiran Rao" })})`;

  // Products is the first tab.
  await page.goto(`/s/${subAccountId}/payments`);
  const tabs = page.getByRole("navigation", { name: "Payments sections" });
  await expect(tabs.getByRole("link")).toHaveText(["Products", "Transactions", "Analytics", "Connect Gateway"]);
  await expect(tabs.getByRole("link", { name: "Products" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Recent orders" })).toHaveCount(0);

  // Transactions: newest first, the unpaid checkout left out, 50 a page.
  await tabs.getByRole("link", { name: "Transactions" }).click();
  await page.waitForURL(/\/payments\/transactions$/);
  await expect(page.locator("[data-transaction-summary]")).toContainText("59 transactions");
  await expect(page.locator("[data-transaction-summary]")).toContainText("₹295.00 refunded");
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(50);
  await expect(rows.first()).toContainText("Card declined");
  await expect(rows.first()).toHaveAttribute("data-transaction-type", "failed");
  await expect(rows.nth(1)).toContainText("Subscription payment 1");
  await expect(rows.nth(2)).toContainText("−₹295.00");
  await expect(page.getByText("1–50 of 59")).toBeVisible();
  await page.getByRole("link", { name: "Next" }).click();
  await expect(page.getByText("51–59 of 59")).toBeVisible();
  await expect(rows).toHaveCount(9);
  await expect(page.getByText("Kiran Rao")).toHaveCount(0);

  // Search, then filters (kept in the address).
  const filters = page.locator("[data-transaction-filters]");
  await filters.getByLabel("Search").fill("meera");
  await filters.getByRole("button", { name: "Apply" }).click();
  await page.waitForURL(/q=meera/);
  await expect(rows).toHaveCount(2);
  await filters.getByLabel("Search").fill("pay_E2E7");
  await filters.getByRole("button", { name: "Apply" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Buyer 7");
  await filters.getByLabel("Search").fill("");
  await filters.getByLabel("Type").selectOption("refund");
  await filters.getByRole("button", { name: "Apply" }).click();
  await page.waitForURL(/type=refund/);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Session not needed");
  await filters.getByLabel("Type").selectOption("");
  await filters.getByLabel("Status").selectOption("pending");
  await filters.getByRole("button", { name: "Apply" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Kiran Rao");
  await filters.getByLabel("Status").selectOption("");
  await filters.getByLabel("Gateway").selectOption("stripe");
  await filters.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("Nothing matches these filters")).toBeVisible();
  await page.getByRole("link", { name: "Clear filters" }).click();
  await page.waitForURL(/\/payments\/transactions$/);

  // The CSV holds what's filtered: a refund is money going out.
  const csv = await (await page.request.get(`/s/${subAccountId}/payments/transactions/export?q=meera`)).text();
  const lines = csv.replace(/^﻿/, "").split("\r\n");
  expect(lines[0]).toBe("Date,Type,Status,Buyer,Email,Phone,Product,Amount,Currency,Gateway,Payment ID,Reference,Order ID,Note");
  expect(lines).toHaveLength(3);
  expect(lines[1]).toContain("Refund,Refunded,Meera Iyer,meera@e2e.test,,Yoga course,-295,INR,razorpay,rfnd_MEERA,pay_MEERA42");
  expect(lines[2]).toContain("Sale,Partly refunded,Meera Iyer");

  // A refund row opens its order: the payment, its refund and the Refund button for what's left.
  await page.goto(`/s/${subAccountId}/payments/transactions?type=refund`);
  await rows.first().getByRole("link", { name: /^Open refund from Meera Iyer/ }).click();
  await page.waitForURL(new RegExp(`/payments/transactions/${meera!.id}$`));
  const detail = page.locator("[data-order-detail]");
  await expect(detail.getByText("Partly refunded")).toBeVisible();
  await expect(detail.getByText("pay_MEERA42")).toBeVisible();
  await expect(page.locator("[data-refund]")).toContainText("Session not needed");
  // The refund dialog removes the access the order gave unless it's unticked (full refunds only).
  await page.getByRole("button", { name: "Refund" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("checkbox", { name: /Also remove the course and community access/ })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("link", { name: "Transactions" }).first().click();
  await page.waitForURL(/\/payments\/transactions$/);

  // Analytics is the revenue report.
  await page.getByRole("navigation", { name: "Payments sections" }).getByRole("link", { name: "Analytics" }).click();
  await page.waitForURL(/\/payments\/revenue/);
  await expect(page.getByRole("navigation", { name: "Payments sections" }).getByRole("link", { name: "Analytics" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "Download orders (CSV)" })).toBeVisible();
});
