import "server-only";
import { UserFacingError } from "@asr/core";
import { randomUUID } from "node:crypto";
import { asUser } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** Who imports the file: from the docs access check (app/s/[subAccountId]/docs/access.ts). */
export type DocImportScope = { agencyId: string; subAccountId: string; userId: string };

/**
 * A Word file becomes a doc, with its comments, all as the person: the doc's images go to the doc-images bucket and
 * the file itself to the docs bucket (storage rules), then the doc is added (RLS). Anything stored is removed again if
 * a later step is refused. Used by Docs' "Import" and the Library's "Open in Docs". Returns the new doc's id.
 *
 * The converters (mammoth, marked, turndown, sharp) are loaded here, not at the top: the Library shows the import
 * dialog and "Open in Docs", and they'd otherwise load with every Library page (docs/ARCHITECTURE.md "Heavy modules
 * stay out of the shell").
 */
export async function importWordFile(
  scope: DocImportScope,
  got: { data: Buffer; name: string; source: "docx" | "google_doc" },
  folderId: string | null,
): Promise<string> {
  const sub = scope.subAccountId;
  const [{ convertDocx, createImportedDoc, docOriginalPath, DOCS_BUCKET, DOCX_MAX_BYTES, DOCX_MIME }, { DOC_IMAGES_BUCKET, docImagePath }] = await Promise.all([
    import("@asr/core/doc-import"),
    import("@asr/core/doc-images"),
  ]);
  if (got.data.length > DOCX_MAX_BYTES) throw new UserFacingError("Word files can be up to 10 MB.");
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
      return (await asUser((tx) => createImportedDoc(tx, scope, converted, { id: docId, fileName: name, source: got.source, original: { path, name }, folderId }))).id;
    } catch (e) {
      await storage.remove([path]).catch(() => undefined);
      throw e;
    }
  } catch (e) {
    await removeImages();
    throw e;
  }
}
