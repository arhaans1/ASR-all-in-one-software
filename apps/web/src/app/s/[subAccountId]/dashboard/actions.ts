"use server";

import { layoutFromSlots, savePreferences } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireSubAccount } from "@/lib/session";

/** Saves the person's own widget order and hidden widgets (their preferences; the same in every account). */
export async function saveDashboardAction(
  subAccountId: string,
  slots: { key: string; shown: boolean }[],
): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    await asUser((tx) =>
      savePreferences(tx, ctx.userId, { dashboard: layoutFromSlots(slots) }),
    );
    revalidatePath(`/s/${subAccountId}/dashboard`);
    return null;
  });
}
