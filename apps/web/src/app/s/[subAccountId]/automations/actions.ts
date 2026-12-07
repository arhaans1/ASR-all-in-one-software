"use server";

import { applyWorkflowRecipe, cancelEnrollment, createWorkflow, deleteWorkflow, duplicateWorkflow, getWorkflow, listContacts, listWorkflowVersions, restoreWorkflowVersion, testWorkflow, moveWorkflowsToFolder, regenerateInboundKey, saveWorkflow, setWorkflowStatus, UserFacingError, workflowInboundInfo, type ExitGoal, type InboundInfo, type WorkflowStep, type WorkflowTrigger } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { requestOrigin } from "@/lib/supabase/sign-in-link";

const base = (sub: string) => `/s/${sub}/automations`;

export async function createWorkflowAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "automations");
    const recipe = formText(form, "recipe");
    id = await asUser(async (tx) => {
      const created = await createWorkflow(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "name"), formText(form, "folder"));
      if (recipe) await applyWorkflowRecipe(tx, subAccountId, created, recipe);
      return created;
    });
  });
  if (state?.error) return state;
  redirect(`${base(subAccountId)}/${id}`);
}

/** "Move to folder" on the Automations page (an empty folder takes it out of its folder). */
export async function moveWorkflowFolderAction(subAccountId: string, workflowId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "automations");
    await asUser((tx) => moveWorkflowsToFolder(tx, subAccountId, [workflowId], formText(form, "folder")));
    revalidatePath(base(subAccountId));
  });
}

export async function saveWorkflowAction(subAccountId: string, workflowId: string, data: { name: string; trigger: WorkflowTrigger; steps: WorkflowStep[]; exitOn: ExitGoal[] }): Promise<DataResult<{ warning: string | null }>> {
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

export async function deleteWorkflowAction(subAccountId: string, workflowId: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await requireModule(subAccountId, "automations");
    await asUser((tx) => deleteWorkflow(tx, subAccountId, workflowId));
  });
  if (state?.error) return state;
  redirect(base(subAccountId));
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
