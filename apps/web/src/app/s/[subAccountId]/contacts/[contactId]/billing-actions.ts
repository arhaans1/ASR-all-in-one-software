"use server";

import { deliverMessage, requestBillingDetails, UserFacingError, type BillingChannel } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { formText, requestOrigin, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/** "Request billing details": sends the contact the signed form link, then delivers it (like sending from Conversations). */
export async function requestBillingDetailsAction(sub: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(sub, "contacts");
    if (ctx.level !== "platform_admin" && !ctx.permissions.includes("contacts.edit")) throw new UserFacingError("You need permission to edit contacts to do that.");
    const origin = await requestOrigin();
    const { queued } = await asUser((tx) =>
      requestBillingDetails(tx, { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId }, { contactId, channel: formText(form, "channel") as BillingChannel, origin }),
    );
    const result = await withService(getDatabase(), (tx) => deliverMessage(tx, queued));
    revalidatePath(`/s/${sub}/contacts/${contactId}`);
    if (result === "failed") throw new UserFacingError("The request was saved, but the message didn't go out. Check the conversation for the error.");
    return { message: "Billing details form sent." };
  });
}
