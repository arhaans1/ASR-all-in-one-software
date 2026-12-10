/**
 * What the Order confirmation section shows (docs/FUNNELS.md "Order confirmation"). Kept apart from the database code
 * so the page renderer (a client component) can import it.
 */
export type OrderLine = { name: string; amount: number };
export type OrderConfirmation = {
  kind: "order" | "subscription";
  /** The first 8 characters of the order or subscription id, upper case. */
  number: string;
  paidAt: string;
  firstName: string | null;
  currency: string;
  /** The product, then the order bump (amounts in paise / cents, before GST when GST is added on top). */
  lines: OrderLine[];
  /** Upsells and downsells taken after it. */
  offers: OrderLine[];
  discount: number;
  couponCode: string | null;
  tax: number;
  total: number;
  /** Subscriptions and instalment plans. */
  billing?: { kind: string; interval: string | null; intervalCount: number | null; totalCount: number | null; trialEndsAt: string | null };
};

/** What the editor and preview show in place of a real order. */
export const SAMPLE_ORDER: OrderConfirmation = {
  kind: "order",
  number: "A1B2C3D4",
  paidAt: "2026-01-15T10:30:00.000Z",
  firstName: "Priya",
  currency: "INR",
  lines: [
    { name: "Your product", amount: 199900 },
    { name: "Order bump", amount: 49900 },
  ],
  offers: [],
  discount: 0,
  couponCode: null,
  tax: 0,
  total: 249800,
};

/** "₹1,999.00" from 199900 paise; the bare number for a currency code Intl doesn't know. */
export function orderMoney(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(amount / 100);
  } catch {
    return `${currency} ${(amount / 100).toFixed(2)}`;
  }
}

/** The section's heading with {{first_name}} filled in ("there" when the checkout had no name). */
export function orderHeading(heading: string, firstName: string | null) {
  return heading.replace(/\{\{\s*first_name\s*\}\}/g, firstName?.trim() || "there");
}
