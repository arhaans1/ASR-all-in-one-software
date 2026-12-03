import { billingEvery, formatMoney, getPublicProduct, PAYMENT_PROVIDERS, priceLabel } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { CheckoutForm } from "@/components/checkout-form";

export const dynamic = "force-dynamic";
const load = cache((id: string) => withService(getDatabase(), (tx) => getPublicProduct(tx, id)));

export async function generateMetadata({ params }: { params: Promise<{ productId: string }> }): Promise<Metadata> {
  const p = await load((await params).productId);
  return p ? { title: { absolute: `${p.name} · ${p.businessName}` }, robots: { index: false } } : {};
}

/** Public checkout: buyer details, then the client's Razorpay / Stripe payment page. */
export default async function CheckoutPage({ params, searchParams }: { params: Promise<{ productId: string }>; searchParams: Promise<{ coupon?: string | string[] }> }) {
  const p = await load((await params).productId);
  const sp = await searchParams;
  // A link like /pay/<id>?coupon=DIWALI20 fills in the code (it's still checked on the server).
  const couponParam = typeof sp.coupon === "string" && /^[A-Za-z0-9_-]{3,30}$/.test(sp.coupon) ? sp.coupon.toUpperCase() : "";
  if (!p) notFound();
  const color = p.branding.primaryColor && /^#[0-9a-f]{6}$/i.test(p.branding.primaryColor) ? p.branding.primaryColor : "#4f46e5";
  const price = priceLabel(p.amount, p.currency, p.billing);
  // What each payment comes to: GST is added to exclusive prices.
  const charge = p.gst?.charge ?? p.amount;
  const each = formatMoney(charge, p.currency);
  const gstNote = p.gst ? (p.gst.inclusive ? `Includes ${p.gst.rate}% GST` : `+ ${p.gst.rate}% GST (${formatMoney(p.gst.tax, p.currency)}): ${each} in all`) : null;
  const every = p.billing.interval ? billingEvery(p.billing.interval, p.billing.intervalCount ?? 1) : "";
  const recurring =
    p.billing.billing === "subscription" && p.trialDays > 0
      ? {
          payLabel: `Start your ${p.trialDays}-day free trial`,
          note: `Nothing to pay today. After ${p.trialDays} days you're charged ${each}, then ${each} ${every} until you cancel. Cancel before the trial ends and you won't be charged.${
            p.provider === "razorpay" ? " Razorpay may check your card or UPI with a small amount that is refunded." : ""
          }`,
        }
      : p.billing.billing === "subscription"
      ? { payLabel: `Subscribe for ${priceLabel(charge, p.currency, p.billing)}`, note: `You pay ${each} now, then ${each} ${every} until you cancel.` }
      : p.billing.billing === "instalments"
        ? {
            payLabel: `Pay the first instalment of ${each}`,
            note: `${p.billing.instalmentCount} payments of ${each} in all: one now, then ${every}. They're charged automatically.`,
          }
        : null;
  return (
    <main className="min-h-screen bg-[#f6f6f8] px-4 py-10 text-[#0b0b10] sm:py-16">
      <div className="mx-auto w-full max-w-md rounded-3xl bg-white p-6 shadow-sm ring-1 ring-black/5 sm:p-8">
        <p className="text-sm text-black/50">{p.businessName}</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight">{p.name}</h1>
        {p.description ? <p className="mt-2 text-[15px] whitespace-pre-line text-black/70">{p.description}</p> : null}
        {p.billing.billing === "subscription" && p.trialDays > 0 ? (
          <p className="mt-4 inline-block rounded-full bg-emerald-50 px-3 py-1 text-sm font-semibold text-emerald-700">{p.trialDays}-day free trial</p>
        ) : null}
        <p className={p.billing.billing === "subscription" && p.trialDays > 0 ? "mt-2 text-3xl font-bold" : "mt-4 text-3xl font-bold"}>{price}</p>
        {gstNote ? <p className="mt-1 text-sm text-black/60">{gstNote}</p> : null}
        <div className="mt-6">
          {p.ready ? (
            <CheckoutForm
              productId={p.id}
              amount={charge}
              currency={p.currency}
              quoteOnLoad={!!p.gst && !p.gst.inclusive}
              color={color}
              bump={p.bump}
              hasCoupons={p.hasCoupons || !!couponParam}
              initialCoupon={couponParam}
              payLabel={recurring?.payLabel}
              recurringNote={recurring?.note}
            />
          ) : (
            <p className="rounded-xl bg-black/5 p-5 text-center text-sm text-black/60">This product isn't available for purchase right now.</p>
          )}
        </div>
        <p className="mt-5 text-center text-xs text-black/40">Secure payment by {PAYMENT_PROVIDERS[p.provider]}</p>
      </div>
    </main>
  );
}
