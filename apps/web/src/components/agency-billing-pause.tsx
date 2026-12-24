import { IntentLink as Link } from "@/components/intent-link";
import { buttonClass } from "@/components/ui/button";

const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/** The pay button: the provider's own page when we have it (owners only), else Plan & usage. */
function PayNow({ agencyId, payUrl, className }: { agencyId: string; payUrl: string | null; className?: string }) {
  return payUrl ? (
    <a href={payUrl} target="_blank" rel="noopener noreferrer" className={className ?? buttonClass("primary")}>
      Pay now
    </a>
  ) : (
    <Link href={`/agency/${agencyId}/usage`} className={className ?? buttonClass("primary")}>
      Pay now
    </Link>
  );
}

/**
 * Agency pages while ASR's billing has the agency paused for a failed renewal (docs/HIERARCHY.md "Paused for a
 * failed payment"): agency pages keep working; client accounts are closed until it's paid.
 */
export function AgencyPauseBanner({ agencyId, pausedAt, payUrl, canPay, noPay }: { agencyId: string; pausedAt: Date; payUrl: string | null; canPay: boolean; /** In the iPhone app: no way to pay, and no word of one (hidePlanPurchases). */ noPay: boolean }) {
  return (
    <div role="alert" className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-ink">
      <p className="min-w-0 flex-1">
        <span className="font-semibold">Payment failed on {day(pausedAt)}.</span> Your client accounts are paused{noPay ? "" : " until the plan is paid"}. Published pages,
        forms, bookings and automations keep running.{canPay || noPay ? null : " Ask the agency owner to pay from Plan & usage."}
      </p>
      {canPay && !noPay ? <PayNow agencyId={agencyId} payUrl={payUrl} /> : null}
    </div>
  );
}

/** In place of a client account's pages while its agency is paused for a failed renewal. */
export function AgencyPausedPage({
  agencyId,
  agencyName,
  pausedAt,
  payUrl,
  who,
  noPay,
}: {
  agencyId: string;
  agencyName: string;
  pausedAt: Date | null;
  payUrl: string | null;
  /** owner: can pay; staff: the agency's team; client: the client's own people (they never see ASR's billing). */
  who: "owner" | "staff" | "client";
  noPay: boolean;
}) {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-xl border border-line bg-surface p-6 text-center shadow-xs">
      <h1 className="text-lg font-semibold text-ink">Paused: payment failed</h1>
      {who !== "client" ? (
        <>
          <p className="mt-2 text-sm text-muted">
            The payment for {agencyName}&apos;s plan didn&apos;t go through{pausedAt ? ` on ${day(pausedAt)}` : ""}, so your client accounts are paused. Your data is
            safe and published pages keep running. {noPay ? null : who === "owner" ? "Pay to open everything again." : "Ask the agency owner to pay from Plan & usage."}
          </p>
          <div className="mt-4 flex justify-center gap-2">
            {who === "owner" && !noPay ? <PayNow agencyId={agencyId} payUrl={payUrl} /> : null}
            <Link href={`/agency/${agencyId}/usage`} className={buttonClass("secondary")}>
              Plan &amp; usage
            </Link>
          </div>
        </>
      ) : (
        <p className="mt-2 text-sm text-muted">This account is paused for now. Your data is kept safe. Contact {agencyName} to turn it back on.</p>
      )}
    </div>
  );
}
