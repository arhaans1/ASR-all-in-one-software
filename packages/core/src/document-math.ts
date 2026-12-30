/**
 * Browser-safe: proposal, estimate, contract and invoice basics (docs/DOCUMENTS.md) and the line maths, the same as the
 * database's app.document_lines (which is what's saved), so the editor can show totals as you type.
 */

/** What a document can be in (the same as products: CURRENCIES in payments.ts). */
export const DOCUMENT_CURRENCIES = ["INR", "USD", "EUR", "GBP", "AED", "SGD", "AUD"] as const;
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
  /** Proposals and estimates: the client ticks it or not; unticked, it isn't in the totals. */
  optional?: boolean;
  /** An optional line's starting tick (and the client's choice once they've picked). */
  selected?: boolean;
  /** Proposals and estimates: the client picks the quantity, from 1 to maxQty (1000 when unset). */
  qtyEditable?: boolean;
  maxQty?: number | null;
};

/** Kinds that can have optional lines and quantities the client picks. */
export const CHOICE_KINDS: readonly DocumentKind[] = ["proposal", "estimate"];
/** The highest quantity a client can pick when the line has no maximum. */
export const DEFAULT_MAX_QTY = 1000;

type LineFlags = { optional?: true; selected?: boolean; qtyEditable?: true; maxQty?: number | null };

export type ComputedLine = Required<Omit<LineInput, "productId" | "optional" | "selected" | "qtyEditable" | "maxQty">> & LineFlags & {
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
    const flags: LineFlags = {};
    if (l.optional) Object.assign(flags, { optional: true, selected: Boolean(l.selected) });
    if (l.qtyEditable) Object.assign(flags, { qtyEditable: true, maxQty: l.maxQty ?? null });
    out.push({ productId: l.productId ?? null, name: l.name, description: l.description ?? null, hsnSac: l.hsnSac ?? null, qty, unitPrice: l.unitPrice, rate, amount, cgst, sgst, igst, total: amount + tax, ...flags });
    if (l.optional && !l.selected) continue;
    t.subtotal += amount;
    t.cgst += cgst;
    t.sgst += sgst;
    t.igst += igst;
  }
  t.total = t.subtotal + t.cgst + t.sgst + t.igst;
  return { lines: out, totals: t };
}

/** The client's pick for one line on the signed link: ticked or not (optional lines), and a quantity (when theirs to pick). */
export type LineChoice = { selected?: boolean; qty?: number };

/** Whether a document's lines leave anything for the client to choose. */
export const hasChoices = (lines: Pick<LineInput, "optional" | "qtyEditable">[]) => lines.some((l) => l.optional || l.qtyEditable);

/**
 * The lines with the client's choices applied, the same as the database's app.document_chosen_lines when they accept:
 * unticked optional lines are dropped, chosen quantities set and the flags removed. Throws on a quantity out of range.
 */
export function applyChoices<L extends LineInput>(lines: L[], choices: (LineChoice | null | undefined)[] | null): Omit<L, "optional" | "selected" | "qtyEditable" | "maxQty">[] {
  if (choices && choices.length !== lines.length) throw new Error("this page is out of date: reload it and choose again");
  const out: Omit<L, "optional" | "selected" | "qtyEditable" | "maxQty">[] = [];
  lines.forEach((l, i) => {
    const c = choices?.[i] ?? null;
    const { optional, selected, qtyEditable, maxQty, ...rest } = l;
    if (optional && !(c && c.selected !== undefined ? c.selected : selected)) return;
    let qty = l.qty;
    if (qtyEditable && c?.qty !== undefined) {
      const max = maxQty ?? DEFAULT_MAX_QTY;
      if (!Number.isInteger(c.qty) || c.qty < 1 || c.qty > max) throw new Error(`pick a quantity from 1 to ${max}`);
      qty = c.qty;
    }
    out.push({ ...rest, qty });
  });
  return out;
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

/** One part of an invoice's payment schedule as typed: a share of the total due by a date. */
export type ScheduleItem = { percent: number; dueDate: string; label?: string | null };
/** A part with its amount (paise) and what's left of it after the payments so far. */
export type SchedulePart = ScheduleItem & { amount: number; left: number };

/**
 * The parts of a schedule with their amounts (the last part takes the rounding) and what's left of each, filling parts
 * in order with what's been paid. The same as the database's app.document_schedule.
 */
export function scheduleParts(total: number, schedule: ScheduleItem[] | null | undefined, paid: number): SchedulePart[] | null {
  if (!schedule?.length) return null;
  let sum = 0;
  return schedule.map((s, i) => {
    const amount = i === schedule.length - 1 ? total - sum : round((total * s.percent) / 100);
    sum += amount;
    return { ...s, label: s.label ?? null, amount, left: Math.max(0, Math.min(amount, sum - paid)) };
  });
}

/** What the client pays now: the next unpaid part of the schedule, else what's left (app.document_due_now). */
export function dueNow(total: number, schedule: ScheduleItem[] | null | undefined, paid: number) {
  const balance = Math.max(0, total - paid);
  const next = scheduleParts(total, schedule, paid)?.find((p) => p.left > 0);
  return next ? Math.min(balance, next.left) : balance;
}

type DueDoc = { kind: string; status: string; paidAt: unknown; total: number; dueDate: string | null; paymentSchedule?: ScheduleItem[] | null; amountPaid: number };

/** When a sent, unpaid invoice is next due: its next unpaid schedule part's date, or its due date (null: not due). */
export function nextDueDate(d: DueDoc): string | null {
  if (d.kind !== "invoice" || d.paidAt || (d.status !== "sent" && d.status !== "viewed")) return null;
  const parts = scheduleParts(d.total, d.paymentSchedule, d.amountPaid);
  if (parts) return parts.find((p) => p.left > 0)?.dueDate ?? null;
  return d.dueDate;
}

/** Today's date in India (YYYY-MM-DD). */
export const todayInIndia = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

/** A sent, unpaid invoice whose next due date has passed. */
export function isOverdue(d: DueDoc, today = todayInIndia()) {
  const due = nextDueDate(d);
  return Boolean(due && due < today);
}

/** Fields the client fills in on a proposal, estimate or contract (docs/DOCUMENTS.md "Fields for the client"). */
export const DOCUMENT_FIELD_TYPES = ["text", "long_text", "date", "number", "checkbox", "initials"] as const;
export const DOCUMENT_FIELD_LABELS: Record<(typeof DOCUMENT_FIELD_TYPES)[number], string> = {
  text: "Short answer",
  long_text: "Long answer",
  date: "Date",
  number: "Number",
  checkbox: "Box to tick",
  initials: "Initials",
};
