import { createHmac, timingSafeEqual } from "node:crypto";
import { subscriptionPaymentFailures, subscriptions, type UserTx } from "@asr/db";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { clientOriginsForRun } from "./client-origin";
import { deliverMessage } from "./conversations";
import type { EmailPresentation } from "./email-layout";
import { isPermissionDenied, UserFacingError } from "./errors";
import { formatMoney } from "./payments";
import { paypalAmountDue } from "./paypal-events";
import { appOrigin } from "./trigger-links";

/**
 * When a recurring payment fails (docs/PAYMENTS.md "When a recurring payment fails"): the database pauses the course and
 * community access the product gave, the buyer is emailed a "Pay now" link (the jobs tick, below), and the access comes
 * back by itself once the payment goes through. Every failed charge is kept on the contact's payment history.
 */

// ── The buyer's "Pay now" link: /pay/retry/<subscription id>.<signature> ─────────────────────────────────

function linkKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("payment-retry-link").digest();
}

export const retryToken = (subscriptionId: string) => `${subscriptionId}.${createHmac("sha256", linkKey()).update(subscriptionId).digest("base64url").slice(0, 22)}`;

export function verifyRetryToken(token: string): string | null {
  const [id, sig, ...rest] = token.split(".");
  if (!id || !sig || rest.length || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const expected = retryToken(id).split(".")[1]!;
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id : null;
}

export const retryLink = (origin: string, subscriptionId: string) => `${origin.replace(/\/+$/, "")}/pay/retry/${retryToken(subscriptionId)}`;

/** Only the payment providers' own pages are redirected to. */
const PAY_HOSTS = ["razorpay.com", "rzp.io", "stripe.com"];

export function safePayUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    return PAY_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) ? u.toString() : null;
  } catch {
    return null;
  }
}

export type RetryTarget =
  | { kind: "redirect"; url: string; business: string }
  /** PayPal has no page for it: PayPal collects it from the buyer's own PayPal account when they confirm (payPayPalDue). */
  | { kind: "paypal"; business: string; productName: string; amount: number; currency: string }
  | { kind: "up_to_date"; business: string }
  | { kind: "contact_business"; business: string; productName: string }
  | { kind: "not_found" };

/** Where the "Pay now" link sends the buyer (withService, after checking the signed token). */
export async function getRetryTarget(service: UserTx, token: string): Promise<RetryTarget> {
  const id = verifyRetryToken(token);
  if (!id) return { kind: "not_found" };
  const [t] = await service.execute<{ status: string; pay_url: string | null; product_name: string; business: string; provider: string }>(
    sql`select * from app.subscription_retry_target(${id}::uuid)`,
  );
  if (!t) return { kind: "not_found" };
  if (t.status !== "past_due") return { kind: "up_to_date", business: t.business };
  if (t.provider === "paypal") {
    const due = await paypalAmountDue(service, id);
    return due ? { kind: "paypal", business: t.business, productName: t.product_name, ...due } : { kind: "contact_business", business: t.business, productName: t.product_name };
  }
  const url = safePayUrl(t.pay_url);
  return url ? { kind: "redirect", url, business: t.business } : { kind: "contact_business", business: t.business, productName: t.product_name };
}

// ── The email (the jobs tick) ───────────────────────────────────────────────────────────

export type DuePaymentFailureEmail = {
  id: string;
  subscription_id: string;
  sub_account_id: string;
  contact_id: string;
  email: string;
  first_name: string | null;
  product_name: string;
  amount: number;
  currency: string;
  billing: string;
  business: string;
};

export function paymentFailureEmail(d: Pick<DuePaymentFailureEmail, "first_name" | "product_name" | "amount" | "currency" | "billing" | "business">, link: string) {
  const name = d.first_name?.trim() || "there";
  const amount = formatMoney(d.amount, d.currency);
  const what = d.billing === "instalments" ? "instalment" : "renewal payment";
  return {
    subject: `Payment failed for ${d.product_name}`.slice(0, 200),
    body:
      `Hi ${name},\n\nYour ${what} of ${amount} for ${d.product_name} didn't go through, so your access is paused for now.\n\n` +
      `Pay here and your access comes back straight away:\n${link}\n\n${d.business}`,
    presentation: {
      intro: `Hi ${name},\n\nYour ${what} for ${d.product_name} didn't go through, so your access is paused for now. Pay now and it comes back straight away.`,
      details: [
        { label: "Product", value: d.product_name },
        { label: "Amount due", value: amount, emphasize: true },
      ],
      button: { label: "Pay now", url: link },
      signoff: "Thanks,",
    } satisfies EmailPresentation,
  };
}

/** The tick: emails buyers whose recurring payment failed. Each failure is emailed once (or again when resent). */
export async function runPaymentFailureEmails(
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  opts: { limit?: number; deps?: Parameters<typeof deliverMessage>[2]; origin?: string | null } = {},
) {
  const appAddress = opts.origin ?? appOrigin();
  if (!appAddress) return { due: 0, sent: 0 };
  // Each account's links open on its own working domain, else the app's address.
  const originsFor = clientOriginsForRun(run, appAddress);
  const due = await run((tx) => tx.execute<DuePaymentFailureEmail>(sql`select * from app.payment_failure_emails_due(${opts.limit ?? 25}::int)`));
  let sent = 0;
  for (const d of due) {
    try {
      const origin = (await originsFor(d.sub_account_id)).links ?? appAddress;
      const email = paymentFailureEmail(d, retryLink(origin, d.subscription_id));
      const status = await run(async (tx) => {
        const [marked] = await tx.execute<{ ok: boolean }>(sql`select app.payment_failure_mark_emailed(${d.id}::uuid) as ok`);
        if (!marked?.ok) return "skipped" as const;
        const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${d.sub_account_id}::uuid, ${d.contact_id}::uuid, ${email.subject}, ${email.body}) as id`);
        if (!row?.id) return "failed" as const;
        return deliverMessage(tx, { messageId: row.id, subAccountId: d.sub_account_id, channel: "email", to: d.email, subject: email.subject, body: email.body, presentation: email.presentation }, opts.deps);
      });
      if (status === "sent") sent++;
    } catch (error) {
      console.error("payment failure email failed", d.id, error);
    }
  }
  return { due: due.length, sent };
}

// ── Reading and resending (as the signed-in person; RLS applies) ─────────────────────────────

export type PaymentFailure = {
  id: string;
  subscriptionId: string;
  contactId: string | null;
  productName: string;
  provider: string;
  amount: number;
  currency: string;
  reason: string | null;
  failedAt: Date;
  resolvedAt: Date | null;
  emailedAt: Date | null;
  subscriptionStatus: string;
};

/** Failed recurring charges, newest first (payments users only). */
export async function listPaymentFailures(
  tx: UserTx,
  subAccountId: string,
  opts: { id?: string; contactId?: string; subscriptionId?: string; openOnly?: boolean; limit?: number } = {},
): Promise<PaymentFailure[]> {
  const f = subscriptionPaymentFailures;
  const where = [eq(f.subAccountId, subAccountId)];
  if (opts.id) where.push(eq(f.id, opts.id));
  if (opts.contactId) where.push(eq(f.contactId, opts.contactId));
  if (opts.subscriptionId) where.push(eq(f.subscriptionId, opts.subscriptionId));
  if (opts.openOnly) where.push(isNull(f.resolvedAt));
  return tx
    .select({
      id: f.id,
      subscriptionId: f.subscriptionId,
      contactId: f.contactId,
      productName: subscriptions.productName,
      provider: f.provider,
      amount: f.amount,
      currency: f.currency,
      reason: f.reason,
      failedAt: f.failedAt,
      resolvedAt: f.resolvedAt,
      emailedAt: f.emailedAt,
      subscriptionStatus: subscriptions.status,
    })
    .from(f)
    .innerJoin(subscriptions, eq(subscriptions.id, f.subscriptionId))
    .where(and(...where))
    .orderBy(desc(f.failedAt))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 500));
}

/**
 * Sends the buyer the "Pay now" email again (needs payments.manage). Takes a failure id or a subscription id; the
 * jobs tick sends it within a minute. Returns the failure's id.
 */
export async function requestPaymentRetryEmail(tx: UserTx, id: string): Promise<string> {
  try {
    const [row] = await tx.execute<{ id: string }>(sql`select app.request_payment_retry_email(${id}::uuid) as id`);
    return row!.id;
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
    if (cause?.code === "42501" || isPermissionDenied(error)) throw new UserFacingError("No failed payment you can manage was found.");
    throw error;
  }
}
