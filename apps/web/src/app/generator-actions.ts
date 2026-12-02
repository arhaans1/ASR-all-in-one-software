"use server";

import { cancelJob, enqueueJob, getCamInputs, editSkillPrompt, restoreStudioVersion, reviseJob, saveCamInputs, type CamInputs, type JobKind } from "@asr/core";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { runDataAction, type DataResult } from "@/lib/actions";
import { kickAiJobs } from "@/lib/ai-jobs";
import { asUser, requireAgency, requireModule } from "@/lib/session";

/** AI generators in Project Studio (docs/AI-GENERATORS.md). The database checks every permission. */
const studio = (sub: string) => `/s/${sub}/project-studio`;

export async function saveCamInputsAction(subAccountId: string, funnelId: string | null, inputs: Partial<CamInputs>): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "project_studio");
    await asUser((tx) => saveCamInputs(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, funnelId, inputs));
    revalidatePath(studio(subAccountId));
    return null;
  });
}

export async function startJobAction(subAccountId: string, kind: JobKind, funnelId: string | null): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "project_studio");
    const id = await asUser(async (tx) => enqueueJob(tx, subAccountId, { kind, funnelId, inputs: (await getCamInputs(tx, subAccountId, funnelId)).inputs }));
    after(kickAiJobs);
    revalidatePath(studio(subAccountId));
    return id;
  });
}

export async function reviseJobAction(subAccountId: string, jobId: string, feedback: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "project_studio");
    await asUser((tx) => reviseJob(tx, jobId, feedback));
    after(kickAiJobs);
    revalidatePath(`${studio(subAccountId)}/jobs/${jobId}`);
    return null;
  });
}

export async function cancelJobAction(subAccountId: string, jobId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "project_studio");
    await asUser((tx) => cancelJob(tx, jobId));
    revalidatePath(`${studio(subAccountId)}/jobs/${jobId}`);
    return null;
  });
}

export async function restoreVersionAction(subAccountId: string, itemId: string, version: number): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "project_studio");
    await asUser((tx) => restoreStudioVersion(tx, itemId, version));
    revalidatePath(`${studio(subAccountId)}/${itemId}`);
    return null;
  });
}

export async function saveSkillAction(agencyId: string, skillId: string, systemPrompt: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    const id = await asUser((tx) => editSkillPrompt(tx, agencyId, skillId, systemPrompt));
    revalidatePath(`/agency/${agencyId}/ai/skills`);
    return id;
  });
}
