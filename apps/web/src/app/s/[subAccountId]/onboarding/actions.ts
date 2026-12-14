"use server";

import { completeOnboarding, setClientTaskDone } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/**
 * The client ticks (or unticks) one of their own steps. The last required one, after the form is submitted, completes
 * onboarding (a locked account opens; docs/ONBOARDING-REVAMP.md "Onboarding lock").
 */
export async function setStepAction(sub: string, taskId: string, done: boolean): Promise<DataResult<boolean>> {
  return runDataAction(async () => {
    await requireModule(sub, "onboarding");
    const r = await asUser(async (tx) => {
      await setClientTaskDone(tx, taskId, done);
      return done ? completeOnboarding(tx, sub) : { complete: false, unlocked: false };
    });
    revalidatePath(r.unlocked ? `/s/${sub}` : `/s/${sub}/dashboard`, "layout");
    return done;
  });
}
