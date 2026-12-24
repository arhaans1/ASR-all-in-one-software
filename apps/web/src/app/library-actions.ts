"use server";

import {
  archiveMedia,
  createLibraryFolder,
  deleteLibraryFolder,
  getFilePublicLink,
  getLibraryFile,
  libraryShortCode,
  moveLibraryFiles,
  opensInline,
  syncOnboardingFiles,
  renameLibraryFile,
  replaceLibraryFile,
  setFilePublicLink,
  updateLibraryFolder,
  UserFacingError,
  type FilePublicLink,
  type LibraryFolder,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { audienceOrigin } from "@/lib/audience-origin";
import { runDataAction, type DataResult } from "@/lib/actions";
import { signedFileLink } from "@/lib/library-storage";
import { asUser, requireMediaLibrary } from "@/lib/session";

/**
 * The Library (docs/ONBOARDING-REVAMP.md §4): folders, moves and links (uploads: lib/upload-store.ts). Everything runs as the signed-in person:
 * RLS (app.library_can) and the database's fixed-folder rules decide. Files go to Cloudflare R2 when it's set up, else
 * Supabase Storage with their own session (lib/library-storage.ts, docs/R2.md).
 */

function refresh(sub: string) {
  revalidatePath(`/s/${sub}/media`);
}

/** A logo, photo or testimonial added or moved into its Library folder ticks its onboarding step (docs/ONBOARDING-REVAMP.md "Files from the Library"). */
async function syncOnboarding(sub: string) {
  const { ticked, unlocked } = await asUser((tx) => syncOnboardingFiles(tx, sub)).catch(() => ({ ticked: [] as string[], unlocked: false }));
  if (ticked.length) revalidatePath(`/s/${sub}/dashboard`, "layout");
  if (unlocked) revalidatePath(`/s/${sub}`, "layout");
}

async function scope(sub: string) {
  const ctx = await requireMediaLibrary(sub);
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}

export async function createFolderAction(sub: string, input: { parentId: string | null; name: string }): Promise<DataResult<LibraryFolder>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    const folder = await asUser((tx) => createLibraryFolder(tx, s, input));
    refresh(sub);
    return folder;
  }, "createLibraryFolder");
}

export async function updateFolderAction(sub: string, id: string, input: { name?: string; parentId?: string | null; hidden?: boolean }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    await asUser((tx) => updateLibraryFolder(tx, sub, id, input));
    refresh(sub);
    if (input.parentId !== undefined || input.name !== undefined) await syncOnboarding(sub);
    return null;
  }, "updateLibraryFolder");
}

export async function deleteFolderAction(sub: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteLibraryFolder(tx, sub, id));
    refresh(sub);
    return null;
  }, "deleteLibraryFolder");
}

export async function moveFilesAction(sub: string, ids: string[], folderId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    await asUser((tx) => moveLibraryFiles(tx, sub, ids, folderId));
    refresh(sub);
    await syncOnboarding(sub);
    return null;
  }, "moveLibraryFiles");
}

export async function renameFileAction(sub: string, id: string, name: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    await asUser((tx) => renameLibraryFile(tx, sub, id, name));
    refresh(sub);
    return null;
  }, "renameLibraryFile");
}

/** Delete = archive (an Archived view brings it back; nothing is removed). */
export async function archiveFileAction(sub: string, id: string, archived: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    await asUser((tx) => archiveMedia(tx, sub, id, archived));
    refresh(sub);
    return null;
  }, "archiveLibraryFile");
}

/**
 * The short link of an image or video (docs/ONBOARDING-REVAMP.md §4 "Short links"): its code, made now as the person (row-level
 * security) if it has none. The link opens on the client's own working domain when it has one, else on the address
 * the person is on (a white-label domain gives links on that domain).
 */
export async function shortLinkAction(sub: string, id: string): Promise<DataResult<{ code: string; url: string }>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    const code = await asUser((tx) => libraryShortCode(tx, sub, id, s.userId));
    if (!code) throw new UserFacingError("That file isn't in this Library.");
    return { code, url: `${await audienceOrigin(sub)}/f/${code}` };
  }, "libraryShortLink");
}

async function publicLinkOut(sub: string, link: FilePublicLink) {
  return { enabled: link.enabled, url: link.path ? `${await audienceOrigin(sub)}${link.path}` : null };
}

/** A private document's public link (docs/ONBOARDING-REVAMP.md §4 "Public links"): on or off, and its address (null: never turned on). */
export async function publicLinkAction(sub: string, id: string): Promise<DataResult<{ enabled: boolean; url: string | null }>> {
  return runDataAction(async () => {
    await scope(sub);
    return publicLinkOut(sub, await asUser((tx) => getFilePublicLink(tx, sub, id)));
  }, "libraryPublicLink");
}

export async function setPublicLinkAction(sub: string, id: string, on: boolean): Promise<DataResult<{ enabled: boolean; url: string | null }>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    const link = await asUser((tx) => setFilePublicLink(tx, s, id, on === true));
    refresh(sub);
    return publicLinkOut(sub, link);
  }, "setLibraryPublicLink");
}

/** A newer version of a private document (`newId`, just uploaded): the file keeps its links, the older version goes to Archived. */
export async function replaceFileAction(sub: string, id: string, newId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    await asUser((tx) => replaceLibraryFile(tx, sub, id, newId));
    refresh(sub);
    return null;
  }, "replaceLibraryFile");
}

/**
 * A link to open or download a file: the public address for images and videos, a 10-minute signed link for the rest.
 * Only types a browser may open in place do; anything else (HTML, SVG, code, archives…) always downloads.
 */
export async function fileLinkAction(sub: string, id: string, download: boolean): Promise<DataResult<{ url: string }>> {
  return runDataAction(async () => {
    await scope(sub);
    const file = await asUser((tx) => getLibraryFile(tx, sub, id));
    if (!file) throw new UserFacingError("That file isn't in this Library.");
    if (file.bucket === "media" && !download) return { url: file.url! };
    return { url: await signedFileLink(file.bucket, file.storage, file.path, 600, download || !opensInline(file.mime) ? file.name : undefined) };
  }, "libraryFileLink");
}
