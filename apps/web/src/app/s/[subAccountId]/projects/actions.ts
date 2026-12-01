"use server";

import {
  applyBoardOp,
  applyProjectTemplate,
  createProject,
  deleteProject,
  isFunnelType,
  saveProjectNotes,
  updateProject,
  type BoardOp,
  type ProjectInput,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (sub: string, id?: string) => `/s/${sub}/projects${id ? `/${id}` : ""}`;
async function scope(sub: string) {
  const ctx = await requireModule(sub, "projects");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}

function details(form: FormData): ProjectInput {
  return {
    name: formText(form, "name"),
    status: formText(form, "status") || "onboarding",
    operatorId: formText(form, "operatorId") || null,
    driveFolderUrl: formText(form, "driveFolderUrl"),
    assetsFolderUrl: formText(form, "assetsFolderUrl"),
    startVideoUrl: formText(form, "startVideoUrl"),
    worksheetUrl: formText(form, "worksheetUrl"),
  };
}

export async function createProjectAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const s = await scope(sub);
    const template = formText(form, "template");
    id = await asUser((tx) => createProject(tx, s, { ...details(form), funnelType: isFunnelType(template) ? template : null }));
  });
  if (state?.error) return state;
  redirect(path(sub, id));
}

export async function updateProjectAction(sub: string, projectId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => updateProject(tx, sub, projectId, details(form)));
    revalidatePath(path(sub, projectId));
    return { message: "Project saved." };
  });
}

export async function deleteProjectAction(sub: string, projectId: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteProject(tx, sub, projectId));
  });
  if (state?.error) return state;
  redirect(path(sub));
}

export async function saveNotesAction(sub: string, projectId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => saveProjectNotes(tx, s, projectId, { notes: formText(form, "notes"), links: formText(form, "links") }));
    revalidatePath(path(sub, projectId));
    return { message: "Notes saved." };
  });
}

export async function applyTemplateAction(sub: string, projectId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const template = formText(form, "template");
    if (!isFunnelType(template)) return { error: "Pick a template." };
    await asUser((tx) => applyProjectTemplate(tx, s, projectId, template, formText(form, "replace") === "on"));
    revalidatePath(path(sub, projectId));
    return { message: "Template added." };
  });
}

export async function boardAction(sub: string, projectId: string, op: BoardOp): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    const id = await asUser((tx) => applyBoardOp(tx, s, projectId, op));
    revalidatePath(path(sub, projectId));
    return id;
  });
}
