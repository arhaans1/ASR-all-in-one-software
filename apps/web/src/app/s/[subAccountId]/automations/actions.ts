"use server";

import { applyWorkflowRecipe, buildWorkflowWithAi, canManage, createAiClient, loadWorkflowCatalog, prepareAiRequest, recordAiUsage, cancelEnrollment, createWorkflow, deleteWorkflows, duplicateWorkflow, getWorkflow, listContacts, listWorkflowVersions, pauseWorkflows, renameWorkflow, restoreWorkflowVersion, testWorkflow, createWorkflowFolder, deleteWorkflowFolder, moveWorkflowFolder, moveWorkflowsIntoFolder, renameWorkflowFolder, regenerateInboundKey, saveWorkflow, setWorkflowStatus, UserFacingError, workflowDeleteImpact, workflowInboundInfo, type ExitGoal, type InboundInfo, type SendWindow, type WorkflowDeleteImpact, type WorkflowStep, type WorkflowTrigger } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { automationAccess } from "@/lib/automation-access";
import { asUser, requireModule } from "@/lib/session";
import { requestOrigin } from "@/lib/supabase/sign-in-link";

const base = (sub: string) => `/s/${sub}/automations`;
/** The folder a new automation goes in: the one the list is showing (a hidden field), or none. */
const folderOf = (form: FormData) => ({ id: formText(form, "folderId") || null });

export async function createWorkflowAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "automations");
    const recipe = formText(form, "recipe");
    id = await asUser(async (tx) => {
      const created = await createWorkflow(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "name"), folderOf(form));
      if (recipe) await applyWorkflowRecipe(tx, subAccountId, created, recipe);
      return created;
    });
    // The list is kept in the browser for 30 seconds (staleTimes): without this, going back showed it without the new one.
    revalidatePath(base(subAccountId));
  });
  if (state?.error) return state;
  redirect(`${base(subAccountId)}/${id}`);
}

/**
 * "Build with AI" (docs/AUTOMATIONS-MCP.md "Build with AI"): the account's AI writes the automation from a description;
 * it's checked like MCP create_workflow and saved as a draft. The model call runs outside any database transaction.
 */
export async function buildWorkflowWithAiAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let target = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "automations");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can build automations.");
    const scope = { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
    const description = formText(form, "description");
    if (description.trim().length < 10) throw new UserFacingError("Describe the automation in a sentence or two: what starts it and what should happen.");
    const { catalog, credential, brand } = await asUser(async (tx) => ({ catalog: await loadWorkflowCatalog(tx, subAccountId), ...(await prepareAiRequest(tx, scope)) }));
    const ai = createAiClient(credential);
    const { workflow, usage } = await buildWorkflowWithAi(ai, brand, catalog, description);
    const id = await asUser(async (tx) => {
      await recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "workflow_builder", ...usage });
      const wid = await createWorkflow(tx, scope, workflow.name, folderOf(form));
      await saveWorkflow(tx, subAccountId, wid, { name: workflow.name, trigger: workflow.trigger, steps: workflow.steps, exitOn: workflow.exitOn });
      return wid;
    });
    target = `${base(subAccountId)}/${id}?ai=${encodeURIComponent(workflow.summary.slice(0, 400))}`;
    revalidatePath(base(subAccountId));
  });
  if (state?.error) return state;
  redirect(target);
}

/** "New folder" on the Automations page: inside the folder being shown (null: at the top). */
export async function createWorkflowFolderAction(subAccountId: string, parentId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "automations");
    await asUser((tx) => createWorkflowFolder(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "name"), parentId));
    revalidatePath(base(subAccountId));
  });
}

export async function renameWorkflowFolderAction(subAccountId: string, folderId: string, name: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    await asUser((tx) => renameWorkflowFolder(tx, subAccountId, folderId, name));
    revalidatePath(base(subAccountId));
    return null;
  });
}

/** Puts a folder (and everything in it) inside another one, or at the top (null). */
export async function moveWorkflowFolderAction(subAccountId: string, folderId: string, parentId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    await asUser((tx) => moveWorkflowFolder(tx, subAccountId, folderId, parentId));
    revalidatePath(base(subAccountId));
    return null;
  });
}

/** Deletes a folder; what was in it moves up a level. Returns how many automations moved. */
export async function deleteWorkflowFolderAction(subAccountId: string, folderId: string): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    const moved = await asUser((tx) => deleteWorkflowFolder(tx, subAccountId, folderId));
    revalidatePath(base(subAccountId));
    return moved;
  });
}

/** "Move to" and drag and drop: automations into a folder (null: out of any folder). */
export async function moveWorkflowsAction(subAccountId: string, workflowIds: string[], folderId: string | null): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    const moved = await asUser((tx) => moveWorkflowsIntoFolder(tx, subAccountId, workflowIds, folderId));
    revalidatePath(base(subAccountId));
    return moved;
  });
}

export async function saveWorkflowAction(subAccountId: string, workflowId: string, data: { name: string; trigger: WorkflowTrigger; steps: WorkflowStep[]; exitOn: ExitGoal[]; allowReentry?: boolean; sendWindow?: SendWindow | null }): Promise<DataResult<{ warning: string | null }>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    const saved = await asUser((tx) => saveWorkflow(tx, subAccountId, workflowId, data));
    revalidatePath(base(subAccountId));
    return saved;
  });
}

/** Version history: the earlier versions kept by saves, newest first (dates as ISO strings for the client). */
export async function listWorkflowVersionsAction(subAccountId: string, workflowId: string): Promise<DataResult<{ id: string; name: string; savedAt: string; replacedAt: string; replacedBy: string | null; trigger: string; stepCount: number; steps: string[] }[]>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    const list = await asUser((tx) => listWorkflowVersions(tx, subAccountId, workflowId));
    return list.map((v) => ({ ...v, savedAt: v.savedAt.toISOString(), replacedAt: v.replacedAt.toISOString() }));
  });
}

/** Puts a version back; returns the workflow as it now is so the builder can show it. */
export async function restoreWorkflowVersionAction(subAccountId: string, workflowId: string, versionId: string): Promise<DataResult<{ name: string; trigger: WorkflowTrigger; steps: WorkflowStep[]; exitOn: ExitGoal[]; warning: string | null }>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    const out = await asUser(async (tx) => {
      const { warning } = await restoreWorkflowVersion(tx, subAccountId, workflowId, versionId);
      const wf = await getWorkflow(tx, subAccountId, workflowId);
      if (!wf) throw new UserFacingError("Workflow not found.");
      return { name: wf.name, trigger: wf.trigger, steps: wf.steps, exitOn: wf.exitOn, warning };
    });
    revalidatePath(base(subAccountId));
    return out;
  });
}

/** Contacts to test with (name, email or phone), up to 8. */
export async function findTestContactsAction(subAccountId: string, q: string): Promise<DataResult<{ id: string; name: string; detail: string }[]>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    const { rows } = await asUser((tx) => listContacts(tx, subAccountId, { q: q.trim().slice(0, 200) || undefined, limit: 8 }));
    return rows.map((c) => ({ id: c.id, name: [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email || c.phone || "No name", detail: [c.email, c.phone].filter(Boolean).join(" · ") }));
  });
}

/** Test run: the saved automation for one contact on the next tick, waits skipped (docs/AUTOMATIONS-MCP.md "Test run"). */
export async function testWorkflowAction(subAccountId: string, workflowId: string, contactId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    await asUser((tx) => testWorkflow(tx, workflowId, contactId));
    revalidatePath(`${base(subAccountId)}/${workflowId}`);
    return null;
  });
}

export async function setWorkflowStatusAction(subAccountId: string, workflowId: string, status: "active" | "paused"): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    await asUser((tx) => setWorkflowStatus(tx, subAccountId, workflowId, status));
    revalidatePath(base(subAccountId));
    return null;
  });
}

/** Before Delete (docs/AUTOMATIONS-MCP.md "Deleting automations"): status, contacts in progress and other automations that point at them. */
export async function workflowDeleteImpactAction(subAccountId: string, workflowIds: string[]): Promise<DataResult<WorkflowDeleteImpact>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    return asUser((tx) => workflowDeleteImpact(tx, subAccountId, workflowIds));
  });
}

/**
 * Delete on the list (a row's menu or the ticked ones) and in the editor: deletes for good, runs stop. Needs "Delete
 * automations" (the database checks it too); the audit trigger logs each one. Returns the ones deleted.
 */
export async function deleteWorkflowsAction(subAccountId: string, workflowIds: string[]): Promise<DataResult<{ id: string; name: string }[]>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "automations");
    if (!automationAccess(ctx).delete) throw new UserFacingError("You don't have permission to delete automations. Ask an admin for “Delete automations”, or pause it instead.");
    const gone = await asUser((tx) => deleteWorkflows(tx, subAccountId, workflowIds));
    revalidatePath(base(subAccountId));
    return gone;
  });
}

/** Rename from the list's row menu. */
export async function renameWorkflowAction(subAccountId: string, workflowId: string, name: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "automations");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can rename automations.");
    const saved = await asUser((tx) => renameWorkflow(tx, subAccountId, workflowId, name));
    revalidatePath(base(subAccountId));
    return saved;
  });
}

/** "Turn off" for the ticked automations: the ones that are on are paused. Returns how many. */
export async function pauseWorkflowsAction(subAccountId: string, workflowIds: string[]): Promise<DataResult<number>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "automations");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can turn automations off.");
    const n = await asUser((tx) => pauseWorkflows(tx, subAccountId, workflowIds));
    revalidatePath(base(subAccountId));
    return n;
  });
}

export async function cancelEnrollmentAction(subAccountId: string, workflowId: string, enrollmentId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "automations");
    await asUser((tx) => cancelEnrollment(tx, enrollmentId));
    revalidatePath(`${base(subAccountId)}/${workflowId}`);
  });
}

/** "Inbound webhook" trigger: the workflow's URL on this domain (null until saved) and the last request's fields. */
export async function inboundWebhookAction(subAccountId: string, workflowId: string): Promise<DataResult<InboundInfo & { url: string | null }>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    const info = await asUser((tx) => workflowInboundInfo(tx, subAccountId, workflowId));
    if (!info) throw new UserFacingError("Workflow not found.");
    return { ...info, url: info.key ? `${await requestOrigin()}/api/hooks/workflows/${info.key}` : null };
  });
}

/** A new webhook URL: the old one stops working at once. */
export async function regenerateInboundWebhookAction(subAccountId: string, workflowId: string): Promise<DataResult<{ url: string }>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "automations");
    const key = await asUser((tx) => regenerateInboundKey(tx, subAccountId, workflowId));
    return { url: `${await requestOrigin()}/api/hooks/workflows/${key}` };
  });
}

/** "Duplicate" in the list's row menu: a draft copy that stays on the list (the toast opens it). */
export async function duplicateWorkflowFromListAction(subAccountId: string, workflowId: string): Promise<DataResult<{ id: string; name: string }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "automations");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can duplicate automations.");
    const copy = await asUser(async (tx) => {
      const id = await duplicateWorkflow(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, workflowId);
      return { id, name: (await getWorkflow(tx, subAccountId, id))?.name ?? "Copy" };
    });
    revalidatePath(base(subAccountId));
    return copy;
  });
}

/** "Duplicate": a draft copy of the saved automation (docs/DUPLICATE.md), then opens it. */
export async function duplicateWorkflowAction(subAccountId: string, workflowId: string, _: ActionState): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "automations");
    id = await asUser((tx) => duplicateWorkflow(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, workflowId));
    revalidatePath(base(subAccountId));
  });
  if (state?.error) return state;
  redirect(`${base(subAccountId)}/${id}`);
}
