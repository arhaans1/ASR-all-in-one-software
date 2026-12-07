"use client";

import { Loader2, Lock, Minus, Plus, Tag } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { PhoneInput } from "@/components/forms/phone-input";
import { openRazorpayCheckout, type RazorpayOptions } from "@/lib/razorpay-checkout";
import { browserTracking } from "@/lib/tracker-client";

const inputCls = "mt-1.5 w-full rounded-xl border border-black/15 bg-white px-3.5 py-2.5 text-[15px] outline-none focus:border-[var(--cp)] focus:ring-2 focus:ring-[var(--cp)]/25";

export type CheckoutBump = { name: string; amount: number; headline: string | null; description: string | null };
type Quote = { subtotal: number; bumpAmount: number; discount: number; amount: number; currency: string; couponCode: string | null; couponError: string | null; tax?: number; quantity?: number };

const money = (amount: number, currency: string) => new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(amount / 100);

/**
 * Buyer details, the order bump tick-box and a coupon box. Prices shown here come from the server
 * (/api/pay/<id>/quote), which also prices the real checkout; nothing here sets a price.
 */
const COUNTRIES = [
  ["IN", "India"],
  ["AE", "United Arab Emirates"],
  ["AU", "Australia"],
  ["CA", "Canada"],
  ["GB", "United Kingdom"],
  ["NP", "Nepal"],
  ["SG", "Singapore"],
  ["LK", "Sri Lanka"],
  ["US", "United States"],
] as const;

const addressFrom = (fd: FormData) => Object.fromEntries(["line1", "line2", "city", "state", "postalCode", "country"].map((k) => [k, String(fd.get(k) ?? "")]));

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
  collectAddress = false,
  quantityMax = null,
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
  /** Ask for a shipping address (docs/PAYMENTS.md "Shipping address"). */
  collectAddress?: boolean;
  /** The buyer chooses how many, up to this (docs/PAYMENTS.md "Quantity"; null: always 1). */
  quantityMax?: number | null;
}) {
  const [busy, setBusy] = useState(false);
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
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/pay/${productId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: fd.get("name"), email: prefill?.email ?? fd.get("email"), phone: fd.get("phone"), ...(collectAddress ? { address: addressFrom(fd) } : {}), quantity: qty, bump: withBump, coupon: applied, back, tracking: browserTracking() }),
      });
      const body = (await res.json().catch(() => ({}))) as { url?: string; razorpay?: RazorpayOptions; error?: string };
      if (res.ok && body.razorpay && (await openRazorpayCheckout(body.razorpay, () => setBusy(false)))) return;
      if (res.ok && body.url) {
        window.location.href = body.url;
        return;
      }
      setError(body.error ?? "Couldn't start the payment. Please try again.");
    } catch {
      setError("Couldn't start the payment. Check your connection.");
    }
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="space-y-4" style={{ "--cp": color } as React.CSSProperties}>
      <label className="block text-sm font-medium">Your name<input name="name" required autoComplete="name" defaultValue={prefill?.name} className={inputCls} /></label>
      {prefill ? (
        <p className="text-sm">
          <span className="font-medium">Email</span>
          <span className="mt-1.5 block rounded-xl bg-black/5 px-3.5 py-2.5 text-[15px] text-black/70">{prefill.email}</span>
          <span className="mt-1 block text-xs text-black/50">Access is added to this account.</span>
        </p>
      ) : (
        <label className="block text-sm font-medium">Email<input name="email" type="email" required autoComplete="email" className={inputCls} /></label>
      )}
      <PhoneInput id="co-phone" label="Phone" inputClassName={inputCls} />
      {collectAddress ? (
        <fieldset data-shipping-address className="space-y-3">
          <legend className="mb-1 text-sm font-semibold">Shipping address</legend>
          <label className="block text-sm font-medium">Address<input name="line1" required maxLength={200} autoComplete="address-line1" placeholder="House no., street" className={inputCls} /></label>
          <label className="block text-sm font-medium">Area or landmark <span className="font-normal text-black/50">(optional)</span><input name="line2" maxLength={200} autoComplete="address-line2" className={inputCls} /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm font-medium">City<input name="city" required maxLength={100} autoComplete="address-level2" className={inputCls} /></label>
            <label className="block text-sm font-medium">State<input name="state" required maxLength={100} autoComplete="address-level1" className={inputCls} /></label>
            <label className="block text-sm font-medium">PIN code<input name="postalCode" required maxLength={20} autoComplete="postal-code" inputMode="numeric" className={inputCls} /></label>
            <label className="block text-sm font-medium">
              Country
              <select name="country" defaultValue="IN" autoComplete="country" className={inputCls}>
                {COUNTRIES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </select>
            </label>
          </div>
        </fieldset>
      ) : null}

      {maxQty > 1 ? (
        <div data-quantity className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium" id="co-qty-label">Quantity</span>
          <div className="flex items-center rounded-xl border border-black/15 bg-white" role="group" aria-labelledby="co-qty-label">
            <button type="button" aria-label="One less" disabled={qty <= 1} onClick={() => changeQty(qty - 1)} className="grid size-10 place-items-center rounded-l-xl disabled:opacity-30">
              <Minus className="size-4" />
            </button>
            <input
              aria-label="Quantity"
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
            {bump.description ? <span className="mt-1 block whitespace-pre-line text-black/70">{bump.description}</span> : null}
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
                className="shrink-0 rounded-xl border border-black/15 px-4 text-sm font-medium disabled:opacity-50"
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
        <dl className="space-y-1 rounded-xl bg-black/[0.03] p-4 text-sm">
          <div className="flex justify-between"><dt className="text-black/60">Subtotal</dt><dd>{money(quote.subtotal, quote.currency)}</dd></div>
          {quote.discount > 0 ? <div className="flex justify-between text-green-700"><dt>Coupon {quote.couponCode}</dt><dd>−{money(quote.discount, quote.currency)}</dd></div> : null}
          {(quote.tax ?? 0) > 0 ? <div className="flex justify-between"><dt className="text-black/60">GST</dt><dd>{money(quote.tax!, quote.currency)}</dd></div> : null}
          <div className="flex justify-between font-semibold"><dt>Total</dt><dd>{money(quote.amount, quote.currency)}</dd></div>
        </dl>
      ) : null}

      {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
      <button type="submit" disabled={busy || quoting} className="inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 font-semibold text-white disabled:opacity-60" style={{ backgroundColor: color }}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Lock className="size-4" />} {payLabel ?? (total === 0 ? "Get it free" : `Pay ${money(total, currency)}`)}
      </button>
      {recurringNote ? <p className="text-center text-xs text-black/50">{recurringNote}</p> : null}
    </form>
  );
}
