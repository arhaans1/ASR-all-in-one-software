import { afterOrderOffers, confirmOrder, confirmSubscription, formatMoney, invoiceTokenFor, manageUrl, orderBooking, paidDownloads, portalReturnPath, thankYouRef, withThankYouRef } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { CheckCircle2, Clock, Download } from "lucide-react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { inviteOnboardedOwner } from "@/lib/checkout-onboarding";

export const dynamic = "force-dynamic";
const DAY = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
export const metadata = { title: "Payment", robots: { index: false } };

/**
 * Where buyers land after the provider's payment page (Stripe's success URL, Razorpay's payment link
 * callback with its signed razorpay_* parameters, or our Razorpay Checkout callback). Confirms the
 * payment server-side, then sends the buyer to the product's thank-you URL if it has one (with ?asr_ty=,
 * so a published thank-you page can fire the matching browser Meta event). A product with an upsell /
 * downsell shows those first (/pay/offer); `offers=done` skips them.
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
  const portal = paid ? portalReturnPath(query.back, result.subAccountId) : null;
  if (portal) redirect(`${portal}?paid=1`);
  // A paid booking: straight to the visitor's booking page (reschedule / cancel), now confirmed.
  const booking = paid && order ? await withService(getDatabase(), (tx) => orderBooking(tx, order)) : null;
  if (booking) {
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
    redirect(manageUrl(`${h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")}://${host}`, booking));
  }
  // Upsell / downsell: a paid order goes to its offer first; a paid offer back to the main thank-you.
  const offers = order ? await withService(getDatabase(), (tx) => afterOrderOffers(tx, order, paid, query.offers === "done")) : null;
  if (offers?.redirect) redirect(offers.redirect);
  // The thank-you page fires the browser Purchase / Subscribe / StartTrial with the server event's id (signed reference).
  if (result.redirectUrl) redirect(paid ? withThankYouRef(result.redirectUrl, subscription ? thankYouRef("s", subscription) : thankYouRef("o", order!)) : result.redirectUrl);
  const trialEnds = "trialEndsAt" in result && result.trialEndsAt instanceof Date ? DAY.format(result.trialEndsAt) : null;
  const price: string = "price" in result && typeof result.price === "string" ? result.price : formatMoney(result.amount, result.currency);
  // The GST invoice and the files the purchase gives (digital downloads), in one trip.
  const [invoice, downloads] = paid
    ? await withService(getDatabase(), async (tx) => [await invoiceTokenFor(tx, subscription ? { subscriptionId: subscription } : { orderId: order }), await paidDownloads(tx, subscription ? { subscriptionId: subscription } : { orderId: order })] as const)
    : [null, []];
  return (
    <main data-light-page="" className="flex min-h-screen items-center justify-center bg-[#f6f6f8] px-4 text-[#0b0b10]">
      <div className="w-full max-w-md rounded-3xl bg-white p-8 text-center shadow-sm ring-1 ring-black/5">
        {paid ? <CheckCircle2 className="mx-auto size-12 text-emerald-500" /> : <Clock className="mx-auto size-12 text-amber-500" />}
        <h1 className="mt-4 text-2xl font-bold">{trialEnds ? "Your free trial has started" : paid ? "Payment received" : "Payment not confirmed yet"}</h1>
        <p className="mt-2 text-black/60">
          {result.productName} · {price}
        </p>
        {trialEnds ? <p className="mt-2 text-sm text-black/60">Your first payment is on {trialEnds}. Cancel before then and you won&apos;t be charged.</p> : null}
        <p className="mt-4 text-[15px] whitespace-pre-line">
          {paid
            ? (result.successMessage ?? `Thank you! ${result.businessName} will be in touch.`)
            : "If you completed the payment, it can take a minute to confirm. Refresh this page shortly. If you cancelled, you haven't been charged."}
        </p>
        {downloads.length ? (
          <div data-downloads className="mt-6 space-y-2">
            {downloads.map((d) => (
              <a key={d.url} href={d.url} target="_blank" rel="noopener noreferrer" className="flex items-center justify-center gap-2 rounded-xl bg-[#0b0b10] px-4 py-3 text-sm font-semibold text-white">
                <Download className="size-4" /> Download {d.name}
              </a>
            ))}
          </div>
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
