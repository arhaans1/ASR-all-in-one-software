"use server";

import { createTriggerLink, deleteTriggerLink } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

export async function createTriggerLinkAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "automations");
    const link = await asUser((tx) =>
      createTriggerLink(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { name: formText(form, "name"), slug: formText(form, "slug"), destinationUrl: formText(form, "destinationUrl") }),
    );
    revalidatePath(`/s/${subAccountId}/automations/links`);
    return { message: `Created. Put {{trigger_link.${link.slug}}} in an email or WhatsApp message.` };
  });
}

export async function deleteTriggerLinkAction(subAccountId: string, id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "automations");
    await asUser((tx) => deleteTriggerLink(tx, subAccountId, id));
    revalidatePath(`/s/${subAccountId}/automations/links`);
  });
}
