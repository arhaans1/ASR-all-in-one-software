"use server";

import { intakeQuestionFileLocation, opensInline, removeIntakeQuestionFile, UserFacingError } from "@asr/core";
import { runDataAction, type DataResult } from "@/lib/actions";
import { signedFileLink } from "@/lib/library-storage";
import { asUser, requireModule } from "@/lib/session";

/**
 * Files on the agency's own file questions in the onboarding form (docs/ONBOARDING-REVAMP.md "Onboarding form: file
 * questions and conditions"): taking one off and opening one. They're added through the upload tray (lib/uploads.ts).
 */
async function scopeFor(sub: string) {
  const ctx = await requireModule(sub, "onboarding");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}

/** Takes a file off a question (archived in the Library). */
export async function removeQuestionFileAction(sub: string, id: string): Promise<DataResult<{ completion: number }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(sub);
    const r = await asUser((tx) => removeIntakeQuestionFile(tx, scope, id));
    return { completion: r.completion };
  }, "removeQuestionFile");
}

/** A 10-minute link to open a document on a question, after the person's own read of it passed RLS. */
export async function questionFileLinkAction(sub: string, id: string): Promise<DataResult<{ url: string }>> {
  return runDataAction(async () => {
    await scopeFor(sub);
    const file = await asUser((tx) => intakeQuestionFileLocation(tx, sub, id));
    if (!file) throw new UserFacingError("That file isn't on this form any more.");
    return { url: await signedFileLink(file.bucket, file.storage, file.path, 600, opensInline(file.mime) ? undefined : file.name) };
  }, "questionFileLink");
}
