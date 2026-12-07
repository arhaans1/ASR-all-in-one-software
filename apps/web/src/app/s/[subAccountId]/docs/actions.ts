"use server";

import {
  createDoc,
  deleteDocForever,
  DocConflictError,
  nameCurrentDocVersion,
  restoreDocVersion,
  saveDoc,
  setDocBinned,
  UserFacingError,
} from "@asr/core";
import * as Sentry from "@sentry/nextjs";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { docAccess } from "@/lib/docs";
import { asUser, requireModule } from "@/lib/session";

const base = (sub: string) => `/s/${sub}/docs`;

/** Docs open to the person, with what they may do (the database checks every write again). */
async function access(sub: string, need: "edit" | "delete") {
  const ctx = await requireModule(sub, "docs");
  const can = docAccess(ctx);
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

export type SaveDocResult = { ok: true; revision: number; updatedAt: string; title: string } | { ok: false; error: string; conflictRevision?: number };

/** The editor's autosave. A save made on an older revision is refused (someone else saved in between). */
export async function saveDocAction(sub: string, docId: string, input: { title?: string; html?: string; baseRevision: number }): Promise<SaveDocResult> {
  try {
    const scope = await access(sub, "edit");
    const saved = await asUser((tx) => saveDoc(tx, scope, docId, { title: input.title, html: input.html, baseRevision: input.baseRevision }));
    return { ok: true, revision: saved.revision, updatedAt: saved.updatedAt.toISOString(), title: saved.title };
  } catch (error) {
    if (error instanceof DocConflictError) return { ok: false, error: error.message, conflictRevision: error.revision };
    if (error instanceof UserFacingError) return { ok: false, error: error.message };
    console.error(error);
    Sentry.captureException(error, { tags: { kind: "server_action", action: "saveDoc" } });
    return { ok: false, error: "Couldn't save. Check your connection; we'll keep trying." };
  }
}

export async function binDocAction(sub: string, docId: string, _: ActionState, __: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const scope = await access(sub, "delete");
    await asUser((tx) => setDocBinned(tx, scope, docId, true));
  }, "binDoc");
  if (result?.error) return result;
  revalidatePath(base(sub));
  redirect(base(sub));
}

export async function restoreDocAction(sub: string, docId: string, _: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    const scope = await access(sub, "delete");
    await asUser((tx) => setDocBinned(tx, scope, docId, false));
    revalidatePath(base(sub), "layout");
  }, "restoreDoc");
}

export async function deleteDocForeverAction(sub: string, docId: string, _: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    await access(sub, "delete");
    await asUser((tx) => deleteDocForever(tx, sub, docId));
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
    await asUser((tx) => restoreDocVersion(tx, scope, docId, versionId));
  }, "restoreDocVersion");
  if (result?.error) return result;
  revalidatePath(`${base(sub)}/${docId}`, "layout");
  redirect(`${base(sub)}/${docId}`);
}
