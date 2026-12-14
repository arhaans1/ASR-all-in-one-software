"use server";

import { markOnboardingVideoSeen, setOnboardingLock } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { asUser, requireSubAccount } from "@/lib/session";

/** The team opens a locked account by hand (docs/ONBOARDING-REVAMP.md "Onboarding lock"; the database checks who). */
export async function unlockOnboardingAction(sub: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(sub);
    await asUser((tx) => setOnboardingLock(tx, sub, "open"));
    revalidatePath(`/s/${sub}`, "layout");
    return { message: "Unlocked." };
  });
}

/** The client watched (or skipped) the onboarding video: don't show it again here (docs/ONBOARDING-REVAMP.md "Onboarding video"). */
export async function dismissOnboardingVideoAction(sub: string): Promise<void> {
  await requireSubAccount(sub);
  await asUser((tx, user) => markOnboardingVideoSeen(tx, user.sub, sub));
}
