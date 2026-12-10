import { expect, test } from "@playwright/test";
import { createHmac, randomBytes } from "node:crypto";
import { PLATFORM_RAZORPAY } from "../servers/env";
import { db, newWorkspace, sentTo } from "./helpers";

test("agency billing pause: a failed ASR renewal closes the client accounts with a Pay now link, emails the owner once, and the next charge opens them again", async ({ page }) => {
  const { email, agencyId, subAccountId } = await newWorkspace(page, "Paused");
  // The agency is on Starter with ASR (seeded: paying goes through Razorpay Checkout, covered by 86-agency-plan-billing).
  const subscriptionId = `sub_${randomBytes(7).toString("hex")}`;
  await db`insert into agency_subscriptions (agency_id, provider, plan, provider_subscription_id, status) values (${agencyId}, 'razorpay', 'starter', ${subscriptionId}, 'active')`;
  await db`update agencies set plan = 'starter' where id = ${agencyId}`;

  const payUrl = `https://rzp.io/i/${randomBytes(5).toString("hex")}`;
  const webhook = (event: string, status: string, payment?: { id: string; amount: number }) => {
    const body = JSON.stringify({
      event,
      payload: {
        subscription: { entity: { id: subscriptionId, status, short_url: payUrl, current_end: Math.floor(Date.now() / 1000) + 30 * 86_400, notes: { agency_id: agencyId, plan: "starter" } } },
        ...(payment ? { payment: { entity: { ...payment, currency: "INR", status: "captured" } } } : {}),
      },
    });
    return page.request.post("/api/billing/webhook/razorpay", {
      data: body,
      headers: { "content-type": "application/json", "x-razorpay-signature": createHmac("sha256", PLATFORM_RAZORPAY.webhookSecret).update(body).digest("hex") },
    });
  };
  const pausedAt = async () => (await db<{ billing_paused_at: Date | null }[]>`select billing_paused_at from agencies where id = ${agencyId}`)[0]!.billing_paused_at;
  const emails = async () =>
    (await sentTo("resend")).filter((r) => {
      const body = JSON.stringify(r.body).toLowerCase();
      return body.includes(email.toLowerCase()) && body.includes("client accounts are paused");
    });

  // The renewal fails: Razorpay's subscription.pending pauses the agency and the owner is emailed the pay link.
  expect((await webhook("subscription.pending", "pending")).status()).toBe(200);
  await expect.poll(pausedAt).not.toBeNull();
  await expect.poll(async () => (await emails()).length).toBe(1);
  expect(JSON.stringify((await emails())[0]!.body)).toContain(payUrl);
  // Razorpay retries and fails again: still paused, no second email.
  expect((await webhook("subscription.pending", "pending")).status()).toBe(200);
  expect(await emails()).toHaveLength(1);

  // Agency pages keep working, with a banner and Pay now.
  await page.goto(`/agency/${agencyId}`);
  const banner = page.getByRole("alert").filter({ hasText: "Your client accounts are paused" });
  await expect(banner.getByText(/Payment failed on/)).toBeVisible();
  await expect(banner.getByRole("link", { name: "Pay now" })).toHaveAttribute("href", payUrl);

  // A client account shows the paused page instead of its pages.
  await page.goto(`/s/${subAccountId}`);
  await expect(page.getByRole("heading", { name: "Paused: payment failed" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Pay now" })).toHaveAttribute("href", payUrl);
  await page.goto(`/s/${subAccountId}/contacts`);
  await expect(page.getByRole("heading", { name: "Paused: payment failed" })).toBeVisible();

  // Plan & usage: "Payment failed on <date>. Pay now".
  await page.goto(`/agency/${agencyId}/usage`);
  const notice = page.getByRole("alert").filter({ hasText: /Payment failed on/ }).first();
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("link", { name: "Pay now" })).toHaveAttribute("href", payUrl);

  // The retry goes through: everything opens again, the pay link is gone.
  expect((await webhook("subscription.charged", "active", { id: `pay_${randomBytes(7).toString("hex")}`, amount: 299_900 })).status()).toBe(200);
  await expect.poll(pausedAt).toBeNull();
  expect((await db`select pay_url from agency_subscriptions where agency_id = ${agencyId}`)[0]!.pay_url).toBeNull();
  await page.goto(`/s/${subAccountId}`);
  await page.waitForURL(new RegExp(`/s/${subAccountId}/dashboard`));
  await expect(page.getByRole("navigation").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Paused: payment failed" })).toHaveCount(0);
  await page.goto(`/agency/${agencyId}`);
  await expect(page.getByText("Paused Clinic")).toBeVisible();
  await expect(page.getByText(/Payment failed on/)).toHaveCount(0);
});
