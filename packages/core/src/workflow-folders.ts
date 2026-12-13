import { workflowFolders, workflows, type UserTx } from "@asr/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { hasPgCode, isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";

/**
 * Folders on the Automations page, like GHL's workflow folders: they nest (folder > subfolder > ...), 5 levels at most.
 * workflows.folder (the folder's name) is kept in step with workflows.folder_id by the database (migration 0886), so
 * anything that files an automation by name (lead scoring, funnel copies, templates) still works.
 */
export type WorkflowFolder = {
  id: string;
  name: string;
  parentId: string | null;
  /** Automations directly in it. */
  count: number;
  /** Automations in it and all its subfolders. */
  total: number;
};

export const WORKFLOW_FOLDER_DEPTH = 5;

/** A folder name: 1–40 characters, no "/" (paths like "Clients / Onboarding" use it). */
export const workflowFolderName = z
  .string()
  .trim()
  .min(1, "Name the folder")
  .max(40, "Keep the folder name to 40 characters")
  .refine((v) => !v.includes("/"), "Folder names can't contain /");

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" });

/** Turns the database's refusals into messages people can act on. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isUniqueViolation(error)) throw new UserFacingError("There's already a folder with that name here.");
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change automation folders.");
    if (hasPgCode(error, "22023")) {
      const msg = String((error as { cause?: { message?: string } }).cause?.message ?? (error as Error).message ?? "");
      throw new UserFacingError(`${msg.replace(/^[a-z]/, (c) => c.toUpperCase())}.`);
    }
    throw error;
  }
}

/** Every automation folder in the account with how many automations each holds, in natural name order. */
export async function listWorkflowFolders(tx: UserTx, subAccountId: string): Promise<WorkflowFolder[]> {
  const [rows, counts] = await Promise.all([
    tx.select({ id: workflowFolders.id, name: workflowFolders.name, parentId: workflowFolders.parentId }).from(workflowFolders).where(eq(workflowFolders.subAccountId, subAccountId)),
    tx
      .select({ folderId: workflows.folderId, n: sql<number>`count(*)::int` })
      .from(workflows)
      .where(and(eq(workflows.subAccountId, subAccountId), sql`${workflows.folderId} is not null`))
      .groupBy(workflows.folderId),
  ]);
  return folderCounts(rows, new Map(counts.map((c) => [c.folderId!, c.n]))).sort(byName);
}

/** Folders with what's directly in each (count) and in it with all its subfolders (total), from the direct counts. */
export function folderCounts<F extends { id: string; parentId: string | null }>(rows: F[], direct: Map<string, number>): (F & { count: number; total: number })[] {
  const children = new Map<string | null, string[]>();
  for (const r of rows) children.set(r.parentId, [...(children.get(r.parentId) ?? []), r.id]);
  const totals = new Map<string, number>();
  const total = (id: string, seen = new Set<string>()): number => {
    if (totals.has(id)) return totals.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const n = (direct.get(id) ?? 0) + (children.get(id) ?? []).reduce((s, c) => s + total(c, seen), 0);
    totals.set(id, n);
    return n;
  };
  return rows.map((r) => ({ ...r, count: direct.get(r.id) ?? 0, total: total(r.id) }));
}

/** The folders from the top down to this one (breadcrumbs); empty when it isn't in the list. */
export function workflowFolderPath<F extends { id: string; parentId: string | null }>(folders: F[], id: string | null | undefined): F[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path: F[] = [];
  let cur = id ? byId.get(id) : undefined;
  while (cur && path.length <= WORKFLOW_FOLDER_DEPTH * 2) {
    path.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return path;
}

/** "Clients / Onboarding": a folder's full name. */
export function workflowFolderLabel<F extends { id: string; name: string; parentId: string | null }>(folders: F[], id: string | null | undefined): string {
  return workflowFolderPath(folders, id)
    .map((f) => f.name)
    .join(" / ");
}

/** The folder and every folder inside it, at any depth (ids). */
export function workflowFolderSubtree(folders: { id: string; parentId: string | null }[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) if (f.parentId && out.has(f.parentId) && !out.has(f.id)) (out.add(f.id), (grew = true));
  }
  return out;
}

async function folderIn(tx: UserTx, subAccountId: string, id: string) {
  const [row] = await tx
    .select({ id: workflowFolders.id, name: workflowFolders.name, parentId: workflowFolders.parentId })
    .from(workflowFolders)
    .where(and(eq(workflowFolders.subAccountId, subAccountId), eq(workflowFolders.id, z.string().uuid("Folder not found.").parse(id))));
  if (!row) throw new UserFacingError("Folder not found.");
  return row;
}

/** A new folder, at the top or inside another one. Returns its id (RLS: admins). */
export async function createWorkflowFolder(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, name: string, parentId?: string | null): Promise<string> {
  const clean = workflowFolderName.parse(name);
  return guarded(async () => {
    if (parentId) await folderIn(tx, scope.subAccountId, parentId);
    const [row] = await tx
      .insert(workflowFolders)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, parentId: parentId || null, name: clean, createdBy: scope.userId })
      .returning({ id: workflowFolders.id });
    return row!.id;
  });
}

export async function renameWorkflowFolder(tx: UserTx, subAccountId: string, folderId: string, name: string): Promise<void> {
  const clean = workflowFolderName.parse(name);
  await guarded(async () => {
    await folderIn(tx, subAccountId, folderId);
    const rows = await tx.update(workflowFolders).set({ name: clean }).where(and(eq(workflowFolders.subAccountId, subAccountId), eq(workflowFolders.id, folderId))).returning({ id: workflowFolders.id });
    if (!rows.length) throw new UserFacingError("Only admins can change automation folders.");
  });
}

/** Puts a folder (with everything in it) inside another one, or at the top (null). */
export async function moveWorkflowFolder(tx: UserTx, subAccountId: string, folderId: string, parentId: string | null): Promise<void> {
  await guarded(async () => {
    await folderIn(tx, subAccountId, folderId);
    if (parentId) await folderIn(tx, subAccountId, parentId);
    const rows = await tx
      .update(workflowFolders)
      .set({ parentId: parentId || null })
      .where(and(eq(workflowFolders.subAccountId, subAccountId), eq(workflowFolders.id, folderId)))
      .returning({ id: workflowFolders.id });
    if (!rows.length) throw new UserFacingError("Only admins can change automation folders.");
  });
}

/** A free name among a folder's siblings: "Webinar", else "Webinar (2)", "Webinar (3)" ... (also WhatsApp template folders) */
export function freeFolderName(name: string, taken: Set<string>): string {
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) {
    const suffix = ` (${i})`;
    const next = `${name.slice(0, 40 - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(next.toLowerCase())) return next;
  }
}

/**
 * Deletes a folder. Nothing in it is lost: its automations and subfolders move up into the folder it was in (or to the
 * top); a subfolder whose name is taken there gets " (2)". Returns how many automations moved.
 */
export async function deleteWorkflowFolder(tx: UserTx, subAccountId: string, folderId: string): Promise<number> {
  return guarded(async () => {
    const folder = await folderIn(tx, subAccountId, folderId);
    const siblings = await tx
      .select({ id: workflowFolders.id, name: workflowFolders.name })
      .from(workflowFolders)
      .where(and(eq(workflowFolders.subAccountId, subAccountId), folder.parentId ? eq(workflowFolders.parentId, folder.parentId) : isNull(workflowFolders.parentId)));
    const taken = new Set(siblings.filter((s) => s.id !== folderId).map((s) => s.name.toLowerCase()));
    const kids = await tx.select({ id: workflowFolders.id, name: workflowFolders.name }).from(workflowFolders).where(and(eq(workflowFolders.subAccountId, subAccountId), eq(workflowFolders.parentId, folderId)));
    for (const k of kids.sort(byName)) {
      const name = freeFolderName(k.name, taken);
      taken.add(name.toLowerCase());
      await tx.update(workflowFolders).set({ parentId: folder.parentId, name }).where(and(eq(workflowFolders.subAccountId, subAccountId), eq(workflowFolders.id, k.id)));
    }
    const moved = await tx
      .update(workflows)
      .set({ folderId: folder.parentId })
      .where(and(eq(workflows.subAccountId, subAccountId), eq(workflows.folderId, folderId)))
      .returning({ id: workflows.id });
    const gone = await tx.delete(workflowFolders).where(and(eq(workflowFolders.subAccountId, subAccountId), eq(workflowFolders.id, folderId))).returning({ id: workflowFolders.id });
    if (!gone.length) throw new UserFacingError("Only admins can change automation folders.");
    return moved.length;
  });
}

/** Puts automations in a folder by id (null: out of any folder). Returns how many moved (RLS: admins). */
export async function moveWorkflowsIntoFolder(tx: UserTx, subAccountId: string, workflowIds: string[], folderId: string | null): Promise<number> {
  const ids = z.array(z.string().uuid()).min(1, "Pick at least one automation").max(200).parse(workflowIds);
  return guarded(async () => {
    if (folderId) await folderIn(tx, subAccountId, folderId);
    const rows = await tx
      .update(workflows)
      .set({ folderId: folderId || null })
      .where(and(eq(workflows.subAccountId, subAccountId), inArray(workflows.id, ids)))
      .returning({ id: workflows.id });
    if (!rows.length) throw new UserFacingError("Couldn't move it: only admins can change automations.");
    return rows.length;
  });
}

/**
 * The folder a path names ("Clients / Onboarding" or "Clients/Onboarding", names case ignored), making the missing
 * folders when create is true. "" or "/" is the top (null).
 */
export async function workflowFolderByPath(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, path: string, create = true): Promise<string | null> {
  const parts = path
    .split("/")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length > WORKFLOW_FOLDER_DEPTH) throw new UserFacingError(`Folders go ${WORKFLOW_FOLDER_DEPTH} levels deep at most.`);
  const folders = await listWorkflowFolders(tx, scope.subAccountId);
  let parent: string | null = null;
  for (const part of parts) {
    const name = workflowFolderName.parse(part);
    const found = folders.find((f) => f.parentId === parent && f.name.toLowerCase() === name.toLowerCase());
    if (found) {
      parent = found.id;
      continue;
    }
    if (!create) throw new UserFacingError(`There's no folder "${parts.slice(0, parts.indexOf(part) + 1).join(" / ")}".`);
    parent = await createWorkflowFolder(tx, scope, name, parent);
  }
  return parent;
}

/**
 * The folder a funnel's automations go in: a top-level folder named after the funnel ("Webinar funnel"), made if the
 * account has none of that name. Null when the name has nothing usable.
 */
export async function funnelWorkflowFolder(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, funnelName: string): Promise<string | null> {
  const name = funnelName.replace(/\//g, "-").replace(/\s+/g, " ").trim().slice(0, 40).trim();
  return name ? workflowFolderByPath(tx, scope, name) : null;
}
