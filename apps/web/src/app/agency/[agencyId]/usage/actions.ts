"use server";

import { cancelAgencySubscription, changeAgencyPlan, resumeEmailSending, saveAgencyBillingProfile, setClientStorageLimit, setEmailMonthlyCap, storageLimitBytes, startAgencySubscription, UserFacingError, type PaidPlan } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, requestOrigin, runAction, type ActionState } from "@/lib/actions";
import { assertPlanPurchasesAllowed } from "@/lib/native-app";
import { asUser, assertAgencySection } from "@/lib/session";

const billingFromForm = (form: FormData) => ({
  legalName: formText(form, "legalName"),
  gstin: formText(form, "gstin"),
  stateCode: formText(form, "stateCode"),
  address: formText(form, "address"),
});

/** Saves the billing details asked in the upgrade dialog, then opens the provider's checkout. */
export async function subscribeAction(agencyId: string, plan: PaidPlan, _: ActionState, form: FormData): Promise<ActionState> {
  let url = "";
  const state = await runAction(async () => {
    await assertAgencySection(agencyId, "usage");
    await assertPlanPurchasesAllowed();
    const origin = await requestOrigin();
    url = await asUser(async (tx) => {
      await saveAgencyBillingProfile(tx, agencyId, billingFromForm(form));
      return startAgencySubscription(tx, agencyId, plan, origin);
    });
  });
  if (state?.error) return state;
  redirect(url);
}

export async function saveBillingDetailsAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "usage");
    await asUser((tx) => saveAgencyBillingProfile(tx, agencyId, billingFromForm(form)));
    revalidatePath(`/agency/${agencyId}/usage`);
    return { message: "Billing details saved. They apply to your next invoices." };
  });
}

export async function cancelSubscriptionAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "usage");
    await asUser((tx) => cancelAgencySubscription(tx, agencyId));
    revalidatePath(`/agency/${agencyId}/usage`);
    return { message: "Cancellation requested. Your plan stays until the end of the paid period." };
  });
}

/** Owner switches Starter ⇄ Pro while subscribed: Pro now (the difference is charged), Starter from the next renewal. */
export async function changePlanAction(agencyId: string, plan: PaidPlan, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "usage");
    await assertPlanPurchasesAllowed();
    const when = await asUser((tx) => changeAgencyPlan(tx, <T>(fn: (s: UserTx) => Promise<T>) => withService(getDatabase(), fn), agencyId, plan));
    revalidatePath(`/agency/${agencyId}/usage`);
    return { message: when === "now" ? "Plan changed. The difference for this period is charged now." : "Done. The change applies from your next renewal." };
  });
}

/** Resumes built-in email for a client account after an automatic pause (bounces / complaints). */
export async function resumeEmailAction(agencyId: string, subAccountId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "usage");
    await asUser((tx) => resumeEmailSending(tx, subAccountId));
    revalidatePath(`/agency/${agencyId}/usage`);
    return { message: "Sending resumed." };
  }, "resumeEmailSending");
}

/** The most a client account can store (Library and contact files), in GB; empty: its plan's limit, else none. */
export async function setStorageLimitAction(agencyId: string, subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "usage");
    const bytes = storageLimitBytes(formText(form, "gb").replace(/[,\s]/g, ""));
    await asUser((tx) => setClientStorageLimit(tx, subAccountId, bytes));
    revalidatePath(`/agency/${agencyId}/usage`);
    return { message: bytes === null ? "Storage limit removed." : "Storage limit saved." };
  }, "setStorageLimit");
}

export async function setEmailCapAction(agencyId: string, subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "usage");
    const raw = formText(form, "cap").replace(/[,\s]/g, "");
    if (raw && !/^\d+$/.test(raw)) throw new UserFacingError("Enter a whole number, or leave it empty for no limit.");
    await asUser((tx) => setEmailMonthlyCap(tx, subAccountId, raw ? Number(raw) : null));
    revalidatePath(`/agency/${agencyId}/usage`);
    return { message: raw ? "Monthly email limit saved." : "Monthly email limit removed." };
  }, "setEmailMonthlyCap");
}
