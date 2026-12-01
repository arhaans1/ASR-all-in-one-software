"use server";

import { revokeMyOAuthApp } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { asUser, requireUser } from "@/lib/session";

export async function disconnectAppAction(id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUser();
    await asUser((tx) => revokeMyOAuthApp(tx, user.sub, id));
    revalidatePath("/account/apps");
  });
}
