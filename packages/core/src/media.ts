import { mediaAssets, mediaFolders, type UserTx } from "@asr/db";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { mediaPublicUrl } from "./ai-gen/images";
import { MEDIA_FOLDERS, type MediaFolderItem, type MediaItem } from "./media-client";

export type { MediaItem };
export { isSpaceFolder, SPACE_FOLDERS, type MediaFolderItem, type SpaceFolder } from "./media-client";
import { UserFacingError } from "./errors";
import { descNullsLast } from "./sql-order";

/**
 * The media library (docs/AI-GENERATORS.md): images per client account in folders, uploaded with
 * the person's own Supabase session (Storage RLS applies) or made by the generators. Files live in
 * the public "media" bucket under "<sub_account_id>/<folder>/...". Archive instead of delete.
 */

export const MEDIA_MIME = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const MEDIA_MAX_BYTES = 15 * 1024 * 1024;
/** Videos (for the social planner): MP4 / MOV up to 50 MB, uploaded straight from the browser to Storage. */
export const MEDIA_VIDEO_MIME = ["video/mp4", "video/quicktime"] as const;
export const MEDIA_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
/** PDFs (case studies, brand guides) in Space: checked by their first bytes, up to 10 MB. */
export const MEDIA_DOC_MIME = ["application/pdf"] as const;
export const MEDIA_DOC_MAX_BYTES = 10 * 1024 * 1024;
export const isPdf = (bytes: Uint8Array) => bytes.length > 5 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-";
const tag = z.string().trim().toLowerCase().regex(/^[a-z0-9_:-]{1,60}$/, "Tags use letters, numbers, - _ :");

export const mediaUploadInput = z.object({
  path: z.string().min(40).max(500),
  name: z.string().trim().min(1).max(200),
  mime: z.enum([...MEDIA_MIME, ...MEDIA_VIDEO_MIME, ...MEDIA_DOC_MIME]),
  sizeBytes: z.number().int().min(1).max(MEDIA_VIDEO_MAX_BYTES),
  width: z.number().int().min(1).max(20000).nullable().optional(),
  height: z.number().int().min(1).max(20000).nullable().optional(),
  folder: z.enum(MEDIA_FOLDERS).default("other"),
  folderId: z.string().uuid().nullable().optional(),
  funnelId: z.string().uuid().nullable().optional(),
  tags: z.array(tag).max(20).default([]),
});

/** A safe storage path for a new upload (the browser uploads to it, then registers it). */
export function mediaUploadPath(subAccountId: string, folder: string, fileName: string) {
  const ext = (/\.([a-z0-9]{2,5})$/i.exec(fileName)?.[1] ?? "png").toLowerCase().replace(/^jpeg$/, "jpg");
  const safeFolder = (MEDIA_FOLDERS as readonly string[]).includes(folder) ? folder : "other";
  return `${subAccountId}/${safeFolder}/${crypto.randomUUID()}.${ext}`;
}


/** `kind`: "image" (the default: image pickers), "video", "all" (images and videos: the social composer, Meta Ads) or "files" (PDFs too: the library page and Space). */
/** `folderId`: a folder inside `folder` (Space); `null` lists the folder's top level only; left out, everything in it. */
export async function listMedia(tx: UserTx, subAccountId: string, opts: { folder?: string | null; folderId?: string | null; archived?: boolean; funnelId?: string | null; kind?: "image" | "video" | "all" | "files" } = {}): Promise<MediaItem[]> {
  const where = [eq(mediaAssets.subAccountId, subAccountId), opts.archived ? isNotNull(mediaAssets.deletedAt) : isNull(mediaAssets.deletedAt)];
  const kind = opts.kind ?? "image";
  if (kind === "all") where.push(sql`(${mediaAssets.mime} like 'image/%' or ${mediaAssets.mime} like 'video/%')`);
  else if (kind !== "files") where.push(kind === "video" ? sql`${mediaAssets.mime} like 'video/%'` : sql`${mediaAssets.mime} like 'image/%'`);
  if (opts.folder && (MEDIA_FOLDERS as readonly string[]).includes(opts.folder)) where.push(eq(mediaAssets.folder, opts.folder));
  if (opts.funnelId) where.push(eq(mediaAssets.funnelId, opts.funnelId));
  if (opts.folderId !== undefined) where.push(opts.folderId ? eq(mediaAssets.folderId, opts.folderId) : isNull(mediaAssets.folderId));
  const rows = await tx.select().from(mediaAssets).where(and(...where)).orderBy(descNullsLast(mediaAssets.createdAt)).limit(500);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    folder: r.folder,
    folderId: r.folderId,
    createdBy: r.createdBy,
    path: r.path,
    url: mediaPublicUrl(r.path),
    draftUrl: r.draftPath ? mediaPublicUrl(r.draftPath) : null,
    mime: r.mime,
    sizeBytes: r.sizeBytes,
    width: r.width,
    height: r.height,
    tags: r.tags,
    role: r.role,
    generated: r.generated,
    jobId: r.jobId,
    funnelId: r.funnelId,
    quality: r.quality,
    archived: !!r.deletedAt,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** Records a file the person just uploaded to Storage under this account. */
export async function registerMediaUpload(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: z.input<typeof mediaUploadInput>) {
  const d = mediaUploadInput.parse(input);
  if (!d.path.startsWith(`${scope.subAccountId}/`) || d.path.includes("..")) throw new UserFacingError("That file isn't in this account's library.");
  if ((MEDIA_MIME as readonly string[]).includes(d.mime) && d.sizeBytes > MEDIA_MAX_BYTES) throw new UserFacingError("Images can be up to 15 MB.");
  if ((MEDIA_DOC_MIME as readonly string[]).includes(d.mime) && d.sizeBytes > MEDIA_DOC_MAX_BYTES) throw new UserFacingError("PDFs can be up to 10 MB.");
  try {
    const [row] = await tx
      .insert(mediaAssets)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, funnelId: d.funnelId ?? null, folder: d.folder, folderId: d.folderId ?? null, name: d.name, path: d.path, mime: d.mime, sizeBytes: d.sizeBytes, width: d.width ?? null, height: d.height ?? null, tags: d.tags, createdBy: scope.userId })
      .returning({ id: mediaAssets.id });
    return row!.id;
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "42501") throw new UserFacingError("You can't add files to this library.");
    if (code === "23505") throw new UserFacingError("That file is already in the library.");
    if (code === "23514" || code === "23503") throw new UserFacingError("That folder isn't in this part of the library.");
    throw error;
  }
}

export const mediaUpdateInput = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  folder: z.enum(MEDIA_FOLDERS).optional(),
  folderId: z.string().uuid().nullable().optional(),
  tags: z.array(tag).max(20).optional(),
  funnelId: z.string().uuid().nullable().optional(),
});
export async function updateMedia(tx: UserTx, subAccountId: string, id: string, input: z.input<typeof mediaUpdateInput>) {
  const d = mediaUpdateInput.parse(input);
  // Moving to another library folder leaves any folder inside the old one.
  const folderId = d.folderId !== undefined ? d.folderId : d.folder ? null : undefined;
  const rows = await tx
    .update(mediaAssets)
    .set({ ...(d.name !== undefined ? { name: d.name } : {}), ...(d.folder ? { folder: d.folder } : {}), ...(folderId !== undefined ? { folderId } : {}), ...(d.tags ? { tags: d.tags } : {}), ...(d.funnelId !== undefined ? { funnelId: d.funnelId } : {}) })
    .where(and(eq(mediaAssets.id, id), eq(mediaAssets.subAccountId, subAccountId)))
    .returning({ id: mediaAssets.id })
    .catch(folderError);
  if (!rows.length) throw new UserFacingError("You can't change that file.");
}
/** Archive (hidden from pickers; nothing is removed) or bring back. */
export async function archiveMedia(tx: UserTx, subAccountId: string, id: string, archived: boolean) {
  const rows = await tx
    .update(mediaAssets)
    .set({ deletedAt: archived ? sql`now()` : null })
    .where(and(eq(mediaAssets.id, id), eq(mediaAssets.subAccountId, subAccountId)))
    .returning({ id: mediaAssets.id });
  if (!rows.length) throw new UserFacingError("You can't change that file.");
}

// ── Folders inside library folders (Space, docs/ONBOARDING-REVAMP.md §4) ─────────────────────────────────────────

function folderError(error: unknown): never {
  const code = (error as { cause?: { code?: string } }).cause?.code;
  if (code === "42501") throw new UserFacingError("You can't change that here.");
  if (code === "23514") throw new UserFacingError("That can't go there. Use a name without a slash, in the same part of the library.");
  if (code === "23503") throw new UserFacingError("That folder isn't in this part of the library.");
  throw error;
}

const folderName = z.string().trim().min(1, "Name the folder.").max(80, "Use up to 80 characters.").refine((v) => !v.includes("/"), "Folder names can't have a slash.");

/** The folders in a library folder (every level), with how many files and folders each holds. */
export async function listMediaFolders(tx: UserTx, subAccountId: string, folder: string): Promise<MediaFolderItem[]> {
  if (!(MEDIA_FOLDERS as readonly string[]).includes(folder)) return [];
  const rows = await tx
    .select({
      id: mediaFolders.id,
      folder: mediaFolders.folder,
      parentId: mediaFolders.parentId,
      name: mediaFolders.name,
      createdBy: mediaFolders.createdBy,
      files: sql<number>`(select count(*)::int from ${mediaAssets} a where a.folder_id = ${mediaFolders.id} and a.deleted_at is null)`,
    })
    .from(mediaFolders)
    .where(and(eq(mediaFolders.subAccountId, subAccountId), eq(mediaFolders.folder, folder)))
    .orderBy(asc(sql`lower(${mediaFolders.name})`));
  return rows.map((r) => ({ ...r, folders: rows.filter((c) => c.parentId === r.id).length }));
}

/** Breadcrumb from the library folder down to this folder (top first). */
export function folderTrail(folders: MediaFolderItem[], id: string | null): MediaFolderItem[] {
  const trail: MediaFolderItem[] = [];
  for (let f = folders.find((x) => x.id === id); f && trail.length < 50; f = folders.find((x) => x.id === f!.parentId)) trail.unshift(f);
  return trail;
}

export async function createMediaFolder(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: { folder: string; parentId: string | null; name: string }) {
  const folder = z.enum(MEDIA_FOLDERS).parse(input.folder);
  const name = folderName.parse(input.name);
  const [row] = await tx
    .insert(mediaFolders)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, folder, parentId: input.parentId, name, createdBy: scope.userId })
    .returning({ id: mediaFolders.id })
    .catch(folderError);
  return row!.id;
}

export async function renameMediaFolder(tx: UserTx, subAccountId: string, id: string, name: string) {
  const rows = await tx
    .update(mediaFolders)
    .set({ name: folderName.parse(name) })
    .where(and(eq(mediaFolders.subAccountId, subAccountId), eq(mediaFolders.id, id)))
    .returning({ id: mediaFolders.id })
    .catch(folderError);
  if (!rows.length) throw new UserFacingError("You can't rename that folder.");
}

/** Moves a folder under another one of the same library folder (or to its top level). */
export async function moveMediaFolder(tx: UserTx, subAccountId: string, id: string, parentId: string | null) {
  const rows = await tx
    .update(mediaFolders)
    .set({ parentId })
    .where(and(eq(mediaFolders.subAccountId, subAccountId), eq(mediaFolders.id, id)))
    .returning({ id: mediaFolders.id })
    .catch(folderError);
  if (!rows.length) throw new UserFacingError("You can't move that folder.");
}

/**
 * Removes a folder. Its files and folders move up to where it was (nothing is lost); only then is it deleted. Files
 * the person may not change (the team's, for a client) block it, and the whole step is undone.
 */
export async function deleteMediaFolder(tx: UserTx, subAccountId: string, id: string) {
  const [f] = await tx.select({ parentId: mediaFolders.parentId }).from(mediaFolders).where(and(eq(mediaFolders.subAccountId, subAccountId), eq(mediaFolders.id, id)));
  if (!f) throw new UserFacingError("That folder is gone already.");
  await tx.transaction(async (inner) => {
    const held = await inner.select({ id: mediaAssets.id }).from(mediaAssets).where(and(eq(mediaAssets.subAccountId, subAccountId), eq(mediaAssets.folderId, id)));
    const moved = await inner.update(mediaAssets).set({ folderId: f.parentId }).where(and(eq(mediaAssets.subAccountId, subAccountId), eq(mediaAssets.folderId, id))).returning({ id: mediaAssets.id }).catch(folderError);
    if (moved.length < held.length) throw new UserFacingError("This folder has files you can't move. Ask the team to remove it.");
    await inner.update(mediaFolders).set({ parentId: f.parentId }).where(and(eq(mediaFolders.subAccountId, subAccountId), eq(mediaFolders.parentId, id))).catch(folderError);
    const gone = await inner.delete(mediaFolders).where(and(eq(mediaFolders.subAccountId, subAccountId), eq(mediaFolders.id, id))).returning({ id: mediaFolders.id }).catch(folderError);
    if (!gone.length) throw new UserFacingError("You can't remove that folder.");
  });
}
