import { Checkbox, Field, Label, SelectField } from "@/components/ui";

/** A coupon's values for the Edit form (dates are days in the account's time zone, YYYY-MM-DD). */
export type CouponDefaults = {
  code: string;
  kind: string;
  /** Percent, or the amount in the main unit (500 for ₹500). */
  value: number;
  currency: string | null;
  productIds: string[];
  maxRedemptions: number | null;
  startsOn: string;
  expiresOn: string;
  oncePerCustomer: boolean;
};

/** The day a moment falls on in `timeZone`, as YYYY-MM-DD ("" for none). */
export function dayIn(date: Date | null, timeZone: string) {
  return date ? new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date) : "";
}

/**
 * New coupon and Edit coupon (docs/PAYMENTS.md "Coupons"): code, discount, products, use limits and dates.
 * `products` are the ones that can be ticked (active ones, plus any the coupon already names).
 */
export function CouponFields({ products, currencies, defaults }: { products: { id: string; label: string }[]; currencies: readonly string[]; defaults?: CouponDefaults }) {
  const d = defaults;
  return (
    <>
      <Field label="Code" name="code" required placeholder="DIWALI20" pattern="[A-Za-z0-9_\-]{3,30}" hint="letters, numbers, - or _" autoComplete="off" defaultValue={d?.code} />
      <div className="grid grid-cols-3 gap-3">
        <SelectField label="Discount" name="kind" defaultValue={d?.kind ?? "percent"}>
          <option value="percent">% off</option>
          <option value="fixed">Amount off</option>
        </SelectField>
        <Field label="Value" name="value" type="number" min={1} step="0.01" required placeholder="20" defaultValue={d?.value} />
        <SelectField label="Currency" name="currency" defaultValue={d?.currency ?? "INR"}>
          {currencies.map((c) => <option key={c}>{c}</option>)}
        </SelectField>
      </div>
      <p className="-mt-2 text-xs text-muted">The currency is only used for an amount off, and the coupon then works only on products in that currency.</p>
      {products.length ? (
        <div>
          <Label hint="only these products are discounted; none ticked = the whole order">Works on</Label>
          <div className="grid max-h-40 gap-1.5 overflow-y-auto rounded-lg border border-line p-2.5">
            {products.map((p) => <Checkbox key={p.id} name="productIds" value={p.id} label={p.label} defaultChecked={d?.productIds.includes(p.id)} />)}
          </div>
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Starts on" name="startsOn" type="date" hint="optional" defaultValue={d?.startsOn} />
        <Field label="Valid until" name="expiresOn" type="date" hint="optional" defaultValue={d?.expiresOn} />
      </div>
      <Field label="Max uses" name="maxRedemptions" type="number" min={1} step={1} hint="optional, in all" placeholder="Unlimited" defaultValue={d?.maxRedemptions ?? undefined} />
      <Checkbox name="oncePerCustomer" label="Once per customer (one paid order per email address)" defaultChecked={d?.oncePerCustomer} />
      <p className="text-xs text-muted">A coupon can&apos;t leave less than ₹1 / $1 to pay; one that takes the whole order off makes it free. Subscriptions and instalments don&apos;t take coupons.</p>
    </>
  );
}
