import { assetFolders, funnels, pages, websites, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { hasPgCode, isForeignKeyViolation, isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";

/**
 * Folders on the Funnels and Websites lists, and folders of pages inside a website (docs/FUNNELS.md "Folders"), like
 * GHL's. One level today (parent_id is kept for nesting later). Deleting a folder keeps what was in it: those funnels,
 * websites or pages go to no folder (the database does it, ON DELETE SET NULL). Runs as the signed-in person: anyone
 * with Pages & funnels reads them, people who can edit pages (funnels.edit) change them; moving a funnel writes the
 * funnel, which is admin-only.
 */

export const FOLDER_KINDS = ["funnel", "website", "page"] as const;
export type FolderKind = (typeof FOLDER_KINDS)[number];

export type AssetFolder = { id: string; kind: FolderKind; name: string; websiteId: string | null; position: number; count: number };

export const folderNameSchema = z.string().trim().min(1, "Name the folder").max(60, "Keep the folder name to 60 characters");

async function guarded<T>(fn: () => Promise<T>, who = "people who can edit pages"): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isUniqueViolation(error)) throw new UserFacingError("There's already a folder with that name here.");
    if (isPermissionDenied(error)) throw new UserFacingError(`Only ${who} can change folders.`);
    if (isForeignKeyViolation(error)) throw new UserFacingError("That folder isn't in this client account.");
    if (hasPgCode(error, "22023")) {
      const msg = String((error as { cause?: { message?: string } }).cause?.message ?? (error as Error).message ?? "");
      throw new UserFacingError(`${msg.replace(/^[a-z]/, (c) => c.toUpperCase())}.`);
    }
    throw error;
  }
}

const byPosition = (a: { position: number; name: string }, b: { position: number; name: string }) => a.position - b.position || a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" });

/** The account's folders of one kind (page folders: of one website), with how many items each holds, in order. */
export async function listFolders(tx: UserTx, subAccountId: string, kind: FolderKind, websiteId?: string | null): Promise<AssetFolder[]> {
  if (kind === "page" && !websiteId) throw new UserFacingError("Page folders belong to a website: pass its id.");
  const where = and(eq(assetFolders.subAccountId, subAccountId), eq(assetFolders.kind, kind), kind === "page" ? eq(assetFolders.websiteId, websiteId!) : undefined);
  const [rows, counts] = await Promise.all([
    tx.select({ id: assetFolders.id, kind: assetFolders.kind, name: assetFolders.name, websiteId: assetFolders.websiteId, position: assetFolders.position }).from(assetFolders).where(where),
    kind === "funnel"
      ? tx.select({ folderId: funnels.folderId, n: sql<number>`count(*)::int` }).from(funnels).where(and(eq(funnels.subAccountId, subAccountId), isNotNull(funnels.folderId))).groupBy(funnels.folderId)
      : kind === "website"
        ? tx.select({ folderId: websites.folderId, n: sql<number>`count(*)::int` }).from(websites).where(and(eq(websites.subAccountId, subAccountId), isNotNull(websites.folderId))).groupBy(websites.folderId)
        : tx.select({ folderId: pages.siteFolderId, n: sql<number>`count(*)::int` }).from(pages).where(and(eq(pages.subAccountId, subAccountId), eq(pages.websiteId, websiteId!), isNotNull(pages.siteFolderId))).groupBy(pages.siteFolderId),
  ]);
  const n = new Map(counts.map((c) => [c.folderId!, c.n]));
  return rows.map((r) => ({ ...r, kind: r.kind as FolderKind, count: n.get(r.id) ?? 0 })).sort(byPosition);
}

async function folderIn(tx: UserTx, subAccountId: string, id: string) {
  const fid = z.string().uuid("Folder not found.").safeParse(id);
  if (!fid.success) throw new UserFacingError("Folder not found.");
  const [row] = await tx
    .select({ id: assetFolders.id, kind: assetFolders.kind, name: assetFolders.name, websiteId: assetFolders.websiteId })
    .from(assetFolders)
    .where(and(eq(assetFolders.subAccountId, subAccountId), eq(assetFolders.id, fid.data)));
  if (!row) throw new UserFacingError("Folder not found.");
  return { ...row, kind: row.kind as FolderKind };
}

/** A new folder at the end of the list. Page folders need their website. Returns its id. */
export async function createFolder(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: { kind: FolderKind; name: string; websiteId?: string | null }): Promise<string> {
  const kind = z.enum(FOLDER_KINDS).parse(input.kind);
  const name = folderNameSchema.parse(input.name);
  if (kind === "page" && !input.websiteId) throw new UserFacingError("Page folders belong to a website: pass its id.");
  return guarded(async () => {
    const [{ next } = { next: 0 }] = await tx
      .select({ next: sql<number>`coalesce(max(${assetFolders.position}) + 1, 0)::int` })
      .from(assetFolders)
      .where(and(eq(assetFolders.subAccountId, scope.subAccountId), eq(assetFolders.kind, kind)));
    const [row] = await tx
      .insert(assetFolders)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, kind, name, websiteId: kind === "page" ? input.websiteId! : null, position: next, createdBy: scope.userId })
      .returning({ id: assetFolders.id });
    if (!row) throw new UserFacingError("Only people who can edit pages can add folders.");
    return row.id;
  });
}

export async function renameFolder(tx: UserTx, subAccountId: string, folderId: string, name: string) {
  const clean = folderNameSchema.parse(name);
  return guarded(async () => {
    await folderIn(tx, subAccountId, folderId);
    const rows = await tx.update(assetFolders).set({ name: clean }).where(and(eq(assetFolders.subAccountId, subAccountId), eq(assetFolders.id, folderId))).returning({ id: assetFolders.id });
    if (!rows.length) throw new UserFacingError("Only people who can edit pages can rename folders.");
  });
}

/** Puts folders of one kind in this order (ids; others keep their place after them). */
export async function reorderFolders(tx: UserTx, subAccountId: string, ids: string[]) {
  return guarded(async () => {
    for (const [i, id] of ids.entries()) await tx.update(assetFolders).set({ position: i }).where(and(eq(assetFolders.subAccountId, subAccountId), eq(assetFolders.id, id)));
  });
}

/** Deletes a folder; its funnels, websites or pages stay, in no folder. Returns how many items it held. */
export async function deleteFolder(tx: UserTx, subAccountId: string, folderId: string): Promise<{ kept: number }> {
  return guarded(async () => {
    const f = await folderIn(tx, subAccountId, folderId);
    const held = (await listFolders(tx, subAccountId, f.kind, f.websiteId)).find((x) => x.id === f.id)?.count ?? 0;
    const rows = await tx.delete(assetFolders).where(and(eq(assetFolders.subAccountId, subAccountId), eq(assetFolders.id, folderId))).returning({ id: assetFolders.id });
    if (!rows.length) throw new UserFacingError("Only people who can edit pages can delete folders.");
    return { kept: held };
  });
}

/**
 * Moves funnels, websites or pages into a folder (null = no folder). Page folders are per website: a page must be in
 * that folder's website. Returns how many moved.
 */
export async function moveToFolder(tx: UserTx, subAccountId: string, kind: FolderKind, ids: string[], folderId: string | null): Promise<number> {
  const list = z.array(z.string().uuid()).min(1, "Pick something to move").max(500).parse(ids);
  return guarded(
    async () => {
      if (folderId) {
        const f = await folderIn(tx, subAccountId, folderId);
        if (f.kind !== kind) throw new UserFacingError(`That folder is for ${f.kind}s, not ${kind}s.`);
      }
      const rows =
        kind === "funnel"
          ? await tx.update(funnels).set({ folderId }).where(and(eq(funnels.subAccountId, subAccountId), inArray(funnels.id, list))).returning({ id: funnels.id })
          : kind === "website"
            ? await tx.update(websites).set({ folderId }).where(and(eq(websites.subAccountId, subAccountId), inArray(websites.id, list))).returning({ id: websites.id })
            : await tx.update(pages).set({ siteFolderId: folderId }).where(and(eq(pages.subAccountId, subAccountId), inArray(pages.id, list))).returning({ id: pages.id });
      if (!rows.length) throw new UserFacingError(kind === "funnel" ? "Only admins can move funnels (or those funnels aren't in this account)." : `Nothing moved: those ${kind}s aren't in this account.`);
      return rows.length;
    },
    kind === "funnel" ? "admins" : "people who can edit pages",
  );
}

/** Folder names by id, for showing "type · folder" on a list. */
export async function folderNames(tx: UserTx, subAccountId: string, kind: FolderKind): Promise<Map<string, string>> {
  const rows = await tx.select({ id: assetFolders.id, name: assetFolders.name }).from(assetFolders).where(and(eq(assetFolders.subAccountId, subAccountId), eq(assetFolders.kind, kind))).orderBy(asc(assetFolders.position));
  return new Map(rows.map((r) => [r.id, r.name]));
}
