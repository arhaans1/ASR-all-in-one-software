/**
 * Browser-safe: proposal, estimate, contract and invoice basics (docs/DOCUMENTS.md) and the line maths, the same as the
 * database's app.document_lines (which is what's saved), so the editor can show totals as you type.
 */

export const DOCUMENT_KINDS = ["proposal", "estimate", "contract", "invoice"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const DOCUMENT_STATUSES = ["draft", "sent", "viewed", "accepted", "declined", "signed", "paid", "void"] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const KIND_LABEL: Record<DocumentKind, string> = { proposal: "Proposal", estimate: "Estimate", contract: "Contract", invoice: "Invoice" };
export const KIND_PLURAL: Record<DocumentKind, string> = { proposal: "Proposals", estimate: "Estimates", contract: "Contracts", invoice: "Invoices" };

export const STATUS_LABEL: Record<DocumentStatus, string> = {
  draft: "Draft",
  sent: "Sent",
  viewed: "Viewed",
  accepted: "Accepted",
  declined: "Declined",
  signed: "Signed",
  paid: "Paid",
  void: "Void",
};

/** What a document can become: proposal → estimate → contract → invoice (skipping steps is fine). */
export const CONVERTS_TO: Record<DocumentKind, DocumentKind[]> = {
  proposal: ["estimate", "contract", "invoice"],
  estimate: ["contract", "invoice"],
  contract: ["invoice"],
  invoice: [],
};

export const PAYMENT_METHODS = ["bank", "upi", "cash", "cheque", "razorpay", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  bank: "Bank transfer",
  upi: "UPI",
  cash: "Cash",
  cheque: "Cheque",
  razorpay: "Razorpay",
  other: "Other",
};

/** Common GST rates for the line picker (any whole percent from 0 to 40 is accepted). */
export const GST_RATES = [0, 5, 12, 18, 28] as const;

export type LineInput = {
  productId?: string | null;
  name: string;
  description?: string | null;
  hsnSac?: string | null;
  qty: number;
  /** Before GST, in the smallest unit (paise). */
  unitPrice: number;
  rate: number;
};

export type ComputedLine = Required<Omit<LineInput, "productId">> & {
  productId: string | null;
  amount: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
};

export type Totals = { subtotal: number; cgst: number; sgst: number; igst: number; total: number };

/** Postgres rounds halves away from zero; so does this (for the non-negative amounts here). */
const round = (n: number) => Math.round(n);

/**
 * Each line's amount and GST, and the totals: CGST + SGST when the place of supply is the seller's state (or either is
 * unknown), IGST otherwise; no tax on non-GST documents.
 */
export function computeLines(lines: LineInput[], gstMode: "gst" | "non_gst", sellerState: string | null, placeOfSupply: string | null) {
  const intra = !placeOfSupply || !sellerState || placeOfSupply === sellerState;
  const out: ComputedLine[] = [];
  const t: Totals = { subtotal: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
  for (const l of lines) {
    const qty = Math.round(l.qty * 1000) / 1000;
    const rate = gstMode === "gst" ? l.rate : 0;
    const amount = round(qty * l.unitPrice);
    const tax = round((amount * rate) / 100);
    const cgst = intra ? Math.floor(tax / 2) : 0;
    const sgst = intra ? tax - Math.floor(tax / 2) : 0;
    const igst = intra ? 0 : tax;
    out.push({ productId: l.productId ?? null, name: l.name, description: l.description ?? null, hsnSac: l.hsnSac ?? null, qty, unitPrice: l.unitPrice, rate, amount, cgst, sgst, igst, total: amount + tax });
    t.subtotal += amount;
    t.cgst += cgst;
    t.sgst += sgst;
    t.igst += igst;
  }
  t.total = t.subtotal + t.cgst + t.sgst + t.igst;
  return { lines: out, totals: t };
}

/** A GST-inclusive price worked back to the price before GST (products priced "GST included"). */
export const exclusivePrice = (amount: number, rate: number) => (rate > 0 ? round((amount * 100) / (100 + rate)) : amount);

/** What a recurring estimate or contract bills (app.document_recurring): its subscription or instalment products. */
export type DocumentRecurring =
  | {
      billing: "subscription" | "instalments";
      interval: "week" | "month" | "year";
      intervalCount: number;
      /** Instalments: the number of charges. Null: until cancelled. */
      totalCount: number | null;
      /** Each charge (the recurring lines with GST), in paise. */
      amount: number;
      /** One-time lines, added to the first charge only. */
      oneTime: number;
      firstAmount: number;
      error?: undefined;
    }
  | { error: string };

/** "every month", "every 3 months", "every year". */
export function everyLabel(interval: string, count: number) {
  return count === 1 ? `every ${interval}` : `every ${count} ${interval}s`;
}
