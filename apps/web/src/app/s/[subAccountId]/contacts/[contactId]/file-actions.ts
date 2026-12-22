"use server";

import { CONTACT_FILES_BUCKET, deleteContactFile, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { removeFile } from "@/lib/library-storage";
import { asUser, requireModule } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// The contact page's Files card (docs/CONTACTS.md "Files"): removing a file, as the signed-in person. Files are added
// through the upload tray (lib/uploads.ts).
const page = (sub: string, contactId: string) => `/s/${sub}/contacts/${contactId}`;

/** Removes a file from the contact: the row as the person (RLS: contacts.edit), then the file with their session. */
export async function deleteContactFileAction(sub: string, contactId: string, fileId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "contacts");
    const gone = await asUser((tx) => deleteContactFile(tx, sub, fileId));
    if (!gone || gone.contactId !== contactId) throw new UserFacingError("That file isn't on this contact any more.");
    // A file left behind (a merged contact's old folder) is swept by the jobs tick once no row lists it.
    if (gone.storage === "r2") await removeFile("library", "r2", gone.path);
    else await (await createSupabaseServerClient()).storage.from(CONTACT_FILES_BUCKET).remove([gone.path]).catch(() => undefined);
    revalidatePath(page(sub, contactId));
    return { message: "File removed." };
  }, "deleteContactFile");
}
