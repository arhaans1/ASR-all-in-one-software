"use server";

import { restorePageVersion, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const UUID = /^[0-9a-f-]{36}$/i;

/** Copies a version back into the page's draft (docs/FUNNELS.md "Version history"); the replaced draft is kept. */
export async function restorePageVersionAction(subAccountId: string, pageId: string, versionId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "funnels");
    if (!UUID.test(pageId) || !UUID.test(versionId)) throw new UserFacingError("That version no longer exists.");
    await asUser((tx) => restorePageVersion(tx, subAccountId, pageId, versionId));
    revalidatePath(`/s/${subAccountId}/pages/${pageId}`);
    revalidatePath(`/s/${subAccountId}/pages/${pageId}/history`);
    return { message: "Version restored into the draft. Publish the page to put it live." };
  });
}
