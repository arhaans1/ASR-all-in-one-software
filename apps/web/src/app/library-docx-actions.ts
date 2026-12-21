"use server";

import { getLibraryFile, UserFacingError } from "@asr/core";
import { isDocxFile, LIBRARY_DOCX_PREVIEW_MAX_BYTES } from "@asr/core/library-client";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { importWordFile } from "@/lib/docs-import";
import { readFile } from "@/lib/library-storage";
import { asUser, requireMediaLibrary } from "@/lib/session";
import { access } from "./s/[subAccountId]/docs/access";

/**
 * Word files in the Library (docs/ONBOARDING-REVAMP.md §4 "Word files"): a formatted preview, and "Open in Docs", which
 * makes an editable doc of the file in the same folder. The file is read only after the person's own read of its row
 * passed RLS (with their Supabase session, or R2's keys on the server; lib/library-storage.ts). The converters load
 * inside these actions, never with the Library page (docs/ARCHITECTURE.md "Heavy modules stay out of the shell").
 */

/** The Word file's row (the person's own read: RLS) and its bytes. */
async function wordFile(sub: string, id: string) {
  const file = await asUser((tx) => getLibraryFile(tx, sub, id));
  if (!file) throw new UserFacingError("That file isn't in this Library.");
  if (!isDocxFile(file)) throw new UserFacingError("Only Word files (.docx) can be shown or opened in Docs.");
  if (file.sizeBytes > LIBRARY_DOCX_PREVIEW_MAX_BYTES) throw new UserFacingError("This Word file is over 10 MB, too big to show here.");
  const bytes = await readFile(file.bucket, file.storage, file.path, LIBRARY_DOCX_PREVIEW_MAX_BYTES);
  if (!bytes) throw new UserFacingError("Couldn't read this file. Please try again.");
  return { file, data: Buffer.from(bytes) };
}

/** What a preview says when the converter refused the file, in the preview's words (the converter's speak of importing). */
function previewError(e: unknown): never {
  const msg = e instanceof UserFacingError ? e.message : "";
  if (/\(\.doc\)|old Word file/i.test(msg)) throw new UserFacingError("This is an old Word file (.doc), which can't be shown here.");
  if (/too (big|long)/i.test(msg)) throw new UserFacingError("This Word file is too big to show here.");
  if (!(e instanceof UserFacingError)) console.error("docx preview failed", e instanceof Error ? e.message : "error");
  throw new UserFacingError("This Word file couldn't be shown here. It may be damaged.");
}

/** The file as sanitized HTML (headings, lists, tables, links and images), for the Library's preview. */
export async function previewDocxAction(sub: string, id: string): Promise<DataResult<{ html: string; warnings: string[] }>> {
  return runDataAction(async () => {
    await requireMediaLibrary(sub);
    const { data } = await wordFile(sub, id);
    const { convertDocx } = await import("@asr/core/doc-import");
    try {
      // No storeImage: images stay inside the HTML (data: addresses, while the whole fits in 2 MB); nothing is stored.
      const { html, warnings } = await convertDocx(data);
      return { html, warnings };
    } catch (e) {
      previewError(e);
    }
  }, "libraryDocxPreview");
}

/**
 * "Open in Docs": a new doc from the Word file (with its formatting, tables, images and comments, and the file kept for
 * download), in the same Library folder. Needs Docs (docs.edit) as well as the Library; returns where the doc opens.
 */
export async function openInDocsAction(sub: string, id: string): Promise<DataResult<{ id: string; url: string }>> {
  return runDataAction(async () => {
    await requireMediaLibrary(sub);
    const scope = await access(sub, "edit");
    const { file, data } = await wordFile(sub, id);
    const name = /\.docx$/i.test(file.name) ? file.name : `${file.name}.docx`;
    const docId = await importWordFile(scope, { data, name, source: "docx" }, file.folderId);
    revalidatePath(`/s/${sub}/media`);
    revalidatePath(`/s/${sub}/docs`, "layout");
    return { id: docId, url: `/s/${sub}/docs/${docId}` };
  }, "libraryOpenInDocs");
}
