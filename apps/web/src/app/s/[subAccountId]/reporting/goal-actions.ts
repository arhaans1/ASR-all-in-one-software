"use server";

import { createGoal, deleteGoal, setGoalStatus, updateGoal, type GoalInput } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (subAccountId: string) => `/s/${subAccountId}/reporting`;

/** Adds a goal (goalId null) or changes one; admins only (the database's goals_write policy decides). */
export async function saveGoalAction(subAccountId: string, goalId: string | null, input: GoalInput): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "reporting");
    const id = goalId
      ? (await asUser((tx) => updateGoal(tx, subAccountId, goalId, input)), goalId)
      : await asUser((tx) => createGoal(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, input));
    revalidatePath(path(subAccountId));
    return id;
  }, "saveGoal");
}

export async function archiveGoalAction(subAccountId: string, goalId: string, archived: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "reporting");
    await asUser((tx) => setGoalStatus(tx, subAccountId, goalId, archived ? "archived" : "active"));
    revalidatePath(path(subAccountId));
    return null;
  }, "archiveGoal");
}

export async function deleteGoalAction(subAccountId: string, goalId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "reporting");
    await asUser((tx) => deleteGoal(tx, subAccountId, goalId));
    revalidatePath(path(subAccountId));
    return null;
  }, "deleteGoal");
}
