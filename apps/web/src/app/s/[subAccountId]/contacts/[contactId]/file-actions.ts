"use server";

import {
  addContactFile,
  canAddContactFile,
  CONTACT_FILE_MAX_BYTES,
  CONTACT_FILE_TYPES,
  CONTACT_FILES_BUCKET,
  contactFilePath,
  contactFileProblem,
  contactFileType,
  deleteContactFile,
  isContactFilePath,
  UserFacingError,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// The contact page's Files card (docs/CONTACTS.md "Files"). Everything runs as the signed-in person: the upload address
// is made with their Supabase session (Storage's insert rule: contacts.edit on this contact's folder), the row is added
// and deleted under RLS, and the file is read back from Storage with their session before it's recorded.
const page = (sub: string, contactId: string) => `/s/${sub}/contacts/${contactId}`;

/** A one-time address the browser sends one new file to (PUT, with this content type). */
export async function startContactFileUploadAction(
  sub: string,
  contactId: string,
  file: { name: string; size: number; type: string },
): Promise<DataResult<{ path: string; url: string; contentType: string }>> {
  return runDataAction(async () => {
    await requireModule(sub, "contacts");
    const problem = contactFileProblem(file);
    if (problem) throw new UserFacingError(problem);
    if (!(await asUser((tx) => canAddContactFile(tx, sub, contactId)))) throw new UserFacingError("You can't add files to this contact.");
    const path = contactFilePath(sub, contactId, file.name);
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.storage.from(CONTACT_FILES_BUCKET).createSignedUploadUrl(path);
    if (error || !data) {
      console.error("contact file upload url failed", error?.message);
      throw new UserFacingError("The upload couldn't start. Please try again.");
    }
    return { path, url: data.signedUrl, contentType: contactFileType(file)! };
  }, "startContactFileUpload");
}

/** Records a file the browser sent, with the size and type Storage reports (removed again if it can't be recorded). */
export async function finishContactFileUploadAction(
  sub: string,
  contactId: string,
  file: { path: string; name: string },
): Promise<DataResult<{ id: string; name: string; sizeBytes: number; mimeType: string; uploadedByName: string | null; createdAt: string }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(sub, "contacts");
    if (!isContactFilePath(sub, contactId, file.path)) throw new UserFacingError("That file doesn't belong to this contact.");
    const supabase = await createSupabaseServerClient();
    const storage = supabase.storage.from(CONTACT_FILES_BUCKET);
    const folder = file.path.slice(0, file.path.lastIndexOf("/"));
    const stored = file.path.slice(folder.length + 1);
    const { data: listed } = await storage.list(folder, { limit: 10, search: stored });
    const meta = listed?.find((o) => o.name === stored)?.metadata as { size?: number; mimetype?: string } | undefined;
    if (!meta) throw new UserFacingError("The file didn't arrive. Please upload it again.");
    const size = Number(meta.size ?? 0);
    const type = String(meta.mimetype ?? "");
    const remove = () => storage.remove([file.path]).catch(() => undefined);
    if (!(CONTACT_FILE_TYPES as readonly string[]).includes(type) || !(size > 0 && size <= CONTACT_FILE_MAX_BYTES)) {
      await remove();
      throw new UserFacingError(size > CONTACT_FILE_MAX_BYTES ? "Files can be up to 25 MB." : "That kind of file can't be added.");
    }
    try {
      const row = await asUser((tx) =>
        addContactFile(tx, { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId }, { contactId, path: file.path, name: file.name, sizeBytes: size, mimeType: type }),
      );
      revalidatePath(page(sub, contactId));
      // The card shows the new file straight away from this, without waiting for the page to load again.
      return { id: row.id, name: row.name, sizeBytes: row.sizeBytes, mimeType: row.mimeType, uploadedByName: row.uploadedByName, createdAt: row.createdAt.toISOString() };
    } catch (e) {
      await remove();
      throw e;
    }
  }, "finishContactFileUpload");
}

/** Removes a file from the contact: the row as the person (RLS: contacts.edit), then the file with their session. */
export async function deleteContactFileAction(sub: string, contactId: string, fileId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "contacts");
    const gone = await asUser((tx) => deleteContactFile(tx, sub, fileId));
    if (!gone || gone.contactId !== contactId) throw new UserFacingError("That file isn't on this contact any more.");
    // A file left behind (a merged contact's old folder) is swept by the jobs tick once no row lists it.
    const supabase = await createSupabaseServerClient();
    await supabase.storage.from(CONTACT_FILES_BUCKET).remove([gone.path]).catch(() => undefined);
    revalidatePath(page(sub, contactId));
    return { message: "File removed." };
  }, "deleteContactFile");
}
