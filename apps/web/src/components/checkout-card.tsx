import { billingEvery, formatMoney, PAYMENT_PROVIDERS, priceLabel, type getPublicProduct } from "@asr/core";
import { CheckoutForm, type CheckoutHandoffPrefill, type CheckoutPlanFor } from "@/components/checkout-form";
import type { CheckoutLook } from "@/lib/checkout-look";

type PublicProduct = NonNullable<Awaited<ReturnType<typeof getPublicProduct>>>;

/** What a buyer sees when the product can't be bought (getPublicProduct's `unavailable`). */
const UNAVAILABLE: Record<NonNullable<PublicProduct["unavailable"]>, string> = {
  no_gateway: "Payments aren't set up for this checkout yet, so it can't take orders right now. Please contact the business, or try again later.",
  inactive: "This product isn't available for purchase right now.",
  no_webhook: "This subscription can't be bought right now: the business still has to finish setting up its payments.",
};

/**
 * The checkout card: product, price (GST, trial, instalments) and the buyer form. Used by the public
 * /pay page and by the member portal's buy page (signed-in member, comes back to the portal).
 */
/** A payment option on the checkout (docs/PAYMENTS.md "Payment options"): each opens that product's own checkout. */
export type CheckoutChoiceLink = { productId: string; label: string; price: string; current: boolean; href: string };

/**
 * A client plan paid for an existing client account (the signed `?for=` link; docs/HIERARCHY.md "Paying for an existing
 * account"): the account it's for, or only why the link can't be used.
 */
export type CheckoutPlanForView = (CheckoutPlanFor & { accountName: string; currentPlanName: string | null; problem: string | null }) | { problem: string };

export function CheckoutCard({ p, couponParam = "", back, prefill, look, phoneCountry, handoff, choices = [], planFor }: { p: PublicProduct; couponParam?: string; back?: string; prefill?: { name: string; email: string }; look?: CheckoutLook | null; phoneCountry?: string | null; handoff?: CheckoutHandoffPrefill; choices?: CheckoutChoiceLink[]; planFor?: CheckoutPlanForView }) {
  return (
    <main className="min-h-screen bg-[var(--ck-bg,#f6f6f8)] px-4 py-10 text-[var(--ck-text,#0b0b10)] sm:py-16" style={look?.style}>
      {look?.fontHrefs.map((href) => <link key={href} rel="stylesheet" href={href} precedence="default" />)}
      {back ? (
        <a href={back} className="mx-auto mb-3 block w-full max-w-md text-sm text-[var(--ck-back,rgb(0_0_0/0.6))] hover:underline">
          ← Back
        </a>
      ) : null}
      <CheckoutPanel p={p} couponParam={couponParam} back={back} prefill={prefill} color={look?.color} phoneCountry={phoneCountry} handoff={handoff} choices={choices} planFor={planFor} />
    </main>
  );
}

/**
 * The white checkout card on its own: the /pay page's, and the "Order form" page section's (`embedded`: a smaller
 * product heading, as the page around it has its own).
 */
export function CheckoutPanel({ p, couponParam = "", back, prefill, embedded = false, color: themeColor, phoneCountry, handoff, choices = [], planFor }: { p: PublicProduct; couponParam?: string; back?: string; prefill?: { name: string; email: string }; embedded?: boolean; color?: string; phoneCountry?: string | null; handoff?: CheckoutHandoffPrefill; choices?: CheckoutChoiceLink[]; planFor?: CheckoutPlanForView }) {
  // A funnel's checkout takes the funnel page's brand colour (lib/checkout-look.ts); otherwise the account's.
  const color = themeColor ?? (p.branding.primaryColor && /^#[0-9a-f]{6}$/i.test(p.branding.primaryColor) ? p.branding.primaryColor : "#4f46e5");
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
  const Title = embedded ? "h3" : "h1";
  return (
    <>
      <div data-checkout-panel={p.id} className="mx-auto w-full max-w-md rounded-[var(--ck-card-r,1.5rem)] bg-[var(--ck-surface,#fff)] p-6 text-left text-[var(--ck-text,#0b0b10)] shadow-sm ring-1 ring-[var(--ck-ring,rgb(0_0_0/0.05))] sm:p-8">
        {embedded ? null : <p className="text-sm text-[var(--ck-muted,rgb(0_0_0/0.5))]">{p.businessName}</p>}
        <Title className={embedded ? "text-xl font-bold tracking-tight" : "mt-1 text-2xl font-bold tracking-tight text-[var(--ck-heading,inherit)] [font-family:var(--ck-heading-font,inherit)]"}>{p.name}</Title>
        {p.description ? <p className="mt-2 text-[15px] whitespace-pre-line text-[var(--ck-muted,rgb(0_0_0/0.7))]">{p.description}</p> : null}
        {planFor && "accountName" in planFor ? (
          <div data-plan-for className="mt-4 rounded-xl bg-[var(--ck-soft,rgb(0_0_0/0.05))] px-4 py-3 text-sm">
            <p className="font-semibold">Plan for {planFor.accountName}</p>
            <p className="mt-0.5 text-[var(--ck-muted,rgb(0_0_0/0.6))]">
              {planFor.currentPlanName ? `Now on ${planFor.currentPlanName}. ` : ""}This payment is for your existing account: no new account is created.
            </p>
          </div>
        ) : null}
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
                  <span className="block text-sm text-[var(--ck-muted,rgb(0_0_0/0.6))]">{c.price}</span>
                </span>
              </a>
            ))}
          </nav>
        ) : null}
        {p.billing.billing === "subscription" && p.trialDays > 0 ? (
          <p className="mt-4 inline-block rounded-full bg-emerald-50 px-3 py-1 text-sm font-semibold text-emerald-700">{p.trialDays}-day free trial</p>
        ) : null}
        <p className={p.billing.billing === "subscription" && p.trialDays > 0 ? "mt-2 text-3xl font-bold" : "mt-4 text-3xl font-bold"}>{price}</p>
        {gstNote ? <p className="mt-1 text-sm text-[var(--ck-muted,rgb(0_0_0/0.6))]">{gstNote}</p> : null}
        {p.stock && !p.stock.soldOut && p.stock.showLeft ? (
          <p data-stock-left className="mt-3 inline-block rounded-full bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-800">
            Only {p.stock.left} left
          </p>
        ) : null}
        <div className="mt-6">
          {p.stock?.soldOut ? (
            <p data-sold-out className="rounded-xl bg-[var(--ck-soft,rgb(0_0_0/0.05))] p-5 text-center text-sm font-medium text-[var(--ck-muted,rgb(0_0_0/0.7))]">
              Sold out. All {p.stock.limit} have been taken.
            </p>
          ) : planFor?.problem ? (
            <p data-plan-for-problem className="rounded-xl bg-[var(--ck-soft,rgb(0_0_0/0.05))] p-5 text-center text-sm text-[var(--ck-muted,rgb(0_0_0/0.7))]">
              {planFor.problem}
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
              quantityMax={p.stock ? Math.min(p.quantityMax ?? 1, Math.max(p.stock.left, 1)) : p.quantityMax}
              phoneRequired={p.phoneRequired}
              phoneCountry={phoneCountry}
              handoff={handoff}
              gateway={recurring ? undefined : p.provider}
              planFor={planFor && "token" in planFor ? { token: planFor.token, ownerName: planFor.ownerName, ownerEmail: planFor.ownerEmail } : undefined}
            />
          ) : (
            <p data-checkout-unavailable={p.unavailable ?? ""} className="rounded-xl bg-[var(--ck-soft,rgb(0_0_0/0.05))] p-5 text-center text-sm text-[var(--ck-muted,rgb(0_0_0/0.6))]">
              {UNAVAILABLE[p.unavailable ?? "inactive"]}
            </p>
          )}
        </div>
        {/* Only the gateway that will take the payment, and only once it's connected. */}
        {p.ready ? <p className="mt-5 text-center text-xs text-[var(--ck-muted,rgb(0_0_0/0.4))]">Secure payment by {PAYMENT_PROVIDERS[p.provider]}</p> : null}
      </div>
    </>
  );
}
