import { mediaAssets, type UserTx } from "@asr/db";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { mediaPublicUrl } from "./ai-gen/images";
import { limitLabel, mediaFileUrl, UPLOAD_LIMITS } from "./file-storage";
import { MEDIA_FOLDERS, type MediaItem } from "./media-client";

export type { MediaItem };
import { storageLimitMessage, UserFacingError } from "./errors";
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
const tag = z.string().trim().toLowerCase().regex(/^[a-z0-9_:-]{1,60}$/, "Tags use letters, numbers, - _ :");

export const mediaUploadInput = z.object({
  path: z.string().min(40).max(500),
  name: z.string().trim().min(1).max(200),
  mime: z.enum([...MEDIA_MIME, ...MEDIA_VIDEO_MIME]),
  sizeBytes: z.number().int().min(1).max(UPLOAD_LIMITS.r2),
  width: z.number().int().min(1).max(20000).nullable().optional(),
  height: z.number().int().min(1).max(20000).nullable().optional(),
  folder: z.enum(MEDIA_FOLDERS).default("other"),
  /** The Library folder to put it in; left out, the agency's template files it by category (or Unfiled). */
  folderId: z.string().uuid().nullable().optional(),
  funnelId: z.string().uuid().nullable().optional(),
  tags: z.array(tag).max(20).default([]),
  /** Where the file was stored (docs/R2.md): Supabase Storage, or R2 when it's set up. */
  storage: z.enum(["supabase", "r2"]).default("supabase"),
});

/** A safe storage path for a new upload (the browser uploads to it, then registers it). */
export function mediaUploadPath(subAccountId: string, folder: string, fileName: string) {
  const ext = (/\.([a-z0-9]{2,5})$/i.exec(fileName)?.[1] ?? "png").toLowerCase();
  const safeFolder = (MEDIA_FOLDERS as readonly string[]).includes(folder) ? folder : "other";
  return `${subAccountId}/${safeFolder}/${crypto.randomUUID()}.${ext}`;
}


/** `kind`: "image" (the default: image pickers), "video", or "all" (the library page and the social composer). */
export async function listMedia(tx: UserTx, subAccountId: string, opts: { folder?: string | null; archived?: boolean; funnelId?: string | null; kind?: "image" | "video" | "all" } = {}): Promise<MediaItem[]> {
  const where = [eq(mediaAssets.subAccountId, subAccountId), opts.archived ? isNotNull(mediaAssets.deletedAt) : isNull(mediaAssets.deletedAt)];
  const kind = opts.kind ?? "image";
  // Private files (documents, HEIC photos, MKV videos…) have no public address, so pickers leave them out.
  where.push(eq(mediaAssets.bucket, "media"));
  if (kind !== "all") where.push(kind === "video" ? sql`${mediaAssets.mime} like 'video/%'` : sql`${mediaAssets.mime} like 'image/%'`);
  if (opts.folder && (MEDIA_FOLDERS as readonly string[]).includes(opts.folder)) where.push(eq(mediaAssets.folder, opts.folder));
  if (opts.funnelId) where.push(eq(mediaAssets.funnelId, opts.funnelId));
  const rows = await tx.select().from(mediaAssets).where(and(...where)).orderBy(descNullsLast(mediaAssets.createdAt)).limit(500);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    folder: r.folder,
    path: r.path,
    url: mediaFileUrl(r),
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
  if (d.sizeBytes > UPLOAD_LIMITS[d.storage]) throw new UserFacingError(`Files can be up to ${limitLabel(UPLOAD_LIMITS[d.storage])}.`);
  try {
    const [row] = await tx
      .insert(mediaAssets)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, funnelId: d.funnelId ?? null, folder: d.folder, folderId: d.folderId ?? null, name: d.name, storage: d.storage, path: d.path, mime: d.mime, sizeBytes: d.sizeBytes, width: d.width ?? null, height: d.height ?? null, tags: d.tags, createdBy: scope.userId })
      .returning({ id: mediaAssets.id });
    return row!.id;
  } catch (error) {
    const full = storageLimitMessage(error);
    if (full) throw new UserFacingError(full);
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "42501") throw new UserFacingError("You can't add files to this Library.");
    if (code === "23505") throw new UserFacingError("That file is already in the library.");
    throw error;
  }
}

export const mediaUpdateInput = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  folder: z.enum(MEDIA_FOLDERS).optional(),
  tags: z.array(tag).max(20).optional(),
  funnelId: z.string().uuid().nullable().optional(),
});
export async function updateMedia(tx: UserTx, subAccountId: string, id: string, input: z.input<typeof mediaUpdateInput>) {
  const d = mediaUpdateInput.parse(input);
  const rows = await tx
    .update(mediaAssets)
    .set({ ...(d.name !== undefined ? { name: d.name } : {}), ...(d.folder ? { folder: d.folder } : {}), ...(d.tags ? { tags: d.tags } : {}), ...(d.funnelId !== undefined ? { funnelId: d.funnelId } : {}) })
    .where(and(eq(mediaAssets.id, id), eq(mediaAssets.subAccountId, subAccountId)))
    .returning({ id: mediaAssets.id });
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
