"use server";

import {
  applyBoardOp,
  applyProjectTemplate,
  changeFunnelType,
  launchProject,
  createProject,
  deleteProject,
  toFunnelType,
  saveProjectNotes,
  updateProject,
  type BoardOp,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { projectDetails } from "@/lib/project-form";
import { asUser, requireModule } from "@/lib/session";

const path = (sub: string, id?: string) => `/s/${sub}/projects${id ? `/${id}` : ""}`;
async function scope(sub: string) {
  const ctx = await requireModule(sub, "projects");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}

export async function createProjectAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const s = await scope(sub);
    const template = formText(form, "template");
    id = await asUser((tx) => createProject(tx, s, { ...projectDetails(form), funnelType: template || null }));
  });
  if (state?.error) return state;
  redirect(path(sub, id));
}

export async function updateProjectAction(sub: string, projectId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => updateProject(tx, sub, projectId, projectDetails(form)));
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
    const type = toFunnelType(template);
    if (!type) return { error: "Pick a template." };
    await asUser((tx) => applyProjectTemplate(tx, s, projectId, type, formText(form, "replace") === "on"));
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

/** Saves the client's funnel type; with "rebuild" (and a project) the project's board is rebuilt from it. */
export async function setFunnelTypeAction(sub: string, projectId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const rebuild = projectId && formText(form, "rebuild") === "on" ? projectId : null;
    await asUser((tx) => changeFunnelType(tx, s, formText(form, "funnelType"), rebuild));
    revalidatePath(`/s/${sub}`, "layout");
    return { message: rebuild ? "Funnel type saved and the project rebuilt." : "Funnel type saved." };
  });
}

/** Launches the client's project from their funnel type, managed by whoever launched it. */
export async function launchProjectAction(sub: string, _: ActionState): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const s = await scope(sub);
    id = await asUser((tx) => launchProject(tx, s, { operatorId: s.userId }));
  });
  if (state?.error) return state;
  redirect(path(sub, id));
}
