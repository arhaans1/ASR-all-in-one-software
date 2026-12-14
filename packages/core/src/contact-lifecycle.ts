/**
 * Lifecycle stage (docs/CONTACTS.md "Lifecycle stage"): set automatically from payments and deals by the database
 * (app.contact_stage / app.contact_lifecycle, migration 1251), never by hand. Highest wins:
 * Customer (paid or won a deal in the last 12 months), Past customer (paid or won earlier), Prospect (an open deal),
 * Lead (everything else). Browser-safe: the contacts list's filter builder uses it.
 */

export const LIFECYCLE_STAGES = ["lead", "prospect", "customer", "past_customer"] as const;
export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];

export const LIFECYCLE_LABELS: Record<LifecycleStage, string> = {
  lead: "Lead",
  prospect: "Prospect",
  customer: "Customer",
  past_customer: "Past customer",
};

/** What each stage means, for the filter and the tooltip when there's nothing more specific to say. */
export const LIFECYCLE_RULES: Record<LifecycleStage, string> = {
  customer: "Paid, or won a deal, in the last 12 months",
  past_customer: "Paid or won a deal before, nothing in the last 12 months",
  prospect: "Has an open deal",
  lead: "No payments or deals yet",
};

export const isLifecycleStage = (v: unknown): v is LifecycleStage => typeof v === "string" && (LIFECYCLE_STAGES as readonly string[]).includes(v);

export type LifecycleBasis = "payment" | "invoice" | "deal_won" | "deal_open";

export type ContactLifecycle = {
  stage: LifecycleStage;
  /** Why: the newest payment or won deal, else the newest open deal; null for a lead. */
  basis: LifecycleBasis | null;
  basisAt: Date | null;
  /** Minor units (paise); only for people with the Payments (payments, invoices) or Opportunities (deals) module. */
  amount: number | null;
  currency: string | null;
  /** The invoice number or the deal's name, with the same rule. */
  label: string | null;
};

/**
 * The tooltip line: "Customer: paid ₹2,499 on 3 Dec 2026", "Prospect: open deal “Braces” (₹5,000)". Amounts and names
 * appear only when the database returned them (the person has that module); the page passes its own formatting.
 */
export function lifecycleReason(
  l: ContactLifecycle,
  fmt: { date: (d: Date) => string; money: (minor: number, currency: string) => string },
): string {
  const label = LIFECYCLE_LABELS[l.stage];
  if (!l.basis || !l.basisAt) return `${label}: ${LIFECYCLE_RULES[l.stage].toLowerCase()}`;
  const when = fmt.date(l.basisAt);
  const money = l.amount !== null && l.currency ? fmt.money(l.amount, l.currency) : null;
  switch (l.basis) {
    case "payment":
      return `${label}: paid${money ? ` ${money}` : ""} on ${when}`;
    case "invoice":
      return `${label}: paid${l.label ? ` invoice ${l.label}` : " an invoice"}${money ? ` (${money})` : ""} on ${when}`;
    case "deal_won":
      return `${label}: won ${l.label ? `the deal “${l.label}”` : "a deal"}${money ? ` (${money})` : ""} on ${when}`;
    case "deal_open":
      return `${label}: open ${l.label ? `deal “${l.label}”` : "deal"}${money ? ` (${money})` : ""} since ${when}`;
  }
}
