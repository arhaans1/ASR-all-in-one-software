"use server";

import { cancelEnrollment, createWorkflow, deleteWorkflow, saveWorkflow, setWorkflowStatus, type ExitGoal, type WorkflowStep, type WorkflowTrigger } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const base = (sub: string) => `/s/${sub}/automations`;

export async function createWorkflowAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "automations");
    id = await asUser((tx) => createWorkflow(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "name")));
  });
  if (state?.error) return state;
  redirect(`${base(subAccountId)}/${id}`);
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
