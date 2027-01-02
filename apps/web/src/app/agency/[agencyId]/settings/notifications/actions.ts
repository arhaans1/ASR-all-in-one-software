"use server";

import { changedSwitches, getNotificationDefaults, resetNotificationDefaults, setNotificationDefaults } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { readMatrix } from "@/lib/notification-form";
import { asUser, assertAgencySection } from "@/lib/session";

// Agency settings → Client notifications (docs/PUSH.md "Notification settings"): one account's starting defaults. Owners only (RLS).

export async function saveAgencyNotificationsAction(agencyId: string, subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "settings");
    const wanted = readMatrix(form);
    await asUser(async (tx) => setNotificationDefaults(tx, { agencyId, subAccountId }, "agency", changedSwitches(await getNotificationDefaults(tx, subAccountId, "agency"), wanted)));
    revalidatePath(`/agency/${agencyId}/settings/notifications`);
    return { message: "Defaults saved for this account." };
  });
}

export async function resetAgencyNotificationsAction(agencyId: string, subAccountId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "settings");
    await asUser((tx) => resetNotificationDefaults(tx, { agencyId, subAccountId }, "agency"));
    revalidatePath(`/agency/${agencyId}/settings/notifications`);
    return { message: "This account is back to the app's defaults." };
  });
}
