"use server";

import { addAgencyAlertEmail, removeAgencyAlertEmail } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

// Agency settings → Alert emails (docs/ONBOARDING-REVAMP.md "Intake submitted alert"). Owners only (RLS).

export async function addAlertEmailAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "settings");
    await asUser((tx) => addAgencyAlertEmail(tx, agencyId, formText(form, "email")));
    revalidatePath(`/agency/${agencyId}/settings`);
  });
}

export async function removeAlertEmailAction(agencyId: string, email: string, _state?: ActionState, _form?: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "settings");
    await asUser((tx) => removeAgencyAlertEmail(tx, agencyId, email));
    revalidatePath(`/agency/${agencyId}/settings`);
  });
}
