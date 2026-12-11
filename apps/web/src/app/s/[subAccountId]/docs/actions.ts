"use server";

import {
  addDocComment,
  convertDocx,
  createDoc,
  createImportedDoc,
  deleteDocComment,
  deleteDocForever,
  DocConflictError,
  DOC_IMAGE_MAX_BYTES,
  DOC_IMAGES_BUCKET,
  docImageFolder,
  docImagePath,
  docOriginalPath,
  DOCS_BUCKET,
  DOCX_MAX_BYTES,
  DOCX_MIME,
  downloadDocFile,
  editDocComment,
  getDoc,
  listDocComments,
  nameCurrentDocVersion,
  prepareDocImage,
  reanchorDocComments,
  restoreDocVersion,
  saveDoc,
  saveDocCommentMarks,
  setDocBinned,
  setDocCommenting,
  setDocCommentResolved,
  UserFacingError,
} from "@asr/core";
import * as Sentry from "@sentry/nextjs";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { docAccess } from "@/lib/docs";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { commentsView, type DocCommentsState } from "./comments-view";

export type { DocCommentsState, DocCommentView } from "./comments-view";
import { asUser, canUseLibrary, requireModule } from "@/lib/session";

const base = (sub: string) => `/s/${sub}/docs`;

/** The Library folder a form names (import from a folder's "New file" menu); the database checks it's this account's. */
const formFolder = (form: FormData) => {
  const id = formText(form, "folderId");
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
};

/** Docs open to the person, with what they may do (the database checks every write again). */
async function access(sub: string, need: "view" | "edit" | "delete") {
  const ctx = await requireModule(sub, "docs");
  const can = docAccess(ctx);
  if (!can.view) throw new UserFacingError("You can't open docs here.");
  if (need === "edit" && !can.edit) throw new UserFacingError("You can view docs here but not edit them.");
  if (need === "delete" && !can.delete) throw new UserFacingError("Only people who can delete docs can do that.");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}

/** "New doc": a blank doc, then its editor. */
export async function createDocAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const result = await runAction(async () => {
    const scope = await access(sub, "edit");
    id = (await asUser((tx) => createDoc(tx, scope, { title: formText(form, "title") || "Untitled document" }))).id;
  }, "createDoc");
  if (result?.error || !id) return result;
  revalidatePath(base(sub));
  redirect(`${base(sub)}/${id}`);
}

export type SaveDocResult = { ok: true; revision: number; updatedAt: string; editedAt: string; title: string } | { ok: false; error: string; conflictRevision?: number };

/** The editor's autosave. A save made on an older revision is refused (someone else saved in between). */
export async function saveDocAction(sub: string, docId: string, input: { title?: string; html?: string; baseRevision: number }): Promise<SaveDocResult> {
  try {
    const scope = await access(sub, "edit");
    const saved = await asUser((tx) => saveDoc(tx, scope, docId, { title: input.title, html: input.html, baseRevision: input.baseRevision }));
    return { ok: true, revision: saved.revision, updatedAt: saved.updatedAt.toISOString(), editedAt: saved.editedAt.toISOString(), title: saved.title };
  } catch (error) {
    if (error instanceof DocConflictError) return { ok: false, error: error.message, conflictRevision: error.revision };
    if (error instanceof UserFacingError) return { ok: false, error: error.message };
    console.error(error);
    Sentry.captureException(error, { tags: { kind: "server_action", action: "saveDoc" } });
    return { ok: false, error: "Couldn't save. Check your connection; we'll keep trying." };
  }
}

export async function binDocAction(sub: string, docId: string, _: ActionState, __: FormData): Promise<ActionState> {
  let folderId: string | null = null;
  const result = await runAction(async () => {
    const scope = await access(sub, "delete");
    folderId = (await asUser((tx) => setDocBinned(tx, scope, docId, true))).folderId;
  }, "binDoc");
  if (result?.error) return result;
  revalidatePath(base(sub));
  revalidatePath(`/s/${sub}/media`);
  // Back to the folder it was in (it now shows under Archived there); people without the Library get the old list.
  redirect(canUseLibrary(await requireModule(sub, "docs")) ? `/s/${sub}/media?f=${folderId ?? "unfiled"}` : base(sub));
}

export async function restoreDocAction(sub: string, docId: string, _: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    const scope = await access(sub, "delete");
    await asUser((tx) => setDocBinned(tx, scope, docId, false));
    revalidatePath(base(sub), "layout");
  }, "restoreDoc");
}

/**
 * "Import": a Word file (or a Google Docs file picked from Drive, sent as its Word export) or a Google Docs link
 * becomes a doc, with its comments. The file is kept in the docs bucket for download (as the person: storage rules).
 */
export async function importDocAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const result = await runAction(async () => {
    const scope = await access(sub, "edit");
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

export async function deleteDocForeverAction(sub: string, docId: string, _: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    await access(sub, "delete");
    const { originalPath } = await asUser((tx) => deleteDocForever(tx, sub, docId));
    // The imported file and the doc's images go too (as the person: storage rules let people who can delete docs
    // remove them).
    const supabase = await createSupabaseServerClient();
    if (originalPath) await supabase.storage.from(DOCS_BUCKET).remove([originalPath]).catch(() => undefined);
    await removeDocImages(supabase, sub, docId).catch((e: unknown) => console.error("doc images cleanup failed", e));
    revalidatePath(base(sub), "layout");
  }, "deleteDocForever");
}

export async function nameDocVersionAction(sub: string, docId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const scope = await access(sub, "edit");
    await asUser((tx) => nameCurrentDocVersion(tx, scope, docId, formText(form, "label")));
    revalidatePath(`${base(sub)}/${docId}`);
  }, "nameDocVersion");
}

export async function restoreDocVersionAction(sub: string, docId: string, versionId: string, _: ActionState, __: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const scope = await access(sub, "edit");
    await asUser(async (tx) => {
      await restoreDocVersion(tx, scope, docId, versionId);
      // Open comments whose text is in the restored version get their highlight back.
      await reanchorDocComments(tx, sub, docId);
    });
  }, "restoreDocVersion");
  if (result?.error) return result;
  revalidatePath(`${base(sub)}/${docId}`, "layout");
  redirect(`${base(sub)}/${docId}`);
}

// ── Comments (docs/DOCS.md "Comments") ───────────────────────────────────────────────────────────────────────────
// Called by the editor's comments panel, which keeps its own state (no page refresh, so the editor isn't reset).

export type CommentResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; conflictRevision?: number };

async function commentStep<T extends object>(name: string, fn: () => Promise<T>): Promise<CommentResult<T>> {
  try {
    return { ok: true, ...(await fn()) };
  } catch (error) {
    if (error instanceof DocConflictError) return { ok: false, error: error.message, conflictRevision: error.revision };
    if (error instanceof UserFacingError) return { ok: false, error: error.message };
    console.error(error);
    Sentry.captureException(error, { tags: { kind: "server_action", action: name } });
    return { ok: false, error: "Something went wrong. Try again." };
  }
}

/** Every image of a doc (all its versions'): listed and removed a page at a time. */
async function removeDocImages(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>, sub: string, docId: string) {
  const folder = docImageFolder(sub, docId);
  const bucket = supabase.storage.from(DOC_IMAGES_BUCKET);
  for (let round = 0; round < 20; round++) {
    const { data, error } = await bucket.list(folder, { limit: 1000 });
    if (error) throw new Error(error.message);
    const names = (data ?? []).filter((f) => f.name && f.id !== null).map((f) => `${folder}/${f.name}`);
    if (!names.length) return;
    const { error: removeError } = await bucket.remove(names);
    if (removeError) throw new Error(removeError.message);
  }
}

/**
 * An image pasted, dropped or chosen in the editor (docs/DOCS.md "Images"): re-encoded, then stored in the doc's folder
 * of the doc-images bucket as the person (storage rules: docs.edit). The editor puts its public link in the doc.
 */
export async function uploadDocImageAction(sub: string, docId: string, form: FormData): Promise<CommentResult<{ url: string }>> {
  return commentStep("uploadDocImage", async () => {
    await access(sub, "edit");
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new UserFacingError("Choose an image.");
    if (file.size > DOC_IMAGE_MAX_BYTES) throw new UserFacingError("Images can be up to 10 MB.");
    if (!(await asUser((tx) => getDoc(tx, sub, docId)))) throw new UserFacingError("This doc was deleted.");
    const data = await prepareDocImage(Buffer.from(await file.arrayBuffer()));
    const path = docImagePath(sub, docId);
    const bucket = (await createSupabaseServerClient()).storage.from(DOC_IMAGES_BUCKET);
    const { error } = await bucket.upload(path, new Uint8Array(data), { contentType: "image/webp", cacheControl: "31536000", upsert: false });
    if (error) {
      console.error("doc image upload failed", error.message);
      throw new UserFacingError("The image couldn't be saved. Please try again.");
    }
    return { url: bucket.getPublicUrl(path).data.publicUrl };
  });
}

async function state(sub: string, docId: string): Promise<DocCommentsState> {
  return asUser(async (tx) => {
    const doc = await getDoc(tx, sub, docId);
    if (!doc) throw new UserFacingError("This doc was deleted.");
    return { threads: commentsView(await listDocComments(tx, sub, docId, { html: doc.html })), revision: doc.revision, allowComments: doc.allowComments };
  });
}

/** The comments, and the doc's revision (the editor fetches the doc when someone else saved). */
export async function docCommentsAction(sub: string, docId: string): Promise<CommentResult<DocCommentsState>> {
  return commentStep("docComments", async () => {
    await access(sub, "view");
    return state(sub, docId);
  });
}

/** The doc as saved now: the editor merges in other people's comment highlights, or shows a viewer the latest. */
export async function loadDocAction(sub: string, docId: string): Promise<CommentResult<{ html: string; title: string; revision: number }>> {
  return commentStep("loadDoc", async () => {
    await access(sub, "view");
    const doc = await asUser((tx) => getDoc(tx, sub, docId));
    if (!doc) throw new UserFacingError("This doc was deleted.");
    return { html: doc.html, title: doc.title, revision: doc.revision };
  });
}

export async function addDocCommentAction(sub: string, docId: string, input: { body: string; quote?: string | null; parentId?: string | null }): Promise<CommentResult<DocCommentsState & { id: string }>> {
  return commentStep("addDocComment", async () => {
    const scope = await access(sub, "view");
    const { id } = await asUser((tx) => addDocComment(tx, scope, docId, { body: input.body, quote: input.quote ?? null, parentId: input.parentId ?? null }));
    return { id, ...(await state(sub, docId)) };
  });
}

export async function editDocCommentAction(sub: string, docId: string, commentId: string, body: string): Promise<CommentResult<DocCommentsState>> {
  return commentStep("editDocComment", async () => {
    const scope = await access(sub, "view");
    await asUser((tx) => editDocComment(tx, scope, commentId, body));
    return state(sub, docId);
  });
}

export async function resolveDocCommentAction(sub: string, docId: string, commentId: string, resolved: boolean): Promise<CommentResult<DocCommentsState>> {
  return commentStep("resolveDocComment", async () => {
    await access(sub, "view");
    await asUser((tx) => setDocCommentResolved(tx, sub, commentId, resolved));
    return state(sub, docId);
  });
}

export async function deleteDocCommentAction(sub: string, docId: string, commentId: string): Promise<CommentResult<DocCommentsState>> {
  return commentStep("deleteDocComment", async () => {
    await access(sub, "view");
    await asUser((tx) => deleteDocComment(tx, sub, commentId));
    return state(sub, docId);
  });
}

export async function setDocCommentingAction(sub: string, docId: string, allow: boolean): Promise<CommentResult<DocCommentsState>> {
  return commentStep("setDocCommenting", async () => {
    const scope = await access(sub, "edit");
    await asUser((tx) => setDocCommenting(tx, scope, docId, allow));
    return state(sub, docId);
  });
}

/** Saves comment highlights only (people who can view but not edit; the database checks nothing else changed). */
export async function saveDocMarksAction(sub: string, docId: string, input: { html: string; baseRevision: number }): Promise<CommentResult<{ revision: number }>> {
  return commentStep("saveDocMarks", async () => {
    await access(sub, "view");
    return { revision: await asUser((tx) => saveDocCommentMarks(tx, docId, input.html, input.baseRevision)) };
  });
}
