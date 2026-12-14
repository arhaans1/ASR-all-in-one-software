import { LIFECYCLE_LABELS, lifecycleReason, type ContactLifecycle, type LifecycleStage } from "@asr/core/contact-lifecycle";
import { Badge, formatDate, formatMoney } from "@/components/ui";

const TONE: Record<LifecycleStage, "neutral" | "brand" | "success" | "warning"> = {
  lead: "neutral",
  prospect: "brand",
  customer: "success",
  past_customer: "warning",
};

/**
 * The contact's lifecycle stage (docs/CONTACTS.md "Lifecycle stage"), set automatically from payments and deals.
 * Hover or focus shows why ("Customer: paid ₹2,499 on 3 Dec 2026").
 */
export function LifecyclePill({ lifecycle }: { lifecycle: ContactLifecycle | null }) {
  if (!lifecycle) return null;
  const reason = `${lifecycleReason(lifecycle, { date: (d) => formatDate(d), money: (minor, currency) => formatMoney(minor / 100, currency) })}. Set automatically from payments and deals.`;
  return (
    <span tabIndex={0} title={reason} aria-label={`Lifecycle stage: ${reason}`} data-testid="lifecycle-stage" data-stage={lifecycle.stage} className="group relative inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-brand">
      <Badge tone={TONE[lifecycle.stage]}>
        <span aria-hidden className="size-1.5 rounded-full bg-current" />
        {LIFECYCLE_LABELS[lifecycle.stage]}
      </Badge>
      <span
        role="tooltip"
        className="pointer-events-none absolute top-full left-0 z-30 mt-1.5 hidden w-64 max-w-[calc(100vw-2rem)] rounded-md border border-line bg-surface p-2 text-xs leading-relaxed text-ink shadow-lg group-hover:block group-focus-visible:block"
      >
        {reason}
      </span>
    </span>
  );
}
