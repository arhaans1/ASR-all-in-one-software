import { agencySubscriptions, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { getAgencyBillingProfile } from "./gst";
import { sendPlatformEmail } from "./platform-email";
import { getRazorpayPayment, getRazorpaySubscription, ProviderError, verifyRazorpaySignature, verifyRazorpaySubscriptionCallback, verifyStripeSignature, type ProviderKey } from "./payment-providers";

/**
 * Agencies paying ASR for their plan, through ASR's own Razorpay or Stripe account. Switched off
 * until these are set (no keys, no billing UI beyond "contact us"):
 *   Razorpay: PLATFORM_RAZORPAY_KEY_ID, PLATFORM_RAZORPAY_KEY_SECRET, PLATFORM_RAZORPAY_WEBHOOK_SECRET,
 *             PLATFORM_RAZORPAY_PLAN_STARTER, PLATFORM_RAZORPAY_PLAN_PRO (plan ids from the dashboard)
 *   Stripe:   PLATFORM_STRIPE_SECRET_KEY, PLATFORM_STRIPE_WEBHOOK_SECRET,
 *             PLATFORM_STRIPE_PRICE_STARTER, PLATFORM_STRIPE_PRICE_PRO (recurring price ids)
 *   Optional: PLATFORM_PLAN_PRICES='{"starter":"₹2,999 / month","pro":"₹9,999 / month"}' (display only)
 *             PLATFORM_PLAN_TRIALS='{"starter":14,"pro":7}' (free trial days per plan; one trial per agency)
 */
export const PAID_PLANS = ["starter", "pro"] as const;
export type PaidPlan = (typeof PAID_PLANS)[number];

type BillingConfig =
  | { provider: "razorpay"; keyId: string; secret: string; webhookSecret: string; plans: Record<PaidPlan, string> }
  | { provider: "stripe"; secret: string; webhookSecret: string; plans: Record<PaidPlan, string> };

export function billingConfig(env: Record<string, string | undefined> = process.env): BillingConfig | null {
  const r = {
    keyId: env.PLATFORM_RAZORPAY_KEY_ID,
    secret: env.PLATFORM_RAZORPAY_KEY_SECRET,
    webhookSecret: env.PLATFORM_RAZORPAY_WEBHOOK_SECRET,
    starter: env.PLATFORM_RAZORPAY_PLAN_STARTER,
    pro: env.PLATFORM_RAZORPAY_PLAN_PRO,
  };
  if (r.keyId && r.secret && r.webhookSecret && r.starter && r.pro) {
    return { provider: "razorpay", keyId: r.keyId, secret: r.secret, webhookSecret: r.webhookSecret, plans: { starter: r.starter, pro: r.pro } };
  }
  const s = { secret: env.PLATFORM_STRIPE_SECRET_KEY, webhookSecret: env.PLATFORM_STRIPE_WEBHOOK_SECRET, starter: env.PLATFORM_STRIPE_PRICE_STARTER, pro: env.PLATFORM_STRIPE_PRICE_PRO };
  if (s.secret && s.webhookSecret && s.starter && s.pro) {
    return { provider: "stripe", secret: s.secret, webhookSecret: s.webhookSecret, plans: { starter: s.starter, pro: s.pro } };
  }
  return null;
}

export function planPriceLabels(env: Record<string, string | undefined> = process.env): Partial<Record<PaidPlan, string>> {
  try {
    return z.partialRecord(z.enum(PAID_PLANS), z.string().max(60)).parse(JSON.parse(env.PLATFORM_PLAN_PRICES ?? "{}"));
  } catch {
    return {};
  }
}

/** Free trial days per plan (PLATFORM_PLAN_TRIALS), 1 to 365; plans without one are left out. */
export function planTrialDays(env: Record<string, string | undefined> = process.env): Partial<Record<PaidPlan, number>> {
  try {
    return z.partialRecord(z.enum(PAID_PLANS), z.number().int().min(1).max(365)).parse(JSON.parse(env.PLATFORM_PLAN_TRIALS ?? "{}"));
  } catch {
    return {};
  }
}

/** Whether this agency can still have a free trial (it has never had a live paid plan). */
export function trialEligible(sub: { firstActiveAt: Date | null } | null) {
  return !sub || sub.firstActiveAt === null;
}

export async function getAgencySubscription(tx: UserTx, agencyId: string) {
  const [row] = await tx.select().from(agencySubscriptions).where(eq(agencySubscriptions.agencyId, agencyId));
  return row ?? null;
}

export type AgencyBillingPause = { pausedAt: Date; payUrl: string | null };

/**
 * The agency's pause for a failed renewal of ASR's plan, or null when it isn't paused. The pay link is on
 * agency_subscriptions, which only owners (billing.manage) can read, so it's null for everyone else.
 */
export async function getAgencyBillingPause(tx: UserTx, agencyId: string): Promise<AgencyBillingPause | null> {
  const [row] = await tx.execute<{ paused_at: string | null; pay_url: string | null }>(sql`
    select a.billing_paused_at as paused_at, s.pay_url
    from public.agencies a left join public.agency_subscriptions s on s.agency_id = a.id
    where a.id = ${agencyId}::uuid`);
  if (!row?.paused_at) return null;
  return { pausedAt: new Date(row.paused_at), payUrl: row.pay_url };
}

async function call(cfg: BillingConfig, path: string, body: Record<string, unknown> | URLSearchParams | null, f: typeof fetch, method = "POST") {
  const isRzp = cfg.provider === "razorpay";
  const auth = isRzp ? `Basic ${Buffer.from(`${cfg.keyId}:${cfg.secret}`).toString("base64")}` : `Bearer ${cfg.secret}`;
  let res: Response;
  try {
    res = await f(`${isRzp ? "https://api.razorpay.com/v1" : "https://api.stripe.com/v1"}${path}`, {
      method,
      headers: { Authorization: auth, "Content-Type": isRzp ? "application/json" : "application/x-www-form-urlencoded" },
      body: body === null ? undefined : isRzp ? JSON.stringify(body) : String(body),
    });
  } catch {
    throw new UserFacingError("Couldn't reach the billing provider. Please try again in a minute.");
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = json.error as { description?: string; message?: string } | undefined;
    throw new UserFacingError(`Billing error: ${err?.description ?? err?.message ?? res.status}`);
  }
  return json;
}

/** Owner starts a paid plan: returns the provider's hosted page to complete payment. */
export async function startAgencySubscription(tx: UserTx, agencyId: string, plan: PaidPlan, origin: string, f: typeof fetch = fetch, cfg = billingConfig()) {
  if (!cfg) throw new UserFacingError("Online billing isn't switched on yet. Contact ASR to change your plan.");
  z.enum(PAID_PLANS).parse(plan);
  const current = await getAgencySubscription(tx, agencyId);
  if (current && (current.status === "active" || current.status === "past_due")) {
    throw new UserFacingError("You already have a subscription. Cancel it first to switch plans.");
  }
  const [own] = await tx.execute<{ ok: boolean }>(sql`select app.is_agency_owner(${agencyId}::uuid) as ok`);
  if (!own?.ok) throw new UserFacingError("Only agency owners can change the plan.");
  if (!(await getAgencyBillingProfile(tx, agencyId))) throw new UserFacingError("Add your billing details (state, and GSTIN if you have one) first.");
  const back = `${origin}/agency/${agencyId}/usage`;
  const trialDays = trialEligible(current) ? (planTrialDays()[plan] ?? 0) : 0;
  let ref: string;
  let url: string;
  if (cfg.provider === "razorpay") {
    const body = await call(
      cfg,
      "/subscriptions",
      {
        plan_id: cfg.plans[plan],
        total_count: 120,
        quantity: 1,
        customer_notify: 1,
        // A free trial: Razorpay first charges on start_at (Checkout only checks the card or mandate).
        ...(trialDays ? { start_at: Math.floor(Date.now() / 1000) + trialDays * 86_400 } : {}),
        notes: { agency_id: agencyId, plan },
      },
      f,
    );
    ref = String(body.id);
    // Our page opens Razorpay Checkout with callback_url + redirect: true, so the owner comes back
    // to a verified "you're subscribed" screen. The hosted link is kept as the page's fallback.
    const link = String(body.short_url ?? "");
    url = `${origin}/agency/${agencyId}/usage/razorpay?plan=${plan}${isRazorpayLink(link) ? `&link=${encodeURIComponent(link)}` : ""}`;
  } else {
    const p = new URLSearchParams({
      mode: "subscription",
      success_url: `${back}?billing=success`,
      cancel_url: back,
      client_reference_id: agencyId,
      "line_items[0][price]": cfg.plans[plan],
      "line_items[0][quantity]": "1",
      "metadata[agency_id]": agencyId,
      "metadata[plan]": plan,
      "subscription_data[metadata][agency_id]": agencyId,
      "subscription_data[metadata][plan]": plan,
    });
    if (trialDays) p.set("subscription_data[trial_period_days]", String(trialDays));
    const body = await call(cfg, "/checkout/sessions", p, f);
    ref = String(body.id);
    url = String(body.url);
  }
  try {
    await tx.execute(sql`select app.begin_agency_subscription(${agencyId}, ${cfg.provider}, ${plan}, ${ref})`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only agency owners can change the plan.");
    if (isUniqueViolation(error)) throw new UserFacingError("You already have a subscription. Cancel it first to switch plans.");
    throw error;
  }
  if (trialDays) await tx.execute(sql`select app.set_agency_trial(${agencyId}, ${trialDays})`);
  return url;
}

/** Owner cancels: the plan stays until the end of the paid period, then drops to Free (by webhook). */
export async function cancelAgencySubscription(tx: UserTx, agencyId: string, f: typeof fetch = fetch, cfg = billingConfig()) {
  if (!cfg) throw new UserFacingError("Online billing isn't switched on.");
  const sub = await getAgencySubscription(tx, agencyId);
  if (!sub || sub.status === "cancelled" || sub.status === "pending") throw new UserFacingError("There's no active subscription to cancel.");
  if (sub.provider !== cfg.provider) throw new UserFacingError("This subscription is with a different provider. Contact ASR to cancel it.");
  if (!/^[\w-]{4,200}$/.test(sub.providerSubscriptionId)) throw new UserFacingError("Contact ASR to cancel this subscription.");
  if (cfg.provider === "razorpay") {
    try {
      await call(cfg, `/subscriptions/${sub.providerSubscriptionId}/cancel`, { cancel_at_cycle_end: 1 }, f);
    } catch (error) {
      // Razorpay can't cancel "at the end of the cycle" before the first charge (a free trial): end it now.
      if (!(error instanceof UserFacingError) || !sub.trialEndsAt || sub.trialEndsAt.getTime() <= Date.now()) throw error;
      await call(cfg, `/subscriptions/${sub.providerSubscriptionId}/cancel`, { cancel_at_cycle_end: 0 }, f);
    }
  } else await call(cfg, `/subscriptions/${sub.providerSubscriptionId}`, new URLSearchParams({ cancel_at_period_end: "true" }), f);
}

/** Pro is the bigger plan: moving to it is an upgrade. */
const PLAN_RANK: Record<PaidPlan, number> = { starter: 1, pro: 2 };

/**
 * Owner switches plan while subscribed. An upgrade takes effect now and the provider charges the
 * difference (Razorpay schedule_change_at=now; Stripe always_invoice prorations); a downgrade from
 * the next renewal (Razorpay cycle_end; Stripe the price changes with no proration). `service`
 * records it once the provider has accepted.
 */
export async function changeAgencyPlan(
  tx: UserTx,
  service: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  agencyId: string,
  plan: PaidPlan,
  f: typeof fetch = fetch,
  cfg = billingConfig(),
): Promise<"now" | "next_renewal"> {
  if (!cfg) throw new UserFacingError("Online billing isn't switched on.");
  z.enum(PAID_PLANS).parse(plan);
  const [own] = await tx.execute<{ ok: boolean }>(sql`select app.is_agency_owner(${agencyId}::uuid) as ok`);
  if (!own?.ok) throw new UserFacingError("Only agency owners can change the plan.");
  const sub = await getAgencySubscription(tx, agencyId);
  if (!sub || sub.status !== "active") throw new UserFacingError("You need an active subscription to switch plans.");
  if (sub.provider !== cfg.provider) throw new UserFacingError("This subscription is with a different provider. Contact ASR to change it.");
  if (sub.trialEndsAt && sub.trialEndsAt.getTime() > Date.now()) throw new UserFacingError("You can switch plans after your free trial.");
  if (!/^[\w-]{4,200}$/.test(sub.providerSubscriptionId)) throw new UserFacingError("Contact ASR to change this subscription.");
  const current = sub.plan as PaidPlan;
  if (plan === current && !sub.pendingPlan) throw new UserFacingError("You're already on this plan.");
  const now = PLAN_RANK[plan] > PLAN_RANK[current];
  if (plan === current) {
    // Undo a scheduled downgrade: back to the current plan at the next renewal too.
    if (cfg.provider === "razorpay") await call(cfg, `/subscriptions/${sub.providerSubscriptionId}/cancel_scheduled_changes`, {}, f);
    else await stripeSetPrice(cfg, sub.providerSubscriptionId, cfg.plans[plan], "none", f);
  } else if (cfg.provider === "razorpay") {
    try {
      await call(cfg, `/subscriptions/${sub.providerSubscriptionId}`, { plan_id: cfg.plans[plan], schedule_change_at: now ? "now" : "cycle_end", customer_notify: 1 }, f, "PATCH");
    } catch (error) {
      if (error instanceof UserFacingError && /upi|mandate|nach|not allowed|cannot be updated/i.test(error.message)) {
        throw new UserFacingError(`${error.message}. Plans paid by UPI or a bank mandate can't be switched at Razorpay: cancel this subscription, then subscribe to the new plan when it ends.`);
      }
      throw error;
    }
  } else {
    await stripeSetPrice(cfg, sub.providerSubscriptionId, cfg.plans[plan], now ? "always_invoice" : "none", f);
  }
  await service((s) => s.execute(sql`select app.agency_plan_changed(${cfg.provider}, ${sub.providerSubscriptionId}, ${plan}, ${now})`));
  return now ? "now" : "next_renewal";
}

async function stripeSetPrice(cfg: BillingConfig, subscriptionId: string, price: string, proration: "always_invoice" | "none", f: typeof fetch) {
  const sub = await call(cfg, `/subscriptions/${subscriptionId}`, null, f, "GET");
  const itemId = ((sub.items as { data?: { id?: string }[] } | undefined)?.data ?? [])[0]?.id;
  if (!itemId) throw new UserFacingError("Contact ASR to change this subscription.");
  await call(cfg, `/subscriptions/${subscriptionId}`, new URLSearchParams({ "items[0][id]": itemId, "items[0][price]": price, proration_behavior: proration }), f);
}

/** A plan charge to issue ASR's GST invoice for (amount in paise/cents, GST included). */
export type BillingCharge = { paymentId: string; amount: number; currency: string };
export type BillingEvent = {
  subscriptionId: string;
  /** null: nothing to change about the plan (Stripe's invoice.paid only brings a charge). */
  status: "active" | "past_due" | "cancelled" | null;
  periodEnd: Date | null;
  agencyId: string | null;
  plan: PaidPlan | null;
  charge?: BillingCharge | null;
  /** A failed renewal: the provider's page to pay it (Stripe hosted invoice, Razorpay subscription link). */
  payUrl?: string | null;
};

/** Only the providers' own https pages are kept as pay links. */
export function isProviderPayLink(url: unknown): url is string {
  if (typeof url !== "string" || url.length > 2000) return false;
  try {
    const u = new URL(url);
    const h = u.hostname;
    return u.protocol === "https:" && (h === "rzp.io" || h.endsWith(".razorpay.com") || h === "invoice.stripe.com" || h.endsWith(".stripe.com"));
  } catch {
    return false;
  }
}
const payLink = (v: unknown) => (isProviderPayLink(v) ? v : null);

const uuidOrNull = (v: unknown) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
const planOrNull = (v: unknown) => ((PAID_PLANS as readonly string[]).includes(v as string) ? (v as PaidPlan) : null);
const unix = (v: unknown) => (typeof v === "number" && v > 0 ? new Date(v * 1000) : null);

/** Verifies a platform billing webhook and turns it into a status change (or null to ignore). */
export function parseBillingWebhook(provider: ProviderKey, secret: string, rawBody: string, headers: Headers, now = Date.now()): BillingEvent | null {
  if (provider === "razorpay") {
    verifyRazorpaySignature(secret, rawBody, headers);
    const body = JSON.parse(rawBody) as { event?: string; payload?: { subscription?: { entity?: Record<string, unknown> }; payment?: { entity?: Record<string, unknown> } } };
    const sub = body.payload?.subscription?.entity;
    if (!sub?.id) return null;
    const map: Record<string, BillingEvent["status"]> = {
      "subscription.activated": "active",
      "subscription.charged": "active",
      "subscription.resumed": "active",
      "subscription.pending": "past_due",
      "subscription.halted": "cancelled",
      "subscription.cancelled": "cancelled",
      "subscription.completed": "cancelled",
    };
    const notes = (sub.notes ?? {}) as Record<string, unknown>;
    // A free trial: the card or mandate is set up and the first charge is on start_at.
    const startAt = unix(sub.start_at);
    if (body.event === "subscription.authenticated" && startAt && startAt.getTime() > now) {
      return { subscriptionId: String(sub.id), status: "active", periodEnd: startAt, agencyId: uuidOrNull(notes.agency_id), plan: planOrNull(notes.plan) };
    }
    const status = map[body.event ?? ""];
    if (!status) return null;
    const pay = body.payload?.payment?.entity;
    const charge =
      body.event === "subscription.charged" && pay && typeof pay.id === "string" && typeof pay.amount === "number" && pay.status === "captured"
        ? { paymentId: pay.id, amount: pay.amount, currency: String(pay.currency ?? "").toUpperCase() }
        : null;
    return {
      subscriptionId: String(sub.id),
      status,
      periodEnd: unix(sub.current_end),
      agencyId: uuidOrNull(notes.agency_id),
      plan: planOrNull(notes.plan),
      charge,
      // A renewal failed: Razorpay's subscription link is where the owner pays it (or updates the card).
      payUrl: status === "past_due" ? payLink(sub.short_url) : null,
    };
  }
  verifyStripeSignature(secret, rawBody, headers, now);
  const body = JSON.parse(rawBody) as { type?: string; data?: { object?: Record<string, unknown> } };
  const o = body.data?.object ?? {};
  const meta = (o.metadata ?? {}) as Record<string, unknown>;
  if (body.type === "checkout.session.completed") {
    if (o.mode !== "subscription" || typeof o.subscription !== "string") return null;
    return { subscriptionId: o.subscription, status: "active", periodEnd: null, agencyId: uuidOrNull(meta.agency_id ?? o.client_reference_id), plan: planOrNull(meta.plan) };
  }
  if (body.type === "invoice.paid") {
    // Each paid plan invoice: ASR's GST invoice. The subscription id moved under parent in newer API versions.
    const parent = (o.parent ?? {}) as { subscription_details?: { subscription?: unknown } };
    const subId = typeof o.subscription === "string" ? o.subscription : parent.subscription_details?.subscription;
    if (typeof subId !== "string" || typeof o.id !== "string" || typeof o.amount_paid !== "number" || o.amount_paid <= 0) return null;
    return {
      subscriptionId: subId,
      status: null,
      periodEnd: null,
      agencyId: null,
      plan: null,
      charge: { paymentId: o.id, amount: o.amount_paid, currency: String(o.currency ?? "").toUpperCase() },
    };
  }
  if (body.type === "invoice.payment_failed") {
    // A renewal didn't go through: pause until it's paid. The first invoice of a new subscription is Checkout's to handle.
    const parent = (o.parent ?? {}) as { subscription_details?: { subscription?: unknown } };
    const subId = typeof o.subscription === "string" ? o.subscription : parent.subscription_details?.subscription;
    if (typeof subId !== "string" || o.billing_reason === "subscription_create") return null;
    return { subscriptionId: subId, status: "past_due", periodEnd: null, agencyId: null, plan: null, payUrl: payLink(o.hosted_invoice_url) };
  }
  if (body.type === "customer.subscription.updated" || body.type === "customer.subscription.deleted") {
    const st = String(o.status ?? "");
    const status: BillingEvent["status"] | null =
      body.type === "customer.subscription.deleted" || st === "canceled" || st === "incomplete_expired"
        ? "cancelled"
        : st === "active" || st === "trialing"
          ? "active"
          : st === "past_due" || st === "unpaid"
            ? "past_due"
            : null;
    if (!status || typeof o.id !== "string") return null;
    const item = ((o.items as { data?: { current_period_end?: number }[] } | undefined)?.data ?? [])[0];
    return { subscriptionId: o.id, status, periodEnd: unix(o.current_period_end ?? item?.current_period_end), agencyId: uuidOrNull(meta.agency_id), plan: planOrNull(meta.plan) };
  }
  return null;
}

type PauseRow = { agency_id: string; agency_name: string; paused: boolean; pay_url: string | null; owner_emails: string[] | null };

/** The email to an agency's owner when a renewal of ASR's plan fails and its client accounts are paused. */
export function billingPauseEmail(m: { to: string; agencyName: string; payUrl: string | null; usageUrl: string }) {
  const link = m.payUrl ?? m.usageUrl;
  return {
    to: m.to,
    subject: `Payment failed: ${m.agencyName}'s client accounts are paused`,
    text:
      `Hi,\n\nThe latest payment for ${m.agencyName}'s ASR Media Pro plan didn't go through, so your client accounts are paused ` +
      `until it's paid. Your published pages, forms, bookings and automations keep running, and no data is lost.\n\n` +
      `Pay now: ${link}\n\nAs soon as the payment goes through, everything opens again. You can also pay from Plan & usage in your agency: ${m.usageUrl}\n\nASR Media Pro`,
  };
}

/**
 * Pauses or lifts the agency's pause for a billing event (app.agency_billing_pause, before apply_billing_event)
 * and emails the owners the pay link once per failure. A failed email never fails the webhook; it's tried
 * again on the provider's next failure event.
 */
async function applyBillingPause(tx: UserTx, provider: ProviderKey, event: BillingEvent & { status: NonNullable<BillingEvent["status"]> }, send: typeof sendPlatformEmail) {
  const [row] = await tx.execute<PauseRow>(
    sql`select * from app.agency_billing_pause(${provider}, ${event.subscriptionId}, ${event.status}, ${event.payUrl ?? null})`,
  );
  if (!row?.paused || !row.owner_emails?.length) return;
  const origin = (process.env.APP_URL ?? "").trim().replace(/\/+$/, "");
  const usageUrl = `${origin}/agency/${row.agency_id}/usage`;
  let sent = false;
  for (const to of row.owner_emails) {
    try {
      if (await send(billingPauseEmail({ to, agencyName: row.agency_name, payUrl: row.pay_url, usageUrl }))) sent = true;
    } catch (error) {
      console.error("billing pause email failed", error instanceof Error ? error.message : error);
    }
  }
  if (sent) await tx.execute(sql`select app.agency_billing_pause_emailed(${row.agency_id}::uuid)`);
}

/** Webhook from ASR's billing account (run withService). False when the signature is wrong. */
export async function handleBillingWebhook(
  tx: UserTx,
  provider: ProviderKey,
  rawBody: string,
  headers: Headers,
  cfg = billingConfig(),
  send: typeof sendPlatformEmail = sendPlatformEmail,
) {
  if (!cfg || cfg.provider !== provider) return false;
  let event: BillingEvent | null;
  try {
    event = parseBillingWebhook(provider, cfg.webhookSecret, rawBody, headers);
  } catch (error) {
    if (error instanceof ProviderError || error instanceof SyntaxError) return false;
    throw error;
  }
  if (event?.status) {
    await applyBillingPause(tx, provider, { ...event, status: event.status }, send);
    await tx.execute(
      sql`select app.apply_billing_event(${provider}, ${event.subscriptionId}, ${event.status}, ${event.periodEnd?.toISOString() ?? null}::timestamptz, ${event.agencyId}::uuid, ${event.plan})`,
    );
  }
  if (event?.charge) {
    // A downgrade scheduled for the next renewal takes effect with its charge.
    await tx.execute(sql`select app.apply_agency_pending_plan(${provider}, ${event.subscriptionId})`);
    // Never fails the webhook: the function returns null when it can't issue (e.g. ASR's GST details missing).
    await tx.execute(
      sql`select app.issue_agency_invoice(${provider}, ${event.subscriptionId}, ${event.charge.paymentId}, ${event.charge.amount}::int, ${event.charge.currency})`,
    );
  }
  return true;
}

/** Razorpay's hosted subscription links (used only as a fallback link on our checkout page). */
export function isRazorpayLink(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "rzp.io" || u.hostname.endsWith(".razorpay.com"));
  } catch {
    return false;
  }
}

/**
 * Razorpay Checkout posts here after the agency owner pays the first charge of ASR's plan. The
 * signature, made with ASR's own key secret over "<payment id>|<subscription id>", proves it; we
 * also check Razorpay captured the payment before switching the plan on. Returns the agency id
 * (null if it didn't check out). Renewals and later changes still come by webhook.
 */
export async function confirmAgencyRazorpayCallback(
  service: UserTx,
  form: { paymentId: string; subscriptionId: string; signature: string },
  f: typeof fetch = fetch,
  cfg = billingConfig(),
): Promise<string | null> {
  if (!cfg || cfg.provider !== "razorpay") return null;
  if (!verifyRazorpaySubscriptionCallback(cfg.secret, form)) return null;
  const creds = { provider: "razorpay" as const, publicKey: cfg.keyId, secret: cfg.secret };
  const pay = await getRazorpayPayment(creds, form.paymentId, f).catch(() => null);
  let periodEnd: Date | null = null;
  if (pay?.status !== "captured") {
    // A free trial: the payment was only Razorpay's refunded check; the subscription starts later.
    const rs = await getRazorpaySubscription(creds, form.subscriptionId, f).catch(() => null);
    if (!rs || rs.status !== "authenticated" || !rs.startAt || rs.startAt.getTime() <= Date.now()) return null;
    periodEnd = rs.startAt;
  }
  const [row] = await service.execute<{ agency_id: string | null }>(
    sql`select app.apply_billing_event('razorpay', ${form.subscriptionId}, 'active', ${periodEnd?.toISOString() ?? null}::timestamptz) as agency_id`,
  );
  return row?.agency_id ?? null;
}
