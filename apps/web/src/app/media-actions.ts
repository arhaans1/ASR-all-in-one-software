"use server";

import { archiveMedia, dimensions, folderCategory, listLibraryFolders, listMedia, MEDIA_FOLDERS, MEDIA_MIME, mediaFileUrl, mediaUploadPath, registerMediaUpload, pickLibraryMedia, shareableFileLink, syncOnboardingFiles, updateMedia, UserFacingError, type LibraryFile, type LibraryFolder, type LibraryPickKind, type MediaItem } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { audienceOrigin } from "@/lib/audience-origin";
import { putServerFile, removeFile } from "@/lib/library-storage";
import { asUser, canUseLibrary, requireMediaLibrary, requireSubAccount } from "@/lib/session";

/**
 * The Library's images, through the editors' upload buttons, and its pickers (docs/ONBOARDING-REVAMP.md §4); every other
 * upload goes through the upload tray (lib/upload-store.ts). Files go to Cloudflare R2 when it's set up, else
 * Supabase Storage with the person's own session (lib/library-storage.ts, docs/R2.md).
 */
const UPLOAD_MAX = 10 * 1024 * 1024;
const libraryPath = (sub: string) => `/s/${sub}/media`;
function revalidateLibrary(sub: string) {
  revalidatePath(libraryPath(sub));
}
/** A logo, photo or testimonial added or re-filed in the Library ticks its onboarding step (docs/ONBOARDING-REVAMP.md "Files from the Library"). */
async function syncOnboarding(sub: string) {
  const { ticked, unlocked } = await asUser((tx) => syncOnboardingFiles(tx, sub)).catch(() => ({ ticked: [] as string[], unlocked: false }));
  if (ticked.length) revalidatePath(`/s/${sub}/dashboard`, "layout");
  if (unlocked) revalidatePath(`/s/${sub}`, "layout");
}
const uuidOrNull = (v: unknown) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

/** The category for an upload: the one asked for, else the one the Library folder collects (Logos → brand), else other. */
async function categoryFor(asked: unknown, folderId: string | null): Promise<string> {
  if (typeof asked === "string" && (MEDIA_FOLDERS as readonly string[]).includes(asked)) return asked;
  return folderId ? asUser((tx) => folderCategory(tx, folderId)) : "other";
}

/** Uploads the form's image with the person's own session and records it in the library. */
async function storeUpload(subAccountId: string, form: FormData) {
  const ctx = await requireMediaLibrary(subAccountId);
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) throw new UserFacingError("Choose an image.");
  if (!(MEDIA_MIME as readonly string[]).includes(file.type)) throw new UserFacingError("Use a PNG, JPEG, WebP or GIF image.");
  if (file.size > UPLOAD_MAX) throw new UserFacingError("Images can be up to 10 MB.");
  const folderId = uuidOrNull(form.get("folderId"));
  const folder = await categoryFor(form.get("folder"), folderId);
  const funnelId = String(form.get("funnelId") ?? "") || null;
  const bytes = Buffer.from(await file.arrayBuffer());
  const size = await dimensions(bytes).catch(() => null);
  if (!size?.width) throw new UserFacingError("That file isn't a readable image.");
  const path = mediaUploadPath(subAccountId, folder, file.name);
  const storage = await putServerFile(subAccountId, "media", path, new Uint8Array(bytes), file.type);
  const id = await asUser((tx) =>
    registerMediaUpload(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { path, storage, name: file.name.slice(0, 200), mime: file.type as (typeof MEDIA_MIME)[number], sizeBytes: file.size, width: size.width, height: size.height, folder: folder as "other", folderId, funnelId }),
  ).catch(async (error) => {
    if (storage === "r2") await removeFile("media", storage, path);
    throw error;
  });
  revalidateLibrary(subAccountId);
  await syncOnboarding(subAccountId);
  return { id, url: mediaFileUrl({ path, storage }) };
}

export async function uploadMediaAction(subAccountId: string, form: FormData): Promise<DataResult<string>> {
  return runDataAction(async () => (await storeUpload(subAccountId, form)).id, "uploadMedia");
}

/** For image fields that upload in place (the email designer): returns the image's public address. */
export async function uploadMediaImageAction(subAccountId: string, form: FormData): Promise<DataResult<{ id: string; url: string }>> {
  return runDataAction(async () => {
    const { id, url } = await storeUpload(subAccountId, form);
    return { id, url };
  }, "uploadMedia");
}

export async function updateMediaAction(subAccountId: string, id: string, input: { name?: string; folder?: string; tags?: string[] }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    await asUser((tx) => updateMedia(tx, subAccountId, id, input as { folder?: "other" }));
    revalidateLibrary(subAccountId);
    if (input.folder) await syncOnboarding(subAccountId);
    return null;
  });
}

export async function archiveMediaAction(subAccountId: string, id: string, archived: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    await asUser((tx) => archiveMedia(tx, subAccountId, id, archived));
    revalidateLibrary(subAccountId);
    return null;
  });
}

/** For the image picker in the page, funnel and email editors (images only), and the social composer (`kind: "all"`). */
export async function listMediaAction(subAccountId: string, folder: string | null, kind: "image" | "all" = "image"): Promise<DataResult<MediaItem[]>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    return asUser((tx) => listMedia(tx, subAccountId, { folder, kind }));
  });
}

const PICK_KINDS: readonly LibraryPickKind[] = ["image", "video", "media", "download", "link"];

/**
 * "Add from Library" on media fields (components/library-picker.tsx): one page of the account's images and/or videos
 * (public media only), as the signed-in person (RLS), plus the folders on the first page. `folderId`: a folder,
 * "unfiled", or "all".
 */
export async function pickLibraryMediaAction(
  subAccountId: string,
  input: { kind: LibraryPickKind; folderId?: string; query?: string; before?: string | null },
): Promise<DataResult<{ files: LibraryFile[]; next: string | null; folders: LibraryFolder[] | null }>> {
  return runDataAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    if (!canUseLibrary(ctx)) throw new UserFacingError("You don't have access to this account's Library.");
    const kind = PICK_KINDS.includes(input.kind) ? input.kind : "media";
    const folderId = input.folderId === "unfiled" ? null : uuidOrNull(input.folderId) ?? undefined;
    const query = typeof input.query === "string" ? input.query : "";
    const before = typeof input.before === "string" && input.before ? input.before : null;
    return asUser(async (tx) => {
      const page = await pickLibraryMedia(tx, subAccountId, { kind, folderId, query, before });
      return { ...page, folders: before ? null : (await listLibraryFolders(tx, subAccountId)).filter((f) => !f.hidden) };
    });
  }, "pickLibraryMedia");
}

/**
 * A link that opens a Library file, for a message, email, automation or button (components/library-link-picker.tsx), on
 * the client's own working domain when it has one. A private document's public link is turned on if it was off
 * (`turnedOn`), as the signed-in person (RLS).
 */
export async function libraryFileLinkAction(subAccountId: string, fileId: string): Promise<DataResult<{ url: string; turnedOn: boolean }>> {
  return runDataAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    if (!canUseLibrary(ctx)) throw new UserFacingError("You don't have access to this account's Library.");
    const id = uuidOrNull(fileId);
    if (!id) throw new UserFacingError("That file isn't in this Library.");
    const link = await asUser((tx) => shareableFileLink(tx, { subAccountId, userId: ctx.userId }, id));
    if (link.turnedOn) revalidateLibrary(subAccountId);
    return { url: `${await audienceOrigin(subAccountId)}${link.path}`, turnedOn: link.turnedOn };
  }, "libraryFileLink");
}
