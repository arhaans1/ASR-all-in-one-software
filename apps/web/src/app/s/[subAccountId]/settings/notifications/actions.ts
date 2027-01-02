"use server";

import { changedSwitches, getNotificationDefaults, resetNotificationDefaults, setNotificationDefaults } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { readMatrix } from "@/lib/notification-form";
import { asUser, requireSubAccount } from "@/lib/session";

// Settings → Notifications (docs/PUSH.md "Notification settings"): the account's own defaults for its team. Needs "Edit settings" (RLS).

export async function saveAccountNotificationsAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    const wanted = readMatrix(form);
    await asUser(async (tx) => setNotificationDefaults(tx, { agencyId: ctx.agency.id, subAccountId }, "account", changedSwitches(await getNotificationDefaults(tx, subAccountId, "account"), wanted)));
    revalidatePath(`/s/${subAccountId}/settings/notifications`);
    return { message: "Your team's defaults are saved." };
  });
}

export async function resetAccountNotificationsAction(subAccountId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    await asUser((tx) => resetNotificationDefaults(tx, { agencyId: ctx.agency.id, subAccountId }, "account"));
    revalidatePath(`/s/${subAccountId}/settings/notifications`);
    return { message: "Your team's defaults are back to the start." };
  });
}
