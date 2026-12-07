"use server";

import { assignManualAction, finishManualActions } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const refresh = (subAccountId: string) => revalidatePath(`/s/${subAccountId}/contacts`, "layout");

/** Done or skipped, with an optional note: the automation waiting for it carries on (docs/AUTOMATIONS-MCP.md "Manual actions"). */
export async function finishManualActionAction(subAccountId: string, ids: string[], outcome: "done" | "skipped", note: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => finishManualActions(tx, subAccountId, ids, { outcome, note }));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function assignManualActionAction(subAccountId: string, id: string, userId: string | null): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => assignManualAction(tx, subAccountId, id, userId));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}
