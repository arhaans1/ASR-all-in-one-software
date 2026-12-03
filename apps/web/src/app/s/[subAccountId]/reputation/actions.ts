"use server";

import { deliverMessage, saveReviewSettings, sendReviewRequest, UserFacingError, type ReviewChannel } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { formText, requestOrigin, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

export async function saveReviewSettingsAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(sub, "reputation");
    await asUser((tx) => saveReviewSettings(tx, { agencyId: ctx.agency.id, subAccountId: sub }, { reviewUrl: formText(form, "reviewUrl"), message: formText(form, "message"), emailSubject: formText(form, "emailSubject") }));
    revalidatePath(`/s/${sub}/reputation`);
    return { message: "Saved." };
  });
}

/** Sends a review request to one contact, then delivers the message (like sending from Conversations). */
export async function sendReviewRequestAction(sub: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(sub, "reputation");
    const origin = await requestOrigin();
    const { queued } = await asUser((tx) => sendReviewRequest(tx, { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId }, { contactId, channel: formText(form, "channel") as ReviewChannel, origin }));
    const result = queued ? await withService(getDatabase(), (tx) => deliverMessage(tx, queued)) : "failed";
    revalidatePath(`/s/${sub}/contacts/${contactId}`);
    revalidatePath(`/s/${sub}/reputation`);
    if (result === "failed") throw new UserFacingError("The request was saved, but the message didn't go out. Check the conversation for the error.");
    return { message: "Review request sent." };
  });
}
