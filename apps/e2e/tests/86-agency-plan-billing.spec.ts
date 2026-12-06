import { expect, test } from "@playwright/test";
import { createHmac, randomBytes } from "node:crypto";
import { PLATFORM_RAZORPAY } from "../servers/env";
import { db, newWorkspace, sentTo } from "./helpers";

// Razorpay Checkout's script, replaced by one that goes to the mock's stand-in (it pays and posts the signed result back).
const CHECKOUT_JS = `window.Razorpay = function (o) {
  this.open = function () {
    location.href = "http://localhost:4010/rzp-sub/" + o.subscription_id + "/pay?callback=" + encodeURIComponent(o.callback_url);
  };
};`;

test("agency plan billing: an owner pays for Starter through Razorpay, a signed charge brings ASR's GST invoice (once), upgrade now, downgrade at renewal and undo, cancel", async ({ page }) => {
  // ASR's own GST details (Karnataka), as the platform owner saves them under Admin → GST.
  await db`insert into platform_tax_profile (id, gstin, legal_name, address, hsn_sac) values (1, '29ABCDE1234F1ZW', 'ASR Media Pro Private Limited', 'Bengaluru, Karnataka', '998314')
    on conflict (id) do update set gstin = coalesce(platform_tax_profile.gstin, excluded.gstin), legal_name = coalesce(platform_tax_profile.legal_name, excluded.legal_name), hsn_sac = coalesce(platform_tax_profile.hsn_sac, excluded.hsn_sac)`;
  const { agencyId } = await newWorkspace(page, "Billing");
  await page.route("https://checkout.razorpay.com/v1/checkout.js", (route) => route.fulfill({ contentType: "application/javascript", body: CHECKOUT_JS }));
  const usage = `/agency/${agencyId}/usage`;
  await page.goto(usage);
  await expect(page.getByText("Free plan").first()).toBeVisible();
  await expect(page.getByText("₹2,999 / month")).toBeVisible();

  // Billing details for the GST invoice, then Razorpay Checkout.
  await page.getByRole("button", { name: "Upgrade to Starter" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Smile Growth Agency LLP");
  await dialog.getByLabel(/^GSTIN/).fill("27AAPFU0939F1ZV");
  await dialog.getByLabel("State").selectOption({ label: "Maharashtra" });
  await dialog.getByLabel("Billing address").fill("4th floor, Baner Road, Pune 411045");
  await dialog.getByRole("button", { name: "Continue to payment" }).click();
  await page.waitForURL(/usage\?billing=success/);
  await expect(page.getByText("Payment received. You're on the Starter plan. Thank you!")).toBeVisible();
  await expect(page.getByText("Starter plan").first()).toBeVisible();
  const sub = async () => (await db<{ status: string; plan: string; pending_plan: string | null; provider_subscription_id: string }[]>`select status, plan, pending_plan, provider_subscription_id from agency_subscriptions where agency_id = ${agencyId}`)[0]!;
  expect(await sub()).toMatchObject({ status: "active", plan: "starter" });
  const subscriptionId = (await sub()).provider_subscription_id;
  const created = (await sentTo("razorpay")).find((r) => r.method === "POST" && r.path === "/v1/subscriptions" && (r.body.notes as { agency_id?: string })?.agency_id === agencyId);
  expect(created?.body).toMatchObject({ plan_id: "plan_asrStarter", notes: { agency_id: agencyId, plan: "starter" } });

  // Razorpay's signed webhook for the charge: ASR's GST invoice, issued once even if delivered twice.
  const webhook = (event: string, payment?: { id: string; amount: number }, secret = PLATFORM_RAZORPAY.webhookSecret) => {
    const body = JSON.stringify({
      event,
      payload: {
        subscription: { entity: { id: subscriptionId, status: "active", current_end: Math.floor(Date.now() / 1000) + 30 * 86_400, notes: { agency_id: agencyId, plan: "starter" } } },
        ...(payment ? { payment: { entity: { ...payment, currency: "INR", status: "captured" } } } : {}),
      },
    });
    return page.request.post("/api/billing/webhook/razorpay", { data: body, headers: { "content-type": "application/json", "x-razorpay-signature": createHmac("sha256", secret).update(body).digest("hex") } });
  };
  const charge = { id: `pay_${randomBytes(7).toString("hex")}`, amount: 299_900 };
  expect((await webhook("subscription.charged", charge, "not-the-secret")).status()).toBe(400);
  expect((await webhook("subscription.charged", charge)).status()).toBe(200);
  expect((await webhook("subscription.charged", charge)).status()).toBe(200);
  const invoices = await db<{ id: string; number: string; taxable: number; cgst: number; sgst: number; igst: number; total: number }[]>`select id, number, taxable, cgst, sgst, igst, total from agency_invoices where agency_id = ${agencyId}`;
  expect(invoices).toHaveLength(1);
  const [invoice] = invoices;
  // Pune (27) billed from Karnataka (29): IGST, GST included in the ₹2,999.
  expect(invoice).toMatchObject({ total: 299_900, cgst: 0, sgst: 0 });
  expect(invoice!.taxable + invoice!.igst).toBe(299_900);
  expect(invoice!.igst).toBeGreaterThan(0);

  await page.goto(usage);
  await expect(page.getByText("GSTIN 27AAPFU0939F1ZV")).toBeVisible();
  await page.getByRole("link", { name: invoice!.number }).click();
  await expect(page.getByRole("heading", { name: "Tax invoice" })).toBeVisible();
  await expect(page.getByText("Smile Growth Agency LLP")).toBeVisible();
  await expect(page.getByText("Place of supply: Maharashtra (27)")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "IGST" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "CGST" })).toHaveCount(0);

  // Upgrade: now, and Razorpay charges the difference.
  await page.goto(usage);
  await page.getByRole("button", { name: "Upgrade to Pro now" }).click();
  await expect(page.getByText("Plan changed. The difference for this period is charged now.")).toBeVisible();
  await expect.poll(async () => (await sub()).plan).toBe("pro");
  const change = (await sentTo("razorpay")).filter((r) => r.method === "PATCH" && r.path === `/v1/subscriptions/${subscriptionId}`).at(-1);
  expect(change?.body).toMatchObject({ plan_id: "plan_asrPro", schedule_change_at: "now" });
  await expect(page.getByText("Pro plan").first()).toBeVisible();

  // Downgrade: from the next renewal, and it can be undone.
  await page.getByRole("button", { name: "Switch to Starter at renewal" }).click();
  await expect(page.getByText("Done. The change applies from your next renewal.")).toBeVisible();
  await expect.poll(async () => (await sub()).pending_plan).toBe("starter");
  await expect(page.getByText(/Switches to Starter at the renewal/)).toBeVisible();
  await page.getByRole("button", { name: "Stay on Pro" }).click();
  await expect.poll(async () => (await sub()).pending_plan).toBeNull();
  expect((await sentTo("razorpay")).some((r) => r.path === `/v1/subscriptions/${subscriptionId}/cancel_scheduled_changes`)).toBe(true);

  // Cancel: at the end of the paid period; Razorpay's cancelled event then drops the agency to Free.
  await page.getByRole("button", { name: "Cancel subscription" }).click();
  await expect(page.getByText("Cancellation requested. Your plan stays until the end of the paid period.")).toBeVisible();
  const cancel = (await sentTo("razorpay")).filter((r) => r.path === `/v1/subscriptions/${subscriptionId}/cancel`).at(-1);
  expect(cancel?.body).toMatchObject({ cancel_at_cycle_end: 1 });
  expect((await sub()).status).toBe("active");
  expect((await webhook("subscription.cancelled")).status()).toBe(200);
  await expect.poll(async () => (await sub()).status).toBe("cancelled");
  await page.goto(usage);
  await expect(page.getByText(/^Cancelled.*You're on the Free plan\.$/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Upgrade to Starter" })).toBeVisible();
});
