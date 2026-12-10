import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { verifyThankYouRef } from "./meta-browser";
import type { OrderConfirmation, OrderLine } from "./order-summary";

export * from "./order-summary";

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Row = {
  sub_account_id: string;
  kind: "order" | "subscription";
  number: string;
  paid_at: string;
  first_name: string | null;
  currency: string;
  lines: OrderLine[];
  offers: OrderLine[];
  discount: number;
  coupon_code: string | null;
  tax: number;
  total: number;
  billing?: string;
  interval?: string | null;
  interval_count?: number | null;
  total_count?: number | null;
  trial_ends_at?: string | null;
};

/**
 * The buyer's order on the thank-you page a payment sends them to (docs/FUNNELS.md "Order confirmation"). The page only
 * has the signed thank-you reference (`asr_ty`) the checkout added to the address, so the browser can't pick an order;
 * the summary shows only a payment of the page's own client account made in the last two days, and only the buyer's first name.
 */
/** The order behind a thank-you reference, for a page of `pageSubAccountId` (`run` is withService); null otherwise. */
export async function thankYouOrder(run: Runner, ref: unknown, pageSubAccountId: string): Promise<OrderConfirmation | null> {
  const v = verifyThankYouRef(ref);
  if (!v) return null;
  const [row] = await run((tx) => tx.execute<{ o: Row | null }>(sql`select app.thankyou_order(${v.kind}, ${v.id}::uuid) as o`));
  const o = row?.o;
  if (!o || o.sub_account_id !== pageSubAccountId) return null;
  const line = (l: OrderLine) => ({ name: String(l.name), amount: Number(l.amount) || 0 });
  return {
    kind: o.kind,
    number: o.number,
    paidAt: o.paid_at,
    firstName: o.first_name,
    currency: o.currency,
    lines: (o.lines ?? []).map(line),
    offers: (o.offers ?? []).map(line),
    discount: Number(o.discount) || 0,
    couponCode: o.coupon_code,
    tax: Number(o.tax) || 0,
    total: Number(o.total) || 0,
    ...(o.kind === "subscription"
      ? { billing: { kind: o.billing ?? "subscription", interval: o.interval ?? null, intervalCount: o.interval_count ?? null, totalCount: o.total_count ?? null, trialEndsAt: o.trial_ends_at ?? null } }
      : {}),
  };
}
