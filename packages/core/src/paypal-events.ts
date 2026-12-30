import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { decryptSecret } from "./ai";
import { UserFacingError } from "./errors";
import { gatewayCredentials } from "./gateway-credentials";
import { verifyRetryToken } from "./payment-failures";
import { ProviderError, type Credentials } from "./payment-provider-base";
import { collectPayPalOutstanding, getPayPalSubscription, pausePayPalSubscription, paypalMinor, paypalTransactions, verifyPayPalWebhook, type PayPalSubscription, type PayPalTransaction } from "./paypal";
import { confirmOrder, recordCharge, startTrial, trialInfo, type AfterPaid, type OrderRow, type SubscriptionCheckoutRow } from "./payments";

/**
 * What PayPal tells us (docs/PAYMENTS.md "PayPal"). A webhook, checked with PayPal itself, is only a nudge: the order
 * or subscription is then read from PayPal's API with the client's keys, so an event that comes late, twice or out of
 * order can't undo what's true now. Every step is idempotent. All with the trusted service connection (`withService`).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v.toLowerCase() : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown) => (typeof v === "string" && v ? v : null);

type Account = { public_key: string | null; encrypted_secret: string; encrypted_webhook_secret: string | null; test_mode: boolean };

/**
 * A webhook from the client's PayPal app. False when it isn't really PayPal's, or it's for a payment PayPal doesn't show
 * yet: PayPal then sends it again.
 */
export async function handlePayPalWebhook(tx: UserTx, subAccountId: string, raw: string, headers: Headers, afterPaid?: AfterPaid, f: typeof fetch = fetch): Promise<boolean> {
  const [a] = await tx.execute<Account>(sql`select * from app.payment_webhook_account(${subAccountId}::uuid, 'paypal')`);
  if (!a?.encrypted_webhook_secret) return false;
  const creds: Credentials = { provider: "paypal", publicKey: a.public_key, secret: decryptSecret(a.encrypted_secret), testMode: a.test_mode };
  if (!(await verifyPayPalWebhook(creds, decryptSecret(a.encrypted_webhook_secret), raw, headers, f))) return false;
  const event = obj(JSON.parse(raw));
  const type = String(event.event_type ?? "");
  const r = obj(event.resource);

  if (type === "CHECKOUT.ORDER.APPROVED" || type === "PAYMENT.CAPTURE.COMPLETED") {
    // Our own order id; anything else is a payment made outside this app.
    const units = Array.isArray(r.purchase_units) ? r.purchase_units : [];
    const orderId = uuid(r.custom_id) ?? uuid(obj(units[0]).custom_id);
    if (!orderId) return true;
    const [o] = await tx.execute<OrderRow>(sql`select * from app.get_order(${orderId}::uuid)`);
    if (!o || o.sub_account_id !== subAccountId || o.provider !== "paypal") return true;
    // Captures an approved order whose buyer closed the page, after checking its amount and currency.
    const done = await confirmOrder(tx, orderId, f, afterPaid);
    return type === "CHECKOUT.ORDER.APPROVED" || done?.status !== "pending";
  }

  if (/^PAYMENT\.(CAPTURE|SALE)\.(REFUNDED|REVERSED)$/.test(type)) {
    const up = (Array.isArray(r.links) ? r.links : []).map(obj).find((l) => l.rel === "up" || l.rel === "sale");
    const paymentId = text(r.sale_id) ?? text(r.capture_id) ?? /\/(?:captures|sale)\/([\w-]+)$/.exec(String(up?.href ?? ""))?.[1] ?? null;
    const amount = obj(r.amount);
    const id = text(r.id);
    if (!id) return true;
    const ours = uuid(r.custom_id) ?? uuid(r.invoice_number) ?? uuid(r.invoice_id);
    await tx.execute(sql`select app.record_provider_refund(${subAccountId}::uuid, 'paypal', ${paymentId}, ${id}, ${Math.abs(paypalMinor(amount.value ?? amount.total))}::int, ${ours}::uuid, true)`);
    return true;
  }

  const sale = type === "PAYMENT.SALE.COMPLETED";
  if (!sale && !type.startsWith("BILLING.SUBSCRIPTION.")) return true;
  const paypalId = sale ? text(r.billing_agreement_id) : text(r.id);
  if (!paypalId) return true;
  const ourId = uuid(sale ? r.custom : r.custom_id) ?? uuid((await getPayPalSubscription(creds, paypalId, f)).customId);
  if (!ourId) return true;
  const [s] = await tx.execute<SubscriptionCheckoutRow>(sql`select * from app.get_subscription_checkout(${ourId}::uuid)`);
  if (!s || s.sub_account_id !== subAccountId || s.provider !== "paypal" || s.provider_subscription_id !== paypalId) return true;
  const amount = obj(r.amount);
  const paid = sale && text(r.id) ? { id: String(r.id), amount: paypalMinor(amount.total), currency: String(amount.currency ?? ""), time: new Date(text(r.create_time) ?? Date.now()) } : null;
  await syncPayPalSubscription(tx, s, creds, f, afterPaid, paid);
  return true;
}

/** When the period a payment was for ends: PayPal's next payment, else the price's own interval after it. */
function periodEnd(s: SubscriptionCheckoutRow, p: PayPalSubscription, paidAt: Date): Date {
  if (p.nextBilling && p.nextBilling.getTime() > paidAt.getTime() + 12 * 3600_000) return p.nextBilling;
  const d = new Date(paidAt);
  if (s.interval === "week") d.setUTCDate(d.getUTCDate() + 7 * s.interval_count);
  else d.setUTCMonth(d.getUTCMonth() + (s.interval === "year" ? 12 : 1) * s.interval_count);
  return d;
}

/**
 * Brings our subscription in line with PayPal's: payments we don't have yet, a free trial that started, a failed
 * payment (access pauses until it's paid), a pause, the end. `paid`: a payment a checked webhook just told us about,
 * which PayPal's list may not show yet.
 */
export async function syncPayPalSubscription(tx: UserTx, s: SubscriptionCheckoutRow, creds: Credentials, f: typeof fetch = fetch, afterPaid?: AfterPaid, paid: PayPalTransaction | null = null): Promise<void> {
  const id = s.provider_subscription_id;
  if (!id) return;
  const p = await getPayPalSubscription(creds, id, f);
  if (p.id !== id || p.customId?.toLowerCase() !== s.id.toLowerCase()) {
    console.error("paypal subscription doesn't match ours", s.id);
    return;
  }
  if (p.status === "APPROVAL_PENDING") return;

  const known = await paypalTransactions(creds, id, new Date(Date.now() - 45 * 86_400_000), f);
  const charges = [...known, ...(paid && !known.some((t) => t.id === paid.id) ? [paid] : [])].sort((x, y) => x.time.getTime() - y.time.getTime());
  let charged = false;
  for (const [i, t] of charges.entries()) {
    // A payment is only one of ours in our currency and for at least our price.
    if (t.currency !== s.currency || t.amount < s.amount) {
      console.error("paypal payment doesn't match the subscription", s.id);
      continue;
    }
    const end = i === charges.length - 1 ? periodEnd(s, p, t.time) : null;
    const row = await recordCharge(tx, s.sub_account_id, "paypal", id, null, { chargeRef: t.id, paymentId: t.id, amount: t.amount, periodEnd: end }, f, afterPaid);
    charged ||= !!row?.is_new;
  }

  const trial = await trialInfo(tx, s.id);
  if (trial?.trial_days && trial.paid_count === 0 && ["ACTIVE", "APPROVED"].includes(p.status) && p.startTime) await startTrial(tx, s.sub_account_id, "paypal", id, null, p.startTime, afterPaid);

  const failing = !charged && (p.failedPayments > 0 || (p.status === "SUSPENDED" && p.outstanding > 0));
  if (p.status === "ACTIVE" || p.status === "SUSPENDED") {
    if (failing) {
      // One failure per payment that's due, however often PayPal retries it.
      const [now] = await tx.execute<{ paid_count: number }>(sql`select paid_count from app.get_subscription_checkout(${s.id}::uuid)`);
      await tx.execute(
        sql`select app.subscription_payment_failed(${s.sub_account_id}::uuid, 'paypal', ${id}, null::uuid, ${`pending:${id}:${now?.paid_count ?? s.paid_count}`}, ${p.outstanding || null}::int, ${p.failReason}, null)`,
      );
    } else if (p.status === "SUSPENDED" && charged && s.status === "past_due") {
      // PayPal had stopped after the failed payments: paid now, so its renewals go on.
      await pausePayPalSubscription(creds, id, false, f).catch((error) => console.error("paypal reactivation failed", error instanceof ProviderError ? error.message : "error"));
    } else {
      if (p.status === "ACTIVE" && s.status === "past_due" && !charged) {
        await tx.execute(sql`select app.subscription_status(${s.sub_account_id}::uuid, 'paypal', ${id}, null::uuid, 'active', ${p.nextBilling?.toISOString() ?? null}::timestamptz, null::boolean)`);
      }
      await tx.execute(sql`select app.subscription_paused(${s.sub_account_id}::uuid, 'paypal', ${id}, null::uuid, ${p.status === "SUSPENDED"})`);
    }
  } else if (p.status === "CANCELLED") {
    await tx.execute(sql`select app.paypal_subscription_cancelled(${s.id}::uuid)`);
  } else if (p.status === "EXPIRED" && s.total_count === null) {
    // Instalments complete with their last payment.
    await tx.execute(sql`select app.subscription_status(${s.sub_account_id}::uuid, 'paypal', ${id}, null::uuid, 'completed', null::timestamptz, null::boolean)`);
  }
}

/** The subscription's own account's keys (null: PayPal isn't connected any more). */
async function subscriptionRow(tx: UserTx, id: string): Promise<{ s: SubscriptionCheckoutRow; creds: Credentials } | null> {
  const [s] = await tx.execute<SubscriptionCheckoutRow>(sql`select * from app.get_subscription_checkout(${id}::uuid)`);
  if (!s || s.provider !== "paypal" || !s.encrypted_secret || !s.provider_subscription_id) return null;
  return { s, creds: await gatewayCredentials(tx, s.sub_account_id, { provider: "paypal", public_key: s.public_key, encrypted_secret: s.encrypted_secret }) };
}

/** What a failed renewal left unpaid at PayPal, for the pay link's page (null: nothing, or it can't be paid). */
export async function paypalAmountDue(tx: UserTx, subscriptionId: string, f: typeof fetch = fetch): Promise<{ amount: number; currency: string } | null> {
  const r = await subscriptionRow(tx, subscriptionId);
  if (!r) return null;
  const p = await getPayPalSubscription(r.creds, r.s.provider_subscription_id!, f).catch(() => null);
  return p && ["ACTIVE", "SUSPENDED"].includes(p.status) && p.outstanding > 0 ? { amount: p.outstanding, currency: r.s.currency } : null;
}

/**
 * The buyer pays a failed renewal from the signed pay link: PayPal collects it from the payment method in their PayPal
 * account. "processing": PayPal took the request, and its webhook brings the access back.
 */
export async function payPayPalDue(
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  token: string,
  afterPaid: (tx: UserTx) => AfterPaid,
  f: typeof fetch = fetch,
  waitMs = 1500,
): Promise<"paid" | "processing"> {
  const id = verifyRetryToken(token);
  if (!id) throw new UserFacingError("This link isn't valid.");
  const r = await run((tx) => subscriptionRow(tx, id));
  if (!r) throw new UserFacingError("This payment can't be made here. Please contact the business.");
  if (r.s.status !== "past_due") return "paid";
  const due = await run((tx) => paypalAmountDue(tx, id, f));
  try {
    if (due) await collectPayPalOutstanding(r.creds, r.s.provider_subscription_id!, due.amount, due.currency, f);
  } catch (error) {
    if (!(error instanceof ProviderError)) console.error("paypal outstanding payment failed", (error as { name?: string })?.name ?? "error");
    throw new UserFacingError("PayPal couldn't take the payment. Check the payment method in your PayPal account, then try again.");
  }
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((done) => setTimeout(done, waitMs));
    const status = await run(async (tx) => {
      const [s] = await tx.execute<SubscriptionCheckoutRow>(sql`select * from app.get_subscription_checkout(${id}::uuid)`);
      if (s?.status === "past_due") await syncPayPalSubscription(tx, s, r.creds, f, afterPaid(tx));
      const [now] = await tx.execute<{ status: string }>(sql`select status from app.get_subscription_checkout(${id}::uuid)`);
      return now?.status;
    }).catch(() => null);
    if (status && status !== "past_due") return "paid";
  }
  return "processing";
}

/** The jobs tick: ends subscriptions cancelled at PayPal once what was paid for is over. */
export async function endPayPalCancelled(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>): Promise<number> {
  const [r] = await run((tx) => tx.execute<{ n: number }>(sql`select app.end_paypal_cancelled(100) as n`));
  return r?.n ?? 0;
}
