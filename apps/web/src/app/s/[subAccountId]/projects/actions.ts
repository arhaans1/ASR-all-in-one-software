"use server";

import {
  applyBoardOp,
  assertTeamSide,
  applyProjectTemplate,
  changeFunnelType,
  launchProjectIfNone,
  launchProject,
  createProject,
  deleteProject,
  normalizeFunnelKey,
  saveProjectNotes,
  setProjectStatus,
  updateProject,
  type BoardOp,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { NoteSave } from "@/components/team-notes/panel";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { projectDetails } from "@/lib/project-form";
import { asUser, requireModule } from "@/lib/session";
import { projectNote } from "@/lib/team-notes";

/** The Project overview tab (docs/ONBOARDING-REVAMP.md §2); a project other than the newest one is picked with ?project=. */
const path = (sub: string, id?: string) => `/s/${sub}/dashboard/project${id ? `?project=${id}` : ""}`;
const refresh = (sub: string) => revalidatePath(`/s/${sub}/dashboard`, "layout");
async function scope(sub: string) {
  const ctx = await requireModule(sub, "projects");
  // The team side only: a client's own owner or admin holds Projects too (docs/ONBOARDING-REVAMP.md §2).
  assertTeamSide(ctx);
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
    refresh(sub);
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

/** The project's own notes, saved as they're typed (the "Project notes" tab; `base` as in saveTeamNoteAction). Their old links box is part of the text now. */
export async function saveProjectNoteAction(sub: string, projectId: string, content: string, base?: string): Promise<DataResult<NoteSave>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    const r = await asUser((tx) => saveProjectNotes(tx, s, projectId, { notes: content, links: "" }, base));
    if (r.saved) return { saved: true, updatedAt: r.updatedAt.toISOString(), updatedBy: null };
    const now = projectNote({ id: projectId, notes: r.current })!;
    return { saved: false, current: { title: "Project notes", content: now.content, updatedAt: now.updatedAt, updatedBy: null } };
  });
}

export async function applyTemplateAction(sub: string, projectId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const template = formText(form, "template");
    const type = normalizeFunnelKey(template);
    if (!type) return { error: "Pick a template." };
    await asUser((tx) => applyProjectTemplate(tx, s, projectId, type, formText(form, "replace") === "on"));
    refresh(sub);
    return { message: "Template added." };
  });
}

/** The status menu on the Project overview (optimistic in the browser; RLS needs projects.edit). */
export async function setProjectStatusAction(sub: string, projectId: string, status: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    await asUser((tx) => setProjectStatus(tx, sub, projectId, status));
    refresh(sub);
    return null;
  });
}

export async function boardAction(sub: string, projectId: string, op: BoardOp): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    const id = await asUser((tx) => applyBoardOp(tx, s, projectId, op));
    refresh(sub);
    return id;
  });
}

/** Saves the client's funnel type; with "rebuild" (and a project) the project's board is rebuilt from it. */
export async function setFunnelTypeAction(sub: string, projectId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const rebuild = projectId && formText(form, "rebuild") === "on" ? projectId : null;
    // An account without a project gets it launched from the type straight away (docs/ONBOARDING-REVAMP.md "Project on creation").
    const launched = await asUser(async (tx) => {
      await changeFunnelType(tx, s, formText(form, "funnelType"), rebuild);
      return projectId ? null : launchProjectIfNone(tx, s);
    });
    revalidatePath(`/s/${sub}`, "layout");
    return { message: rebuild ? "Funnel type saved and the project rebuilt." : launched ? "Funnel type saved and its project launched." : "Funnel type saved." };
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
