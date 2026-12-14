"use server";

import { UserFacingError } from "@asr/core";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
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
    // Loaded here, not at the top: the Library shows this dialog, and the converters (mammoth, marked, turndown,
    // sharp) would otherwise load with every Library page (docs/ARCHITECTURE.md "Heavy modules stay out of the shell").
    const [{ convertDocx, createImportedDoc, docOriginalPath, DOCS_BUCKET, DOCX_MAX_BYTES, DOCX_MIME, downloadDocFile }, { DOC_IMAGES_BUCKET, docImagePath }] = await Promise.all([
      import("@asr/core/doc-import"),
      import("@asr/core/doc-images"),
    ]);
    const file = form.get("file");
    const link = formText(form, "link");
    let got: { data: Buffer; name: string; source: "docx" | "google_doc" };
    if (file instanceof File && file.size > 0) {
      if (file.size > DOCX_MAX_BYTES) throw new UserFacingError("Word files can be up to 10 MB.");
      got = { data: Buffer.from(await file.arrayBuffer()), name: file.name || "Document.docx", source: form.get("source") === "google_doc" ? "google_doc" : "docx" };
    } else if (link) got = await downloadDocFile(link);
    else throw new UserFacingError("Choose a Word file (.docx), or paste a Google Docs link.");
    // The doc's id is chosen first: its images go to its folder of the doc-images bucket (as the person) while the
    // file is converted.
    const docId = randomUUID();
    const supabase = await createSupabaseServerClient();
    const images = supabase.storage.from(DOC_IMAGES_BUCKET);
    const imagePaths: string[] = [];
    const storeImage = async (webp: Buffer) => {
      const path = docImagePath(sub, docId);
      const { error } = await images.upload(path, new Uint8Array(webp), { contentType: "image/webp", cacheControl: "31536000", upsert: false });
      if (error) throw new Error(error.message);
      imagePaths.push(path);
      return images.getPublicUrl(path).data.publicUrl;
    };
    const removeImages = () => (imagePaths.length ? images.remove(imagePaths).catch(() => undefined) : undefined);
    const name = got.name.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 200) || "Document.docx";
    const path = docOriginalPath(sub, name);
    const storage = supabase.storage.from(DOCS_BUCKET);
    try {
      const converted = await convertDocx(got.data, { storeImage });
      const { error } = await storage.upload(path, new Uint8Array(got.data), { contentType: DOCX_MIME, upsert: false });
      if (error) {
        console.error("doc import upload failed", error.message);
        throw new UserFacingError("The file couldn't be saved. Please try again.");
      }
      try {
        id = (await asUser((tx) => createImportedDoc(tx, scope, converted, { id: docId, fileName: name, source: got.source, original: { path, name }, folderId: formFolder(form) }))).id;
      } catch (e) {
        await storage.remove([path]).catch(() => undefined);
        throw e;
      }
    } catch (e) {
      await removeImages();
      throw e;
    }
  }, "importDoc");
  if (result?.error || !id) return result;
  revalidatePath(base(sub));
  redirect(`${base(sub)}/${id}`);
}
