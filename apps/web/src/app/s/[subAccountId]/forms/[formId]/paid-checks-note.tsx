import type { LeadCheckState, LeadCheckStatus } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";

const STATE: Record<LeadCheckState, string> = {
  on: "On",
  account_off: "Off for this subaccount in Agency settings",
  agency_off: "Off for the whole agency in Agency settings",
};

/** Lead quality: whether the agency's paid checks also run here (docs/FORMS.md "Which subaccounts use the paid checks"). */
export function PaidChecksNote({ status, agencyId }: { status: LeadCheckStatus; agencyId: string }) {
  const off = status.email !== "on" || status.phone !== "on";
  return (
    <div className="mt-3 rounded-lg border border-line bg-surface-muted/50 px-3 py-2 text-xs text-muted" data-paid-checks="">
      <p>Paid email checking: <span className="font-medium text-ink">{STATE[status.email]}</span></p>
      <p>Paid phone verification: <span className="font-medium text-ink">{STATE[status.phone]}</span></p>
      {off ? (
        <p className="mt-1">
          The free checks above still run.{" "}
          {status.canManage ? (
            <Link href={`/agency/${agencyId}/settings#lead-check-accounts`} className="text-brand hover:underline">Change it in Agency settings</Link>
          ) : (
            "Your agency can change this."
          )}
        </p>
      ) : null}
    </div>
  );
}
