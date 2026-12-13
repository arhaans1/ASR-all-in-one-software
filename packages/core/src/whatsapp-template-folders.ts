import { whatsappTemplateFolders, whatsappTemplates, type UserTx } from "@asr/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { hasPgCode, isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { folderCounts, freeFolderName, WORKFLOW_FOLDER_DEPTH, workflowFolderName } from "./workflow-folders";

/**
 * Folders on the WhatsApp templates page, like the Automations folders: they nest 5 levels at most and only organise
 * templates inside the app. Nothing changes at Meta; a template in no folder stays at the top level. Folders are
 * written as the user (RLS: admins); templates move with app.wa_template_set_folder, because an approved template's
 * row is otherwise read-only (migration 0059).
 */
export type TemplateFolder = {
  id: string;
  name: string;
  parentId: string | null;
  /** Templates directly in it. */
  count: number;
  /** Templates in it and all its subfolders. */
  total: number;
};

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" });
const ADMINS = "Only admins can change template folders.";

/** Turns the database's refusals into messages people can act on. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isUniqueViolation(error)) throw new UserFacingError("There's already a folder with that name here.");
    if (isPermissionDenied(error)) throw new UserFacingError(ADMINS);
    if (hasPgCode(error, "22023")) {
      const msg = String((error as { cause?: { message?: string } }).cause?.message ?? (error as Error).message ?? "");
      throw new UserFacingError(`${msg.replace(/^[a-z]/, (c) => c.toUpperCase())}.`);
    }
    throw error;
  }
}

/** Every template folder in the account with how many templates each holds, in natural name order. */
export async function listTemplateFolders(tx: UserTx, subAccountId: string): Promise<TemplateFolder[]> {
  const [rows, counts] = await Promise.all([
    tx
      .select({ id: whatsappTemplateFolders.id, name: whatsappTemplateFolders.name, parentId: whatsappTemplateFolders.parentId })
      .from(whatsappTemplateFolders)
      .where(eq(whatsappTemplateFolders.subAccountId, subAccountId)),
    tx
      .select({ folderId: whatsappTemplates.folderId, n: sql<number>`count(*)::int` })
      .from(whatsappTemplates)
      .where(and(eq(whatsappTemplates.subAccountId, subAccountId), sql`${whatsappTemplates.folderId} is not null`))
      .groupBy(whatsappTemplates.folderId),
  ]);
  return folderCounts(rows, new Map(counts.map((c) => [c.folderId!, c.n]))).sort(byName);
}

async function folderIn(tx: UserTx, subAccountId: string, id: string) {
  const [row] = await tx
    .select({ id: whatsappTemplateFolders.id, name: whatsappTemplateFolders.name, parentId: whatsappTemplateFolders.parentId })
    .from(whatsappTemplateFolders)
    .where(and(eq(whatsappTemplateFolders.subAccountId, subAccountId), eq(whatsappTemplateFolders.id, z.string().uuid("Folder not found.").parse(id))));
  if (!row) throw new UserFacingError("Folder not found.");
  return row;
}

/** A new folder, at the top or inside another one. Returns its id (RLS: admins). */
export async function createTemplateFolder(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, name: string, parentId?: string | null): Promise<string> {
  const clean = workflowFolderName.parse(name);
  return guarded(async () => {
    if (parentId) await folderIn(tx, scope.subAccountId, parentId);
    const [row] = await tx
      .insert(whatsappTemplateFolders)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, parentId: parentId || null, name: clean, createdBy: scope.userId })
      .returning({ id: whatsappTemplateFolders.id });
    return row!.id;
  });
}

export async function renameTemplateFolder(tx: UserTx, subAccountId: string, folderId: string, name: string): Promise<void> {
  const clean = workflowFolderName.parse(name);
  await guarded(async () => {
    await folderIn(tx, subAccountId, folderId);
    const rows = await tx
      .update(whatsappTemplateFolders)
      .set({ name: clean })
      .where(and(eq(whatsappTemplateFolders.subAccountId, subAccountId), eq(whatsappTemplateFolders.id, folderId)))
      .returning({ id: whatsappTemplateFolders.id });
    if (!rows.length) throw new UserFacingError(ADMINS);
  });
}

/** Puts a folder (with everything in it) inside another one, or at the top (null). */
export async function moveTemplateFolder(tx: UserTx, subAccountId: string, folderId: string, parentId: string | null): Promise<void> {
  await guarded(async () => {
    await folderIn(tx, subAccountId, folderId);
    if (parentId) await folderIn(tx, subAccountId, parentId);
    const rows = await tx
      .update(whatsappTemplateFolders)
      .set({ parentId: parentId || null })
      .where(and(eq(whatsappTemplateFolders.subAccountId, subAccountId), eq(whatsappTemplateFolders.id, folderId)))
      .returning({ id: whatsappTemplateFolders.id });
    if (!rows.length) throw new UserFacingError(ADMINS);
  });
}

/** Sets the folder of these templates (any status) through the database's admin check. Returns how many moved. */
async function setFolder(tx: UserTx, subAccountId: string, ids: string[], folderId: string | null): Promise<number> {
  if (!ids.length) return 0;
  const [row] = await tx.execute<{ n: number }>(
    sql`select app.wa_template_set_folder(${subAccountId}::uuid, ${`{${ids.join(",")}}`}::uuid[], ${folderId}::uuid) as n`,
  );
  return Number(row?.n ?? 0);
}

/**
 * Deletes a folder. No template is deleted (and nothing changes at Meta): its templates and subfolders move up into the
 * folder it was in (or to the top); a subfolder whose name is taken there gets " (2)". Returns how many templates moved.
 */
export async function deleteTemplateFolder(tx: UserTx, subAccountId: string, folderId: string): Promise<number> {
  return guarded(async () => {
    const folder = await folderIn(tx, subAccountId, folderId);
    const siblings = await tx
      .select({ id: whatsappTemplateFolders.id, name: whatsappTemplateFolders.name })
      .from(whatsappTemplateFolders)
      .where(
        and(
          eq(whatsappTemplateFolders.subAccountId, subAccountId),
          folder.parentId ? eq(whatsappTemplateFolders.parentId, folder.parentId) : isNull(whatsappTemplateFolders.parentId),
        ),
      );
    const taken = new Set(siblings.filter((s) => s.id !== folderId).map((s) => s.name.toLowerCase()));
    const kids = await tx
      .select({ id: whatsappTemplateFolders.id, name: whatsappTemplateFolders.name })
      .from(whatsappTemplateFolders)
      .where(and(eq(whatsappTemplateFolders.subAccountId, subAccountId), eq(whatsappTemplateFolders.parentId, folderId)));
    for (const k of kids.sort(byName)) {
      const name = freeFolderName(k.name, taken);
      taken.add(name.toLowerCase());
      await tx
        .update(whatsappTemplateFolders)
        .set({ parentId: folder.parentId, name })
        .where(and(eq(whatsappTemplateFolders.subAccountId, subAccountId), eq(whatsappTemplateFolders.id, k.id)));
    }
    const inside = await tx
      .select({ id: whatsappTemplates.id })
      .from(whatsappTemplates)
      .where(and(eq(whatsappTemplates.subAccountId, subAccountId), eq(whatsappTemplates.folderId, folderId)));
    const moved = await setFolder(
      tx,
      subAccountId,
      inside.map((t) => t.id),
      folder.parentId,
    );
    const gone = await tx
      .delete(whatsappTemplateFolders)
      .where(and(eq(whatsappTemplateFolders.subAccountId, subAccountId), eq(whatsappTemplateFolders.id, folderId)))
      .returning({ id: whatsappTemplateFolders.id });
    if (!gone.length) throw new UserFacingError(ADMINS);
    return moved;
  });
}

/** Puts templates in a folder by id (null: out of any folder). Returns how many moved (admins). */
export async function moveTemplatesIntoFolder(tx: UserTx, subAccountId: string, templateIds: string[], folderId: string | null): Promise<number> {
  const ids = z.array(z.string().uuid()).min(1, "Pick at least one template").max(200).parse(templateIds);
  return guarded(async () => {
    if (folderId) await folderIn(tx, subAccountId, folderId);
    const moved = await setFolder(tx, subAccountId, ids, folderId || null);
    if (!moved) throw new UserFacingError("Template not found.");
    return moved;
  });
}

/**
 * The folder a path names ("Offers / Diwali" or "Offers/Diwali", names case ignored), making the missing folders when
 * create is true. "" or "/" is the top (null).
 */
export async function templateFolderByPath(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, path: string, create = true): Promise<string | null> {
  const parts = path
    .split("/")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length > WORKFLOW_FOLDER_DEPTH) throw new UserFacingError(`Folders go ${WORKFLOW_FOLDER_DEPTH} levels deep at most.`);
  const folders = await listTemplateFolders(tx, scope.subAccountId);
  let parent: string | null = null;
  for (const [i, part] of parts.entries()) {
    const name = workflowFolderName.parse(part);
    const found = folders.find((f) => f.parentId === parent && f.name.toLowerCase() === name.toLowerCase());
    if (found) {
      parent = found.id;
      continue;
    }
    if (!create) throw new UserFacingError(`There's no folder "${parts.slice(0, i + 1).join(" / ")}".`);
    parent = await createTemplateFolder(tx, scope, name, parent);
  }
  return parent;
}
