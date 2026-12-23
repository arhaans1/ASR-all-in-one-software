"use client";

import { Loader2, Lock, Minus, Plus, Tag } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { isCountryCode, type CountryCode } from "@asr/core/phone";
import { PhoneInput } from "@/components/forms/phone-input";
import { PayNotice, usePay } from "@/components/use-pay";
import { detailsToRestore, saveDetails, type SavedDetails } from "@/lib/checkout-details";
import { canReopen, PAY_FAILED_PARAM, payMessage, warmGateway, type StartedPayment } from "@/lib/checkout-popup";
import { openRazorpayCheckout, type RazorpayOptions } from "@/lib/razorpay-checkout";
import { browserTracking } from "@/lib/tracker-client";

const inputCls = "mt-1.5 w-full rounded-[var(--ck-btn-r,0.75rem)] border border-[var(--ck-border,rgb(0_0_0/0.15))] bg-[var(--ck-input,#fff)] text-[var(--ck-text,inherit)] px-3.5 py-2.5 text-[15px] outline-none focus:border-[var(--cp)] focus:ring-2 focus:ring-[var(--cp)]/25";

export type CheckoutBump = { name: string; amount: number; headline: string | null; description: string | null };
type Quote = { subtotal: number; bumpAmount: number; discount: number; amount: number; currency: string; couponCode: string | null; couponError: string | null; tax?: number; quantity?: number };

const money = (amount: number, currency: string) => new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(amount / 100);

/**
 * Buyer details, the order bump tick-box and a coupon box. Prices shown here come from the server
 * (/api/pay/<id>/quote), which also prices the real checkout; nothing here sets a price.
 */
/** Straight from a funnel's form: the signed hand-off and the details it filled in (the buyer can still change them). */
export type CheckoutHandoffPrefill = { token: string; name: string; email: string; phone: string };
/** A client plan paid for an existing account: the signed `?for=` token and its owner's details (they can change them). */
export type CheckoutPlanFor = { token: string; ownerName: string; ownerEmail: string };

export function CheckoutForm({
  productId,
  amount,
  currency,
  color,
  bump = null,
  hasCoupons = false,
  initialCoupon = "",
  payLabel,
  recurringNote,
  quoteOnLoad = false,
  back,
  prefill,
  quantityMax = null,
  phoneRequired = false,
  phoneCountry,
  handoff,
  planFor,
  gateway,
}: {
  productId: string;
  amount: number;
  currency: string;
  color: string;
  bump?: CheckoutBump | null;
  hasCoupons?: boolean;
  initialCoupon?: string;
  /** Subscriptions and instalments: the button text ("Subscribe for ₹999.00 / month") and what happens next. */
  payLabel?: string;
  recurringNote?: string;
  /** GST is added at checkout: ask the server for the total straight away. */
  quoteOnLoad?: boolean;
  /** Bought from the member portal: the page to come back to after paying. */
  back?: string;
  /** The signed-in member's details; the email is fixed so access goes to their account. */
  prefill?: { name: string; email: string };
  /** The buyer chooses how many, up to this (docs/PAYMENTS.md "Quantity"; null: always 1). */
  quantityMax?: number | null;
  /** The gateway needs the buyer's phone (PayU, Cashfree). */
  phoneRequired?: boolean;
  /** The country the phone field starts on (the client account's); unset: the visitor's. */
  phoneCountry?: string | null;
  handoff?: CheckoutHandoffPrefill;
  planFor?: CheckoutPlanFor;
  /** One-time payments: the gateway whose window opens on this page (its script is loaded as the buyer starts typing). */
  gateway?: string;
}) {
  const { start, busy, setBusy, notice, setNotice } = usePay(color);
  /** The payment already made for these details: a closed window opens the same one again, not a second order. */
  const last = useRef<{ key: string; at: number; p: StartedPayment } | null>(null);
  const [saved, setSaved] = useState<SavedDetails | null>(null);
  const from = handoff?.token ?? "";
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [withBump, setWithBump] = useState(false);
  const [couponOpen, setCouponOpen] = useState(!!initialCoupon);
  const [coupon, setCoupon] = useState(initialCoupon);
  const [applied, setApplied] = useState(""); // the code the current quote used
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const maxQty = quantityMax && quantityMax > 1 ? quantityMax : 1;
  const [qty, setQty] = useState(1);
  const qtyRef = useRef(1);
  const requoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const getQuote = async (nextBump: boolean, code: string) => {
    setQuoting(true);
    try {
      const res = await fetch(`/api/pay/${productId}/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bump: nextBump, coupon: code, quantity: qtyRef.current }) });
      const body = (await res.json().catch(() => ({}))) as Quote & { error?: string };
      if (res.ok) {
        setQuote(body);
        setApplied(body.couponCode ?? "");
        return body;
      }
      setQuote(null);
      setError(body.error ?? null);
    } catch {
      // Offline: the server prices the checkout anyway.
    } finally {
      setQuoting(false);
    }
    return null;
  };

  useEffect(() => {
    // Back from a payment that left the page and wasn't paid: everything as they left it.
    void detailsToRestore(productId, from).then((back) => {
      const typed = [...(form.current?.querySelectorAll<HTMLInputElement>("input[name=name], input[name=email]") ?? [])].some((i) => i.value !== i.defaultValue);
      if (!back || typed) return;
      setSaved(back);
      qtyRef.current = Math.min(Math.max(1, back.quantity), maxQty);
      setQty(qtyRef.current);
      setWithBump(back.bump && !!bump);
      if (back.coupon && !initialCoupon) {
        setCoupon(back.coupon);
        setCouponOpen(true);
      }
      if ((back.coupon && !initialCoupon) || back.bump || back.quantity > 1) void getQuote(back.bump && !!bump, initialCoupon || back.coupon);
    });
    const url = new URL(window.location.href);
    if (url.searchParams.get(PAY_FAILED_PARAM) === "failed") {
      setNotice({ text: payMessage("failed") });
      url.searchParams.delete(PAY_FAILED_PARAM);
      window.history.replaceState(window.history.state, "", url);
    }
    if (initialCoupon || quoteOnLoad) void getQuote(false, initialCoupon);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The quantity changed: the total is worked out here, and asked again from the server when a coupon or GST is in it. */
  const changeQty = (next: number) => {
    const n = Math.min(Math.max(1, next), maxQty);
    qtyRef.current = n;
    setQty(n);
    if (!quote) return;
    if (requoteTimer.current) clearTimeout(requoteTimer.current);
    requoteTimer.current = setTimeout(() => void getQuote(withBump, applied), 400);
  };

  const total = quote && (quote.quantity ?? 1) === qty ? quote.amount : amount * qty + (withBump && bump ? bump.amount : 0);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    // In a page's "Buy now" pop-up, Razorpay's subscription window can't be used under the pop-up's focus trap: go to its page.
    const inPopup = Boolean(e.currentTarget.closest("[role=dialog]"));
    const details = { name: String(fd.get("name") ?? ""), email: prefill?.email ?? String(fd.get("email") ?? ""), phone: String(fd.get("phone") ?? "") };
    const order = { ...details, quantity: qty, bump: withBump, coupon: applied, back, handoff: handoff?.token, for: planFor?.token };
    setError(null);
    await start(async () => {
      const key = JSON.stringify(order);
      if (last.current && last.current.key === key && Date.now() - last.current.at < 15 * 60_000 && canReopen(last.current.p)) return last.current.p;
      try {
        const res = await fetch(`/api/pay/${productId}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...order, popup: true, tracking: browserTracking() }),
        });
        const body = (await res.json().catch(() => ({}))) as Partial<StartedPayment> & { razorpay?: RazorpayOptions; error?: string };
        // Subscriptions: Razorpay's own window for a subscription (its hosted page is `url`).
        if (res.ok && body.razorpay && !inPopup && (await openRazorpayCheckout(body.razorpay, () => setBusy(false)))) return "opened";
        if (res.ok && body.url) {
          const p = body as StartedPayment;
          last.current = { key, at: Date.now(), p };
          // Kept only once there's a payment to come back from (not when the server refused these details).
          saveDetails(productId, { from, ...details, bump: withBump, coupon: applied, quantity: qty, orderId: p.orderId });
          return p;
        }
        setError(body.error ?? "Couldn't start the payment. Please try again.");
      } catch {
        setError("Couldn't start the payment. Check your connection.");
      }
      return null;
    });
  };

  return (
    <form ref={form} onSubmit={submit} onFocusCapture={() => warmGateway(gateway)} className="space-y-4" style={{ "--cp": color } as React.CSSProperties}>
      <label className="block text-sm font-medium">Your name<input key={saved ? "saved" : "new"} name="name" required autoComplete="name" defaultValue={saved?.name || (prefill?.name ?? handoff?.name ?? (planFor?.ownerName || undefined))} className={inputCls} /></label>
      {prefill ? (
        <p className="text-sm">
          <span className="font-medium">Email</span>
          <span className="mt-1.5 block rounded-xl bg-[var(--ck-soft,rgb(0_0_0/0.05))] px-3.5 py-2.5 text-[15px] text-[var(--ck-muted,rgb(0_0_0/0.7))]">{prefill.email}</span>
          <span className="mt-1 block text-xs text-[var(--ck-muted,rgb(0_0_0/0.5))]">Access is added to this account.</span>
        </p>
      ) : (
        <label className="block text-sm font-medium">Email<input key={saved ? "saved" : "new"} name="email" type="email" required autoComplete="email" defaultValue={saved?.email || (handoff?.email ?? (planFor?.ownerEmail || undefined))} className={inputCls} /></label>
      )}
      <PhoneInput key={saved ? "saved" : "new"} id="co-phone" label="Phone" inputClassName={inputCls} required={phoneRequired} defaultCountry={isCountryCode(phoneCountry) ? (phoneCountry!.toUpperCase() as CountryCode) : null} defaultValue={saved?.phone || handoff?.phone} />

      {maxQty > 1 ? (
        <div data-quantity className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium" id="co-qty-label">Quantity</span>
          <div className="flex items-center rounded-xl border border-black/15 bg-white">
            <button type="button" aria-label="One less" disabled={qty <= 1} onClick={() => changeQty(qty - 1)} className="grid size-10 place-items-center rounded-l-xl disabled:opacity-30">
              <Minus className="size-4" />
            </button>
            <input
              aria-labelledby="co-qty-label"
              name="quantity"
              inputMode="numeric"
              value={qty}
              onChange={(e) => changeQty(Number(e.target.value.replace(/\D/g, "")) || 1)}
              className="w-12 border-x border-black/15 py-2 text-center text-[15px] outline-none"
            />
            <button type="button" aria-label="One more" disabled={qty >= maxQty} onClick={() => changeQty(qty + 1)} className="grid size-10 place-items-center rounded-r-xl disabled:opacity-30">
              <Plus className="size-4" />
            </button>
          </div>
        </div>
      ) : null}

      {bump ? (
        <label className="flex cursor-pointer gap-3 rounded-xl border-2 border-dashed p-4" style={{ borderColor: color, backgroundColor: `${color}0d` }}>
          <input
            type="checkbox"
            className="mt-1 size-4 shrink-0"
            style={{ accentColor: color }}
            checked={withBump}
            onChange={(e) => {
              setWithBump(e.target.checked);
              void getQuote(e.target.checked, applied);
            }}
          />
          <span className="text-sm">
            <span className="block font-semibold">{bump.headline || `Yes, add ${bump.name} for ${money(bump.amount, currency)}`}</span>
            {bump.description ? <span className="mt-1 block whitespace-pre-line text-[var(--ck-muted,rgb(0_0_0/0.7))]">{bump.description}</span> : null}
            {bump.headline ? <span className="mt-1 block font-medium">+ {money(bump.amount, currency)}</span> : null}
          </span>
        </label>
      ) : null}

      {hasCoupons ? (
        couponOpen ? (
          <div>
            <div className="flex gap-2">
              <input
                aria-label="Coupon code"
                value={coupon}
                onChange={(e) => setCoupon(e.target.value.toUpperCase())}
                placeholder="Coupon code"
                maxLength={30}
                className={`${inputCls} mt-0 uppercase`}
              />
              <button
                type="button"
                disabled={quoting || !coupon.trim()}
                onClick={() => void getQuote(withBump, coupon.trim())}
                className="shrink-0 rounded-[var(--ck-btn-r,0.75rem)] border border-[var(--ck-border,rgb(0_0_0/0.15))] px-4 text-sm font-medium disabled:opacity-50"
              >
                {quoting ? <Loader2 className="size-4 animate-spin" /> : "Apply"}
              </button>
            </div>
            {quote?.couponError ? <p className="mt-1.5 text-sm text-red-600">{quote.couponError}</p> : null}
            {quote?.couponCode ? (
              <p className="mt-1.5 flex items-center gap-1.5 text-sm text-green-700">
                <Tag className="size-3.5" /> {quote.couponCode}: {money(quote.discount, quote.currency)} off
              </p>
            ) : null}
          </div>
        ) : (
          <button type="button" onClick={() => setCouponOpen(true)} className="text-sm font-medium underline underline-offset-2 opacity-70">
            Have a coupon code?
          </button>
        )
      ) : null}

      {quote && (quote.quantity ?? 1) === qty && (quote.discount > 0 || quote.bumpAmount > 0 || (quote.tax ?? 0) > 0) ? (
        <dl className="space-y-1 rounded-xl bg-[var(--ck-soft,rgb(0_0_0/0.03))] p-4 text-sm">
          <div className="flex justify-between"><dt className="text-[var(--ck-muted,rgb(0_0_0/0.6))]">Subtotal</dt><dd>{money(quote.subtotal, quote.currency)}</dd></div>
          {quote.discount > 0 ? <div className="flex justify-between text-green-700"><dt>Coupon {quote.couponCode}</dt><dd>−{money(quote.discount, quote.currency)}</dd></div> : null}
          {(quote.tax ?? 0) > 0 ? <div className="flex justify-between"><dt className="text-[var(--ck-muted,rgb(0_0_0/0.6))]">GST</dt><dd>{money(quote.tax!, quote.currency)}</dd></div> : null}
          <div className="flex justify-between font-semibold"><dt>Total</dt><dd>{money(quote.amount, quote.currency)}</dd></div>
        </dl>
      ) : null}

      {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
      <PayNotice notice={notice} />
      <button type="submit" disabled={busy || quoting} className="inline-flex w-full items-center justify-center gap-2 rounded-[var(--ck-btn-r,0.75rem)] px-5 py-3 font-semibold text-[var(--ck-btn-text,#fff)] disabled:opacity-60" style={{ background: `var(--ck-btn-bg, ${color})` }}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Lock className="size-4" />} {payLabel ?? (total === 0 ? "Get it free" : `Pay ${money(total, currency)}`)}
      </button>
      {recurringNote ? <p className="text-center text-xs text-[var(--ck-muted,rgb(0_0_0/0.5))]">{recurringNote}</p> : null}
    </form>
  );
}
