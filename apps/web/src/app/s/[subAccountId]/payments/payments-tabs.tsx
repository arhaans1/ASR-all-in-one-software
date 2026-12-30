import { LinkTabs } from "@/components/ui";

const TABS = [
  ["", "Products"],
  ["/transactions", "Transactions"],
  ["/revenue", "Analytics"],
  ["/gateways", "Connect Gateway"],
] as const;
export type PaymentsTab = (typeof TABS)[number][0];

/**
 * Payments' four views (docs/PAYMENTS.md "Tabs"): Products (what's sold, coupons and subscriptions), Transactions (every
 * payment, refund and failed payment), Analytics (the revenue report) and Connect Gateway (Razorpay, Stripe and the
 * others: connect, manage, disconnect). The same row on each.
 */
export function PaymentsTabs({ subAccountId, current }: { subAccountId: string; current: PaymentsTab }) {
  return (
    <LinkTabs
      label="Payments sections"
      fit
      tabs={TABS.map(([path, label]) => ({ href: `/s/${subAccountId}/payments${path}`, label, on: current === path }))}
    />
  );
}
