import { billingEvery, formatMoney, PAYMENT_PROVIDERS, priceLabel, type getPublicProduct } from "@asr/core";
import { CheckoutForm } from "@/components/checkout-form";

type PublicProduct = NonNullable<Awaited<ReturnType<typeof getPublicProduct>>>;

/**
 * The checkout card: product, price (GST, trial, instalments) and the buyer form. Used by the public
 * /pay page and by the member portal's buy page (signed-in member, comes back to the portal).
 */
/** A payment option on the checkout (docs/PAYMENTS.md "Payment options"): each opens that product's own checkout. */
export type CheckoutChoiceLink = { productId: string; label: string; price: string; current: boolean; href: string };

export function CheckoutCard({
  p,
  couponParam = "",
  back,
  prefill,
  choices = [],
}: {
  p: PublicProduct;
  couponParam?: string;
  back?: string;
  prefill?: { name: string; email: string };
  choices?: CheckoutChoiceLink[];
}) {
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
      {back ? (
        <a href={back} className="mx-auto mb-3 block w-full max-w-md text-sm text-black/60 hover:text-black">
          ← Back
        </a>
      ) : null}
      <div className="mx-auto w-full max-w-md rounded-3xl bg-white p-6 shadow-sm ring-1 ring-black/5 sm:p-8">
        <p className="text-sm text-black/50">{p.businessName}</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight">{p.name}</h1>
        {p.description ? <p className="mt-2 text-[15px] whitespace-pre-line text-black/70">{p.description}</p> : null}
        {choices.length > 1 ? (
          <nav data-payment-options aria-label="How to pay" className="mt-5 grid gap-2">
            {choices.map((c) => (
              <a
                key={c.productId}
                href={c.href}
                aria-current={c.current ? "page" : undefined}
                className={`flex items-center gap-3 rounded-xl px-4 py-3 text-left ring-1 transition ${c.current ? "bg-black/[0.03] ring-2" : "ring-black/10 hover:ring-black/30"}`}
                style={c.current ? { boxShadow: `inset 0 0 0 2px ${color}` } : undefined}
              >
                <span aria-hidden className="grid size-4 shrink-0 place-items-center rounded-full ring-1 ring-black/30">
                  {c.current ? <span className="size-2 rounded-full" style={{ background: color }} /> : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{c.label}</span>
                  <span className="block text-sm text-black/60">{c.price}</span>
                </span>
              </a>
            ))}
          </nav>
        ) : null}
        {p.billing.billing === "subscription" && p.trialDays > 0 ? (
          <p className="mt-4 inline-block rounded-full bg-emerald-50 px-3 py-1 text-sm font-semibold text-emerald-700">{p.trialDays}-day free trial</p>
        ) : null}
        <p className={p.billing.billing === "subscription" && p.trialDays > 0 ? "mt-2 text-3xl font-bold" : "mt-4 text-3xl font-bold"}>{price}</p>
        {gstNote ? <p className="mt-1 text-sm text-black/60">{gstNote}</p> : null}
        {p.stock && !p.stock.soldOut && p.stock.showLeft ? (
          <p data-stock-left className="mt-3 inline-block rounded-full bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-800">
            Only {p.stock.left} left
          </p>
        ) : null}
        <div className="mt-6">
          {p.stock?.soldOut ? (
            <p data-sold-out className="rounded-xl bg-black/5 p-5 text-center text-sm font-medium text-black/70">
              Sold out. All {p.stock.limit} have been taken.
            </p>
          ) : p.ready ? (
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
              back={back}
              prefill={prefill}
              collectAddress={p.collectAddress}
              quantityMax={p.stock ? Math.min(p.quantityMax ?? 1, Math.max(p.stock.left, 1)) : p.quantityMax}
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
