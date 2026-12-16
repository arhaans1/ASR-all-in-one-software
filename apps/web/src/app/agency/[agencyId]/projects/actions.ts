"use server";

import { applyBoardOp, createProject, listSubAccounts, setProjectStatus, UserFacingError, type BoardOp } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { projectDetails } from "@/lib/project-form";
import { asUser, requireModule, assertAgencySection } from "@/lib/session";

/** The project board: a card dragged to another column (or moved with its menu). RLS checks the projects module. */
export async function setProjectStatusAction(agencyId: string, subAccountId: string, projectId: string, status: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "projects");
    await asUser((tx) => setProjectStatus(tx, subAccountId, projectId, status));
    revalidatePath(`/agency/${agencyId}/projects`);
    revalidatePath(`/s/${subAccountId}/dashboard`, "layout");
    return null;
  });
}

/** "New project" on the agency's Projects page: pick the client account, then the template (RLS applies). */
export async function createAgencyProjectAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let target = "";
  const state = await runAction(async () => {
    const subAccountId = formText(form, "subAccountId");
    if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) throw new UserFacingError("Pick a client account.");
    const ctx = await assertAgencySection(agencyId, "projects");
    const template = formText(form, "template");
    const id = await asUser(async (tx) => {
      if (!(await listSubAccounts(tx, agencyId)).some((s) => s.id === subAccountId)) throw new UserFacingError("That client account isn't in this agency.");
      // RLS: needs the Projects module and projects.edit in that account.
      return createProject(tx, { agencyId, subAccountId, userId: ctx.userId }, { ...projectDetails(form), funnelType: template || null });
    });
    revalidatePath(`/agency/${agencyId}/projects`);
    target = `/s/${subAccountId}/dashboard/project?project=${id}`;
  });
  if (state?.error) return state;
  redirect(target);
}

/** A board change made from the project panel on the agency's Projects page (same checks as on the project page). */
export async function agencyBoardAction(agencyId: string, subAccountId: string, projectId: string, op: BoardOp): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "projects");
    const id = await asUser((tx) => applyBoardOp(tx, { agencyId: ctx.agency.id, subAccountId }, projectId, op));
    revalidatePath(`/agency/${agencyId}/projects`);
    revalidatePath(`/s/${subAccountId}/dashboard`, "layout");
    return id;
  });
}
