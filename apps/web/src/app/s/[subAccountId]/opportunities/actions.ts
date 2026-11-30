"use server";

import { createOpportunity, moveOpportunity, setOpportunityStatus } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

export async function createOpportunityAction(
  subAccountId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "opportunities");
    await asUser((tx) =>
      createOpportunity(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, {
        pipelineId: formText(form, "pipelineId"),
        stageId: formText(form, "stageId"),
        contactId: formText(form, "contactId"),
        title: formText(form, "title"),
        value: formText(form, "value") || 0,
        currency: formText(form, "currency") || "INR",
      }),
    );
  });
  if (result?.ok) revalidatePath(`/s/${subAccountId}/opportunities`);
  return result;
}

export async function updateOpportunityAction(
  subAccountId: string,
  opportunityId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "opportunities");
    const move = formText(form, "move");
    await asUser(async (tx) => {
      if (move === "won" || move === "lost" || move === "abandoned") {
        await setOpportunityStatus(tx, subAccountId, opportunityId, move);
      } else if (move) {
        await moveOpportunity(tx, subAccountId, opportunityId, move);
      }
    });
  });
  if (result?.ok) revalidatePath(`/s/${subAccountId}/opportunities`);
  return result;
}
