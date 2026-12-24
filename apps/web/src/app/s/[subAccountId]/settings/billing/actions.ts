"use server";

import { requestOrigin, runDataAction, type DataResult } from "@/lib/actions";
import { assertPlanPurchasesAllowed } from "@/lib/native-app";
import { asUser } from "@/lib/session";

/**
 * Settings → Billing (and the paused-account page): the checkout link for one of the agency's client plans, tied to
 * this account (docs/HIERARCHY.md "Paying for an existing account"). The database checks the person may see the
 * account's billing (app.saas_plan_options) before the link is signed.
 *
 * The core code is loaded when the action runs: Next loads a route's server actions with every page under it (the
 * account layout's paused page uses this one), and it brings payments.ts with it (docs/ARCHITECTURE.md "Paused
 * accounts' billing code").
 */
export async function accountPlanLinkAction(subAccountId: string, productId: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await assertPlanPurchasesAllowed();
    const [{ saasPlanPaymentLink }, origin] = await Promise.all([import("@asr/core/saas-plan-link"), requestOrigin()]);
    return asUser((tx) => saasPlanPaymentLink(tx, subAccountId, productId, origin));
  });
}
