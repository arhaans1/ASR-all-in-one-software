import { priceLabel, type AccessOffer } from "@asr/core";
import { Lock } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { portalBase } from "@/lib/portal-base";

export const LOCKED_GROUP = "This group is locked. Please purchase the course in order to access this group.";
export const LOCKED_COURSE = "Please purchase to access this course and group.";

const offerLabel = (o: AccessOffer) => {
  const price = priceLabel(o.amount, o.currency, { billing: o.billing, interval: o.interval, intervalCount: o.interval_count, instalmentCount: o.instalment_count });
  return o.trial_days ? `${o.trial_days}-day free trial, then ${price}` : price;
};

/** The lowest price, for thumbnails ("₹1,999.00", "₹999.00 / month"). */
export const fromPrice = (offers: AccessOffer[]) => (offers[0] ? offerLabel(offers[0]) : null);

/**
 * A locked group or course: what it is, why it's locked and a Pay button for each product that
 * gives access. Paying opens the checkout straight away and comes back here with access.
 */
export async function Locked({ sub, message, offers, from, color, business }: { sub: string; message: string; offers: AccessOffer[]; from: string; color: string; business: string }) {
  const base = await portalBase(sub);
  return (
    <div className="rounded-2xl bg-white p-6 text-center shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] sm:p-8">
      <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-black/5">
        <Lock className="size-5 text-[var(--muted)]" aria-hidden="true" />
      </span>
      <p className="mx-auto mt-4 max-w-sm text-[15px] text-[var(--text-soft)]">{message}</p>
      {offers.length ? (
        <div className="mx-auto mt-5 flex max-w-sm flex-col gap-2">
          {offers.map((o) => (
            <Link
              key={o.product_id}
              href={`${base}/buy/${o.product_id}?from=${encodeURIComponent(from)}`}
              className="rounded-xl px-4 py-3 text-[15px] font-semibold text-white shadow-sm hover:opacity-90"
              style={{ backgroundColor: color }}
            >
              Pay {offerLabel(o)}
              {offers.length > 1 ? <span className="block text-[13px] font-normal text-white">{o.name}</span> : null}
            </Link>
          ))}
        </div>
      ) : (
        <p className="mt-4 text-sm text-[var(--muted)]">It isn&apos;t on sale here right now. Contact {business} to join.</p>
      )}
    </div>
  );
}
