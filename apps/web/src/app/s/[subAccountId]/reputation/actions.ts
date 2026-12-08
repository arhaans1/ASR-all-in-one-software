"use server";

import { bulkReviewRequests, deliverMessage, matchingContactIds, saveReviewSettings, sendReviewRequest, setReviewShown, UserFacingError, type ContactQuery, type ReviewChannel } from "@asr/core";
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

/** "Show on website" / "Hide" for a review the customer allowed (docs/REPUTATION.md "Reviews widget"). */
export async function setReviewShownAction(sub: string, requestId: string, shown: boolean, _: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "reputation");
    await asUser((tx) => setReviewShown(tx, sub, requestId, shown));
    revalidatePath(`/s/${sub}/reputation`);
    return { message: shown ? "Shown on your website." : "Hidden from your website." };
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

const count = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "contact" : "contacts"}`;

/**
 * "Ask for a review" on the contacts list: up to 200 ticked contacts (or every contact matching the filters, when
 * that's 200 or fewer). Contacts who can't be asked are skipped; the messages go out after the requests are saved.
 */
export async function bulkReviewRequestAction(sub: string, target: { ids: string[] } | { query: ContactQuery }, channel: ReviewChannel): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(sub, "reputation");
    const origin = await requestOrigin();
    const r = await asUser(async (tx) => {
      const ids = "ids" in target ? target.ids : await matchingContactIds(tx, sub, target.query);
      return bulkReviewRequests(tx, { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId }, { ids, channel, origin });
    });
    let failed = 0;
    const db = getDatabase();
    for (let i = 0; i < r.queued.length; i += 5) {
      const results = await Promise.all(r.queued.slice(i, i + 5).map((q) => withService(db, (tx) => deliverMessage(tx, q)).catch(() => "failed" as const)));
      failed += results.filter((x) => x === "failed").length;
    }
    revalidatePath(`/s/${sub}/contacts`);
    revalidatePath(`/s/${sub}/reputation`);
    const skipped = [
      r.recent ? `${count(r.recent)} asked in the last week` : "",
      r.unreachable ? `${count(r.unreachable)} with no ${channel === "email" ? "email (or unsubscribed)" : "phone number"}` : "",
      r.outsideWindow ? `${count(r.outsideWindow)} outside WhatsApp's 24-hour window` : "",
    ].filter(Boolean);
    const sent = r.queued.length - failed;
    return {
      message:
        `Asked ${count(sent)} for a review.` +
        (failed ? ` ${count(failed)} didn't go out (see their conversations).` : "") +
        (skipped.length ? ` Skipped ${skipped.join(", ")}.` : ""),
    };
  });
}
