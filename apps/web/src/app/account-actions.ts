"use server";

import { archiveSubAccount, restoreSubAccount, setAccountBusiness, updateSubAccount } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireUser } from "@/lib/session";

// Editing, deleting (archiving) and restoring client accounts. Permission is checked in the database
// (app.update_sub_account / archive_sub_account / restore_sub_account); these only refresh the pages.

const refresh = (agencyId: string, subAccountId: string) => {
  revalidatePath(`/agency/${agencyId}`);
  revalidatePath(`/s/${subAccountId}`, "layout");
};

export async function updateSubAccountAction(agencyId: string, subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireUser();
    const kind = formText(form, "kind");
    const management = formText(form, "management");
    const onboardingLock = formText(form, "onboardingLock");
    await asUser(async (tx) => {
      await updateSubAccount(tx, subAccountId, {
        name: formText(form, "name"),
        timezone: formText(form, "timezone"),
        kind: kind === "client" || kind === "internal" ? kind : undefined,
        management: management === "managed" || management === "self" ? management : undefined,
        onboardingLock: onboardingLock === "open" || onboardingLock === "locked" ? onboardingLock : undefined,
      });
      // Settings → Account also has the business phone and address ({{location.phone}} / {{location.address}}).
      if (form.has("business_phone")) await setAccountBusiness(tx, subAccountId, { phone: formText(form, "business_phone"), address: formText(form, "business_address") });
    });
    refresh(agencyId, subAccountId);
    return { message: "Saved." };
  });
}

/** `then`: where to go afterwards (from the account's own settings, back to the agency's client accounts). */
export async function archiveSubAccountAction(agencyId: string, subAccountId: string, then: "stay" | "agency", _: ActionState, form: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    await requireUser();
    await asUser((tx) => archiveSubAccount(tx, subAccountId, formText(form, "confirm")));
    refresh(agencyId, subAccountId);
    return { message: "Client account deleted. You can restore it for 7 days." };
  });
  if (state?.ok && then === "agency") redirect(`/agency/${agencyId}?deleted=1`);
  return state;
}

export async function restoreSubAccountAction(agencyId: string, subAccountId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireUser();
    await asUser((tx) => restoreSubAccount(tx, agencyId, subAccountId));
    refresh(agencyId, subAccountId);
    return { message: "Client account restored." };
  });
}
