import { getAgencyBillingPause, saasPlanOptions } from "@asr/core";
import { PlanPaymentLinkPicker } from "@/components/plan-payment-link";
import { asUser } from "@/lib/session";
import { accountPlanLinkAction } from "./settings/billing/actions";

/**
 * What only a paused account's page needs: the client plans to pay for and the agency's pay link. The account layout
 * loads this file with `await import()` only when the account or its agency is paused, so the payment and gateway code
 * (payments.ts, payment-providers.ts) stays out of every normal page's server bundle.
 */

/** Paused for a failed payment or an ended subscription: pay for one of the agency's client plans to turn it back on
 * (docs/HIERARCHY.md "Paying for an existing account"); the database decides who may see the plans. */
export async function PausedPlanPicker({ subAccountId, accountName }: { subAccountId: string; accountName: string }) {
  const plans = await asUser((tx) => saasPlanOptions(tx, subAccountId)).catch(() => null);
  if (!plans || (plans.products.length === 0 && !plans.subscription)) return null;
  return (
    <div className="mt-5 text-left">
      <p className="mb-2 text-sm font-semibold text-ink">Pay for a plan to turn it back on</p>
      <PlanPaymentLinkPicker accountName={accountName} initial={plans} makeLink={accountPlanLinkAction.bind(null, subAccountId)} open />
    </div>
  );
}

/** ASR's billing paused the agency: its owner's pay link for the failed renewal. */
export async function agencyPausePayUrl(agencyId: string): Promise<string | null> {
  const pause = await asUser((tx) => getAgencyBillingPause(tx, agencyId)).catch(() => null);
  return pause?.payUrl ?? null;
}
