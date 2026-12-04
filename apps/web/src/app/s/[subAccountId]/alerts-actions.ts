"use server";

import { markTeamNotificationRead } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireSubAccount } from "@/lib/session";

/** Hides one of the signed-in person's alerts (marks it read). */
export async function dismissTeamAlertAction(subAccountId: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => markTeamNotificationRead(tx, subAccountId, id));
    revalidatePath(`/s/${subAccountId}`, "layout");
    return null;
  });
}
