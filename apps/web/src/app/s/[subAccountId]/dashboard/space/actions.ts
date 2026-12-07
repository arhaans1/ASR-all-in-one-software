"use server";

import {
  archiveMedia,
  createMediaFolder,
  deleteMediaFolder,
  dimensions,
  isPdf,
  isSpaceFolder,
  MEDIA_BUCKET,
  MEDIA_DOC_MAX_BYTES,
  MEDIA_MIME,
  MEDIA_VIDEO_MAX_BYTES,
  MEDIA_VIDEO_MIME,
  mediaUploadPath,
  moveMediaFolder,
  registerMediaUpload,
  renameMediaFolder,
  updateMedia,
  UserFacingError,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { requireSpace } from "@/lib/dashboard-tabs";
import { asUser } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Space (docs/ONBOARDING-REVAMP.md §4): the account's files in the media library's client folders. Everything runs
 * as the signed-in person: Storage RLS checks the upload, table RLS who may add, rename, move or archive what.
 */
const IMAGE_MAX = 10 * 1024 * 1024;
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "application/pdf": "pdf", "video/mp4": "mp4", "video/quicktime": "mov" };

function refresh(sub: string) {
  revalidatePath(`/s/${sub}/dashboard/space`);
  revalidatePath(`/s/${sub}/media`);
}
function spaceFolder(folder: unknown) {
  const f = String(folder ?? "");
  if (!isSpaceFolder(f)) throw new UserFacingError("Pick a folder in Space.");
  return f;
}
const folderIdOf = (v: unknown) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
const scopeOf = (ctx: Awaited<ReturnType<typeof requireSpace>>, sub: string) => ({ agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId });

/** Images (PNG, JPEG, WebP, GIF) and PDFs, up to 10 MB, checked by their bytes; videos use startSpaceVideoAction. */
export async function uploadSpaceFileAction(sub: string, form: FormData): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireSpace(sub);
    const folder = spaceFolder(form.get("folder"));
    const folderId = folderIdOf(form.get("folderId"));
    const file = form.get("file");
    if (!(file instanceof File) || !file.size) throw new UserFacingError("Choose a file.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    let mime: string;
    let size: { width: number; height: number } | null = null;
    if (file.type === "application/pdf") {
      if (file.size > MEDIA_DOC_MAX_BYTES) throw new UserFacingError("PDFs can be up to 10 MB.");
      if (!isPdf(bytes)) throw new UserFacingError("That file isn't a readable PDF.");
      mime = "application/pdf";
    } else if ((MEDIA_MIME as readonly string[]).includes(file.type)) {
      if (file.size > IMAGE_MAX) throw new UserFacingError("Images can be up to 10 MB.");
      const d = await dimensions(Buffer.from(bytes)).catch(() => null);
      if (!d?.width || !d.height) throw new UserFacingError("That file isn't a readable image.");
      size = { width: d.width, height: d.height };
      mime = file.type;
    } else {
      throw new UserFacingError("Use an image (PNG, JPEG, WebP, GIF), a PDF, or an MP4 / MOV video.");
    }
    const path = mediaUploadPath(sub, folder, `file.${EXT[mime]}`);
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.storage.from(MEDIA_BUCKET).upload(path, bytes, { contentType: mime, upsert: false });
    if (error) {
      console.error("space upload failed", error.message);
      throw new UserFacingError("Upload failed. You may not be able to add files here; please try again.");
    }
    const id = await asUser((tx) =>
      registerMediaUpload(tx, scopeOf(ctx, sub), { path, name: file.name.slice(0, 200) || "File", mime: mime as "application/pdf", sizeBytes: file.size, width: size?.width ?? null, height: size?.height ?? null, folder, folderId }),
    );
    refresh(sub);
    return id;
  }, "uploadSpaceFile");
}

/** Videos go straight from the browser to Storage on a one-time address made with the person's session. */
export async function startSpaceVideoAction(sub: string, input: { mime: string; size: number; folder: string }): Promise<DataResult<{ path: string; signedUrl: string }>> {
  return runDataAction(async () => {
    await requireSpace(sub);
    const folder = spaceFolder(input.folder);
    if (!(MEDIA_VIDEO_MIME as readonly string[]).includes(input.mime)) throw new UserFacingError("Use an MP4 or MOV video.");
    if (!(input.size > 0) || input.size > MEDIA_VIDEO_MAX_BYTES) throw new UserFacingError("Videos can be up to 50 MB.");
    const path = mediaUploadPath(sub, folder, `video.${EXT[input.mime]}`);
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path);
    if (error || !data) {
      console.error("space video upload url failed", error?.message);
      throw new UserFacingError("You can't upload videos here, or the upload couldn't start. Please try again.");
    }
    return { path, signedUrl: data.signedUrl };
  }, "startSpaceVideo");
}

export async function finishSpaceVideoAction(sub: string, input: { path: string; name: string; mime: string; size: number; folder: string; folderId: string | null }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireSpace(sub);
    const folder = spaceFolder(input.folder);
    if (!(MEDIA_VIDEO_MIME as readonly string[]).includes(input.mime)) throw new UserFacingError("Use an MP4 or MOV video.");
    if (!input.path.startsWith(`${sub}/${folder}/`)) throw new UserFacingError("That file isn't in this folder.");
    const id = await asUser((tx) =>
      registerMediaUpload(tx, scopeOf(ctx, sub), { path: input.path, name: input.name.slice(0, 200) || "Video", mime: input.mime as "video/mp4", sizeBytes: input.size, folder, folderId: folderIdOf(input.folderId) }),
    );
    refresh(sub);
    return id;
  }, "finishSpaceVideo");
}

export async function renameSpaceFileAction(sub: string, id: string, name: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireSpace(sub);
    await asUser((tx) => updateMedia(tx, sub, id, { name }));
    refresh(sub);
    return null;
  });
}

/** Into another Space folder and/or a folder inside it (`folderId` null: the top level). */
export async function moveSpaceFileAction(sub: string, id: string, to: { folder: string; folderId: string | null }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireSpace(sub);
    await asUser((tx) => updateMedia(tx, sub, id, { folder: spaceFolder(to.folder), folderId: folderIdOf(to.folderId) }));
    refresh(sub);
    return null;
  });
}

/** "Delete" archives the file (it stays in the media library's Archived view, so nothing is lost by mistake). */
export async function archiveSpaceFileAction(sub: string, id: string, archived: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireSpace(sub);
    await asUser((tx) => archiveMedia(tx, sub, id, archived));
    refresh(sub);
    return null;
  });
}

export async function createSpaceFolderAction(sub: string, input: { folder: string; parentId: string | null; name: string }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireSpace(sub);
    const id = await asUser((tx) => createMediaFolder(tx, scopeOf(ctx, sub), { folder: spaceFolder(input.folder), parentId: folderIdOf(input.parentId), name: input.name }));
    refresh(sub);
    return id;
  });
}

export async function renameSpaceFolderAction(sub: string, id: string, name: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireSpace(sub);
    await asUser((tx) => renameMediaFolder(tx, sub, id, name));
    refresh(sub);
    return null;
  });
}

export async function moveSpaceFolderAction(sub: string, id: string, parentId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireSpace(sub);
    await asUser((tx) => moveMediaFolder(tx, sub, id, folderIdOf(parentId)));
    refresh(sub);
    return null;
  });
}

/** Removes a folder; what was in it moves up a level. */
export async function deleteSpaceFolderAction(sub: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireSpace(sub);
    await asUser((tx) => deleteMediaFolder(tx, sub, id));
    refresh(sub);
    return null;
  });
}
