"use server";

import { applyWorkflowRecipe, buildWorkflowWithAi, cancelEnrollment, createWorkflow, deleteWorkflow, duplicateWorkflow, moveWorkflowsToFolder, regenerateInboundKey, saveWorkflow, setWorkflowStatus, UserFacingError, workflowInboundInfo, type ExitGoal, type InboundInfo, type WorkflowStep, type WorkflowTrigger } from "@asr/core";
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

/** "Build with AI": a draft automation from a description, with the account's own AI key (docs/AUTOMATIONS-MCP.md "Build with AI"). */
export async function buildWorkflowWithAiAction(subAccountId: string, input: { description: string; folder?: string | null }): Promise<DataResult<{ id: string; name: string; summary: string }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "automations");
    const out = await buildWorkflowWithAi(asUser, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, input);
    revalidatePath(base(subAccountId));
    return out;
  });
}
