"use server";

import { archiveTeamTasks, createTeamTask, deleteTeamTask, handTeamTask, listPreviousDone, moveTeamTask, unassignTeamTask, updateTeamTask, type TeamTaskStatus } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

type TaskData = { title: string; notes: string; dueOn: string; subAccountId: string; status: TeamTaskStatus };
const path = (a: string) => `/agency/${a}/board`;
/** A project task's card changes its project too (ticked, unticked, reassigned). */
const revalidateBoth = (a: string) => {
  revalidatePath(path(a));
  revalidatePath(`/agency/${a}/projects`);
};

export async function addTeamTaskAction(agencyId: string, boardUserId: string, data: TaskData): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await assertAgencySection(agencyId, "board");
    await asUser((tx) => createTeamTask(tx, { agencyId, userId: ctx.userId }, boardUserId, data));
    revalidatePath(path(agencyId));
    return null;
  });
}

export async function saveTeamTaskAction(agencyId: string, id: string, data: TaskData): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "board");
    await asUser((tx) => updateTeamTask(tx, agencyId, id, data));
    revalidateBoth(agencyId);
    return null;
  });
}

export async function moveTeamTaskAction(agencyId: string, id: string, status: TeamTaskStatus, position: number): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "board");
    await asUser((tx) => moveTeamTask(tx, agencyId, id, status, position));
    revalidatePath(`/agency/${agencyId}/projects`);
    return null;
  });
}

export async function handTeamTaskAction(agencyId: string, id: string, toUserId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "board");
    await asUser((tx) => handTeamTask(tx, agencyId, id, toUserId));
    revalidateBoth(agencyId);
    return null;
  });
}

export async function deleteTeamTaskAction(agencyId: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "board");
    await asUser((tx) => deleteTeamTask(tx, agencyId, id));
    revalidatePath(path(agencyId));
    return null;
  });
}

/** "Unassign me": the project task goes back to unassigned and its card leaves the board. */
export async function unassignTeamTaskAction(agencyId: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "board");
    await asUser((tx) => unassignTeamTask(tx, agencyId, id));
    revalidateBoth(agencyId);
    return null;
  });
}

/** Archive: done cards (all of the board's, or these) move to "Previous done". */
export async function archiveTeamTasksAction(agencyId: string, boardUserId: string, ids?: string[]): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "board");
    const n = await asUser((tx) => archiveTeamTasks(tx, agencyId, boardUserId, ids));
    revalidatePath(path(agencyId));
    return n;
  });
}

export type PreviousDoneItem = { id: string; title: string; clientName: string | null; projectName: string | null; projectId: string | null; completedAt: string | null };

/** A page of "Previous done". */
export async function previousDoneAction(agencyId: string, boardUserId: string, offset: number): Promise<DataResult<{ items: PreviousDoneItem[]; hasMore: boolean }>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "board");
    const r = await asUser((tx) => listPreviousDone(tx, agencyId, boardUserId, { offset, limit: 20 }));
    return {
      hasMore: r.hasMore,
      items: r.items.map((x) => ({ id: x.id, title: x.title, clientName: x.clientName, projectName: x.projectName, projectId: x.projectId, completedAt: x.completedAt?.toISOString() ?? null })),
    };
  });
}
