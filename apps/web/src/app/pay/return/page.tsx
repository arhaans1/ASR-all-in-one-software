import {
  accountPortalReturnPath,
  afterOrderOffers,
  appointmentAfter,
  confirmOrder,
  confirmSubscription,
  formatMoney,
  invoiceTokenFor,
  manageUrl,
  nextStepUrl,
  orderBooking,
  paymentNextStep,
  retryCheckoutUrl,
  thankYouRef,
  withBookedTime,
  withThankYouRef,
  type PaymentNextStep,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { CheckCircle2, Clock, XCircle } from "lucide-react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { PayRefresh } from "@/components/pay-refresh";
import { inviteOnboardedOwner } from "@/lib/checkout-onboarding";
import { clientDomain, linkForRequest, requestHost } from "@/lib/hosts";

export const dynamic = "force-dynamic";
const DAY = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
export const metadata = { title: { absolute: "Payment" }, robots: { index: false } };

/** What the provider's return says about a payment that isn't paid: failed or cancelled (vs. still being confirmed). */
function failedHint(query: Record<string, string | string[] | undefined>): boolean {
  const one = (k: string) => (typeof query[k] === "string" ? (query[k] as string).toLowerCase() : "");
  if (one("failed") === "1") return true;
  const link = one("razorpay_payment_link_status");
  if (link && link !== "paid") return true;
  return ["failed", "failure", "cancelled", "canceled"].includes(one("payment_status"));
}

/**
 * Where buyers land after the provider's payment page (Stripe's success URL, Razorpay's payment link
 * callback with its signed razorpay_* parameters, or our Razorpay Checkout callback). Confirms the
 * payment server-side, then sends the buyer to the product's thank-you URL if it has one (with ?asr_ty=,
 * so a published thank-you page can fire the matching browser Meta event). A product with an upsell /
 * downsell shows those first (/pay/offer); `offers=done` skips them.
 *
 * The next step opens on the funnel's own verified domain when it has one (the domain they paid on, else the page's
 * live domain), with the buyer known there (a signed contact link, asr_c) and the checkout's campaign and Meta ids
 * (docs/PAYMENTS.md "After paying: the next step"). A failed or cancelled payment goes to the product's "payment
 * failed" page the same way, or shows the built-in one with "Try again" (the checkout, filled in for them).
 */
export default async function PaymentReturn({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const order = typeof query.order === "string" ? query.order : undefined;
  const subscription = typeof query.subscription === "string" ? query.subscription : undefined;
  const result = subscription
    ? await withService(getDatabase(), (tx) => confirmSubscription(tx, subscription, fetch, inviteOnboardedOwner(tx)))
    : order
      ? await withService(getDatabase(), (tx) => confirmOrder(tx, order, fetch, inviteOnboardedOwner(tx), query))
      : null;
  if (!result) notFound();
  const paid = result.status === "paid" || result.status === "active" || result.status === "completed";
  // Bought from the member portal: straight back there, with access already granted.
  const portal = paid ? await withService(getDatabase(), (tx) => accountPortalReturnPath(tx, query.back, result.subAccountId)) : null;
  if (portal) redirect(`${portal}?paid=1`);
  // Who paid (or tried to), the product's failed page and the checkout's tracking: the next step knows the same person.
  const step: PaymentNextStep | null = await withService(getDatabase(), (tx) => paymentNextStep(tx, subscription ? "s" : "o", (subscription ?? order)!)).catch(() => null);
  const h = await headers();
  const host = requestHost(h);
  const domain = step ? await clientDomain(host).catch(() => null) : null;
  const requestDomain = step && domain?.subAccountId === step.subAccountId ? host : null;
  const next = async (url: string, thankYou: string | null) =>
    step
      ? await withService(getDatabase(), (tx) => nextStepUrl(tx, url, step, { thankYou, requestDomain, requestDomainPages: domain?.pages })).catch(() => (thankYou ? withThankYouRef(url, thankYou) : url))
      : thankYou
        ? withThankYouRef(await linkForRequest(url, h), thankYou)
        : await linkForRequest(url, h);
  // A paid booking: booked on a funnel page, on to the funnel's next step (its thank-you page) with the booked time;
  // otherwise straight to the visitor's booking page (reschedule / cancel), now confirmed.
  const booking = paid && order ? await withService(getDatabase(), (tx) => orderBooking(tx, order)) : null;
  const after = booking ? await withService(getDatabase(), (tx) => appointmentAfter(tx, booking)).catch(() => null) : null;
  if (after) redirect(await next(withBookedTime(after.url, after), thankYouRef("o", order!)));
  if (booking) {
    const fwd = h.get("x-forwarded-host") ?? h.get("host") ?? "";
    redirect(manageUrl(`${h.get("x-forwarded-proto") ?? (fwd.startsWith("localhost") ? "http" : "https")}://${fwd}`, booking));
  }
  // Upsell / downsell: a paid order goes to its offer first; a paid offer back to the main thank-you.
  const offers = order ? await withService(getDatabase(), (tx) => afterOrderOffers(tx, order, paid, query.offers === "done")) : null;
  // Paid on the account's own domain: the offer page opens there too.
  if (offers?.redirect) redirect(await linkForRequest(offers.redirect, h));
  // The thank-you page fires the browser Purchase / Subscribe / StartTrial with the server event's id (signed reference),
  // on the funnel's own domain, with the buyer and their campaign carried.
  if (result.redirectUrl) redirect(await next(result.redirectUrl, paid ? (subscription ? thankYouRef("s", subscription) : thankYouRef("o", order!)) : null));
  // Failed or cancelled: the product's "payment failed" page (e.g. the funnel's step), the buyer still known there.
  const failed = !paid && (failedHint(query) || ("declined" in result && result.declined));
  if (failed && step?.failedUrl) redirect(await next(step.failedUrl, null));
  const retry = !paid && step ? retryCheckoutUrl(step) : null;
  const trialEnds = "trialEndsAt" in result && result.trialEndsAt instanceof Date ? DAY.format(result.trialEndsAt) : null;
  const price: string = "price" in result && typeof result.price === "string" ? result.price : formatMoney(result.amount, result.currency);
  const invoice = paid ? await withService(getDatabase(), (tx) => invoiceTokenFor(tx, subscription ? { subscriptionId: subscription } : { orderId: order })) : null;
  return (
    <main data-light-page="" className="flex min-h-screen items-center justify-center bg-[#f6f6f8] px-4 text-[#0b0b10]">
      <div className="w-full max-w-md rounded-3xl bg-white p-8 text-center shadow-sm ring-1 ring-black/5">
        {paid ? <CheckCircle2 className="mx-auto size-12 text-emerald-500" /> : failed ? <XCircle className="mx-auto size-12 text-rose-500" /> : <Clock className="mx-auto size-12 text-amber-500" />}
        <h1 className="mt-4 text-2xl font-bold">{trialEnds ? "Your free trial has started" : paid ? "Payment received" : failed ? "Payment didn't go through" : "Payment not confirmed yet"}</h1>
        <p className="mt-2 text-black/60">
          {result.productName} · {price}
        </p>
        {trialEnds ? <p className="mt-2 text-sm text-black/60">Your first payment is on {trialEnds}. Cancel before then and you won&apos;t be charged.</p> : null}
        <p className="mt-4 text-[15px] whitespace-pre-line">
          {paid
            ? (result.successMessage ?? `Thank you! ${result.businessName} will be in touch.`)
            : failed
              ? "Your payment was cancelled or declined, and you haven't been charged. You can try again."
              : "If you completed the payment, it can take a minute to confirm. Refresh this page shortly. If you cancelled, you haven't been charged."}
        </p>
        {!paid && !failed && result.provider === "paypal" ? <PayRefresh /> : null}
        {retry ? (
          <a href={retry} data-testid="pay-retry" className="mt-6 inline-flex items-center justify-center rounded-full bg-[#0b0b10] px-6 py-3 text-sm font-semibold text-white">
            Try again
          </a>
        ) : null}
        {offers?.continueUrl ? (
          <a href={offers.continueUrl} className="mt-6 block text-sm font-medium underline">
            No thanks, continue
          </a>
        ) : null}
        {invoice ? (
          <a href={`/invoice/${invoice}`} className="mt-6 inline-block text-sm font-medium underline">
            View your GST invoice
          </a>
        ) : null}
      </div>
    </main>
  );
}
