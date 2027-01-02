"use server";

import { changedSwitches, getMyNotificationSettings, removePushDevice, resetMyNotificationSettings, savePushDevice, sendTestPush, setMyNotificationSettings } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { readMatrix } from "@/lib/notification-form";
import { asUser, requireUser } from "@/lib/session";

const str = (v: unknown, max: number) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);

/** Saves this browser's push subscription (called by the "Turn on" button after the browser agreed). */
export async function savePushDeviceAction(input: { endpoint: string; p256dh: string; auth: string; label: string }): Promise<ActionState> {
  return runAction(async () => {
    await requireUser();
    const endpoint = str(input?.endpoint, 1000);
    const p256dh = str(input?.p256dh, 200);
    const auth = str(input?.auth, 100);
    if (!endpoint || !p256dh || !auth) return { error: "The browser didn't return a valid push subscription. Please try again." };
    await asUser((tx) => savePushDevice(tx, { endpoint, p256dh, auth, label: str(input?.label, 80) }));
    revalidatePath("/account/notifications");
    return { message: "Notifications are on for this device." };
  });
}

/** "Turn off" in this browser: forgets the subscription with this push address. */
export async function removeThisDeviceAction(endpoint: string): Promise<ActionState> {
  return runAction(async () => {
    await requireUser();
    const e = str(endpoint, 1000);
    if (e) await asUser((tx) => removePushDevice(tx, { endpoint: e }));
    revalidatePath("/account/notifications");
    return { message: "Notifications are off for this device." };
  });
}

export async function removePushDeviceAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireUser();
    const id = str(form.get("id"), 64);
    if (!id) return { error: "Device not found." };
    await asUser((tx) => removePushDevice(tx, { id }));
    revalidatePath("/account/notifications");
    return { message: "Device removed." };
  });
}

export async function sendTestPushAction(_: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireUser();
    const r = await asUser((tx) => sendTestPush(tx));
    if (!r.devices) return { error: "Turn notifications on for a device first." };
    if (!r.sent) return { error: "The test didn't reach any device. Turn notifications off and on again in that browser." };
    return { message: r.sent === r.devices ? "Test sent. It should appear in a few seconds." : `Test sent to ${r.sent} of ${r.devices} devices.` };
  });
}

/** "What to notify you about": only the switches that changed become the person's own choice. */
export async function saveMyNotificationSettingsAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUser();
    const wanted = readMatrix(form);
    await asUser(async (tx) => setMyNotificationSettings(tx, user.sub, changedSwitches(await getMyNotificationSettings(tx, user.sub), wanted)));
    revalidatePath("/account/notifications");
    return { message: "Notification settings saved." };
  });
}

export async function resetMyNotificationSettingsAction(_: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUser();
    await asUser((tx) => resetMyNotificationSettings(tx, user.sub));
    revalidatePath("/account/notifications");
    return { message: "You follow your account's defaults again." };
  });
}
