"use server";

import {
  canManage,
  checkWhatsAppBusinessAccount,
  createTemplateFolder,
  deleteTemplate,
  deleteTemplateFolder,
  deleteTemplateAtMeta,
  getTemplate,
  moveTemplateFolder,
  moveTemplatesIntoFolder,
  refreshTemplates,
  renameTemplateFolder,
  saveTemplateDraft,
  setWhatsAppBusinessAccount,
  submitTemplate,
  UserFacingError,
  type TemplateInput,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const base = (sub: string) => `/s/${sub}/conversations/templates`;

async function requireAdmin(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "conversations");
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can manage WhatsApp templates.");
  return ctx;
}

export async function saveTemplateAction(subAccountId: string, id: string | null, data: TemplateInput, submit: boolean, folderId: string | null = null): Promise<DataResult<{ id: string; status: string }>> {
  return runDataAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    const savedId = await asUser((tx) => saveTemplateDraft(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, id, data, id ? null : folderId));
    let status = "draft";
    if (submit) {
      const t = await asUser((tx) => getTemplate(tx, subAccountId, savedId));
      if (!t) throw new UserFacingError("Template not found.");
      status = await withService(getDatabase(), (tx) => submitTemplate(tx, t));
    }
    revalidatePath(base(subAccountId));
    return { id: savedId, status };
  });
}

export async function refreshTemplatesAction(subAccountId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    const n = await withService(getDatabase(), (tx) => refreshTemplates(tx, subAccountId));
    revalidatePath(base(subAccountId));
    return { message: `Up to date with Meta (${n} template${n === 1 ? "" : "s"}).` };
  });
}

export async function deleteTemplateAction(subAccountId: string, id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    const t = await asUser((tx) => getTemplate(tx, subAccountId, id));
    if (!t) throw new UserFacingError("Template not found.");
    await withService(getDatabase(), (tx) => deleteTemplateAtMeta(tx, t));
    await asUser((tx) => deleteTemplate(tx, subAccountId, id));
    revalidatePath(base(subAccountId));
    redirect(base(subAccountId));
  });
}

export async function setWabaAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    const name = await asUser((tx) =>
      setWhatsAppBusinessAccount(tx, (w) => withService(getDatabase(), (s) => checkWhatsAppBusinessAccount(s, subAccountId, w)), subAccountId, formText(form, "wabaId")),
    );
    revalidatePath(`/s/${subAccountId}/conversations/channels`);
    revalidatePath(base(subAccountId));
    return { message: `Linked to ${name}.` };
  });
}

// ── Folders (only in the app; nothing changes at Meta) ──────────────

/** "New folder" on the templates page: inside the folder being shown (null: at the top). */
export async function createTemplateFolderAction(subAccountId: string, parentId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    await asUser((tx) => createTemplateFolder(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "name"), parentId));
    revalidatePath(base(subAccountId));
  });
}

export async function renameTemplateFolderAction(subAccountId: string, folderId: string, name: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) => renameTemplateFolder(tx, subAccountId, folderId, name));
    revalidatePath(base(subAccountId));
    return null;
  });
}

/** Puts a folder (and everything in it) inside another one, or at the top (null). */
export async function moveTemplateFolderAction(subAccountId: string, folderId: string, parentId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) => moveTemplateFolder(tx, subAccountId, folderId, parentId));
    revalidatePath(base(subAccountId));
    return null;
  });
}

/** Deletes a folder; what was in it moves up a level. Returns how many templates moved. */
export async function deleteTemplateFolderAction(subAccountId: string, folderId: string): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await requireAdmin(subAccountId);
    const moved = await asUser((tx) => deleteTemplateFolder(tx, subAccountId, folderId));
    revalidatePath(base(subAccountId));
    return moved;
  });
}

/** "Move to" and drag and drop: templates into a folder (null: the top level). */
export async function moveTemplatesAction(subAccountId: string, templateIds: string[], folderId: string | null): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await requireAdmin(subAccountId);
    const moved = await asUser((tx) => moveTemplatesIntoFolder(tx, subAccountId, templateIds, folderId));
    revalidatePath(base(subAccountId));
    return moved;
  });
}
