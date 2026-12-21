"use server";

import { UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { importWordFile } from "@/lib/docs-import";
import { access, formFolder } from "./access";

const base = (sub: string) => `/s/${sub}/docs`;

/**
 * "Import": a Word file (or a Google Docs file picked from Drive, sent as its Word export) or a Google Docs link
 * becomes a doc, with its comments. The file is kept in the docs bucket for download (as the person: storage rules).
 */
export async function importDocAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const result = await runAction(async () => {
    const scope = await access(sub, "edit");
    // Loaded here, not at the top: the Library shows this dialog (docs/ARCHITECTURE.md "Heavy modules stay out of the shell").
    const { DOCX_MAX_BYTES, downloadDocFile } = await import("@asr/core/doc-import");
    const file = form.get("file");
    const link = formText(form, "link");
    let got: { data: Buffer; name: string; source: "docx" | "google_doc" };
    if (file instanceof File && file.size > 0) {
      if (file.size > DOCX_MAX_BYTES) throw new UserFacingError("Word files can be up to 10 MB.");
      got = { data: Buffer.from(await file.arrayBuffer()), name: file.name || "Document.docx", source: form.get("source") === "google_doc" ? "google_doc" : "docx" };
    } else if (link) got = await downloadDocFile(link);
    else throw new UserFacingError("Choose a Word file (.docx), or paste a Google Docs link.");
    id = await importWordFile(scope, got, formFolder(form));
  }, "importDoc");
  if (result?.error || !id) return result;
  revalidatePath(base(sub));
  redirect(`${base(sub)}/${id}`);
}
