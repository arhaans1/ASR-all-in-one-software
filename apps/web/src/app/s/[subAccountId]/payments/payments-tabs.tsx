import { LinkTabs } from "@/components/ui";

const TABS = [
  ["", "Products"],
  ["/transactions", "Transactions"],
  ["/revenue", "Analytics"],
] as const;
export type PaymentsTab = (typeof TABS)[number][0];

/**
 * Payments' three views (docs/PAYMENTS.md "Tabs"): Products (what's sold, coupons, subscriptions and the gateways),
 * Transactions (every payment, refund and failed payment) and Analytics (the revenue report). The same row on each.
 */
export function PaymentsTabs({ subAccountId, current }: { subAccountId: string; current: PaymentsTab }) {
  return (
    <LinkTabs
      label="Payments sections"
      tabs={TABS.map(([path, label]) => ({ href: `/s/${subAccountId}/payments${path}`, label, on: current === path }))}
    />
  );
}
