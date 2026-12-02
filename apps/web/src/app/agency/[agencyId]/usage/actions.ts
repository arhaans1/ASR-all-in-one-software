"use server";

import { cancelAgencySubscription, resumeEmailSending, startAgencySubscription, type PaidPlan } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requestOrigin, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireAgency } from "@/lib/session";

export async function subscribeAction(agencyId: string, plan: PaidPlan, _: ActionState): Promise<ActionState> {
  let url = "";
  const state = await runAction(async () => {
    await requireAgency(agencyId);
    const origin = await requestOrigin();
    url = await asUser((tx) => startAgencySubscription(tx, agencyId, plan, origin));
  });
  if (state?.error) return state;
  redirect(url);
}

export async function cancelSubscriptionAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => cancelAgencySubscription(tx, agencyId));
    revalidatePath(`/agency/${agencyId}/usage`);
    return { message: "Cancellation requested. Your plan stays until the end of the paid period." };
  });
}

/** Resumes built-in email for a client account after an automatic pause (bounces / complaints). */
export async function resumeEmailAction(agencyId: string, subAccountId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => resumeEmailSending(tx, subAccountId));
    revalidatePath(`/agency/${agencyId}/usage`);
    return { message: "Sending resumed." };
  }, "resumeEmailSending");
}
