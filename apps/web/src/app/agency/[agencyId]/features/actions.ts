"use server";

import { saasPlanOptions, saasPlanPaymentLink, setClientGraceDays, setClientPaused, type PlanOptions } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, requestOrigin, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

/** SaaS mode: days a client account keeps working after its plan's payment fails. */
export async function setGraceDaysAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "plans");
    await asUser((tx) => setClientGraceDays(tx, agencyId, formText(form, "graceDays")));
    revalidatePath(`/agency/${agencyId}/features`);
  });
}

/** SaaS mode: pause a client account by hand (its own people lose access), or bring it back. */
export async function setClientPausedAction(agencyId: string, subAccountId: string, paused: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    // Also on the Client accounts list's card menu.
    await assertAgencySection(agencyId, ["clients", "plans"]);
    await asUser((tx) => setClientPaused(tx, subAccountId, paused));
    revalidatePath(`/agency/${agencyId}`);
    revalidatePath(`/s/${subAccountId}`, "layout");
  });
}

/**
 * Paying for an existing client account (docs/HIERARCHY.md "Paying for an existing account"): the account's plan and
 * the agency's client plan products it can pay for (Client plans permission; the database checks it).
 */
export async function clientPlanOptionsAction(agencyId: string, subAccountId: string): Promise<DataResult<PlanOptions>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, ["clients", "plans"]);
    return asUser((tx) => saasPlanOptions(tx, subAccountId));
  });
}

/** The signed payment link for one client plan product, tied to this existing client account. */
export async function clientPlanLinkAction(agencyId: string, subAccountId: string, productId: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, ["clients", "plans"]);
    const origin = await requestOrigin();
    return asUser((tx) => saasPlanPaymentLink(tx, subAccountId, productId, origin));
  });
}
