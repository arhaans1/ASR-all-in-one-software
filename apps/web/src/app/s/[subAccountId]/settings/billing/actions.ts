"use server";

import { saasPlanPaymentLink } from "@asr/core";
import { requestOrigin, runDataAction, type DataResult } from "@/lib/actions";
import { asUser } from "@/lib/session";

/**
 * Settings → Billing (and the paused-account page): the checkout link for one of the agency's client plans, tied to
 * this account (docs/HIERARCHY.md "Paying for an existing account"). The database checks the person may see the
 * account's billing (app.saas_plan_options) before the link is signed.
 */
export async function accountPlanLinkAction(subAccountId: string, productId: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const origin = await requestOrigin();
    return asUser((tx) => saasPlanPaymentLink(tx, subAccountId, productId, origin));
  });
}
