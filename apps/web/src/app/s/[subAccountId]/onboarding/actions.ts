"use server";

import { setClientTaskDone } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/** The client ticks (or unticks) one of their own steps. */
export async function setStepAction(sub: string, taskId: string, done: boolean): Promise<DataResult<boolean>> {
  return runDataAction(async () => {
    await requireModule(sub, "onboarding");
    await asUser((tx) => setClientTaskDone(tx, taskId, done));
    revalidatePath(`/s/${sub}/onboarding`);
    revalidatePath(`/s/${sub}/projects`, "layout");
    return done;
  });
}
