"use server";

import { createTeamTask, deleteTeamTask, handTeamTask, moveTeamTask, updateTeamTask, type TeamTaskStatus } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireAgency } from "@/lib/session";

type TaskData = { title: string; notes: string; dueOn: string; subAccountId: string; status: TeamTaskStatus };
const path = (a: string) => `/agency/${a}/board`;

export async function addTeamTaskAction(agencyId: string, boardUserId: string, data: TaskData): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await requireAgency(agencyId);
    await asUser((tx) => createTeamTask(tx, { agencyId, userId: ctx.userId }, boardUserId, data));
    revalidatePath(path(agencyId));
    return null;
  });
}

export async function saveTeamTaskAction(agencyId: string, id: string, data: TaskData): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => updateTeamTask(tx, agencyId, id, data));
    revalidatePath(path(agencyId));
    return null;
  });
}

export async function moveTeamTaskAction(agencyId: string, id: string, status: TeamTaskStatus, position: number): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => moveTeamTask(tx, agencyId, id, status, position));
    return null;
  });
}

export async function handTeamTaskAction(agencyId: string, id: string, toUserId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => handTeamTask(tx, agencyId, id, toUserId));
    revalidatePath(path(agencyId));
    return null;
  });
}

export async function deleteTeamTaskAction(agencyId: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => deleteTeamTask(tx, agencyId, id));
    revalidatePath(path(agencyId));
    return null;
  });
}
