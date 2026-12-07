"use server";

import { createTask, deleteTask, setTaskDone, updateTask } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/** Tasks show on the contact, the Tasks page and the contacts list: refresh everything under Contacts. */
const refresh = (subAccountId: string) => revalidatePath(`/s/${subAccountId}/contacts`, "layout");

function taskFromForm(form: FormData) {
  return {
    title: formText(form, "title"),
    body: formText(form, "body"),
    dueAt: formText(form, "dueAt") || null,
    assignedUserId: formText(form, "assignedUserId") || null,
    repeat: formText(form, "repeat"),
  };
}

export async function addTaskAction(subAccountId: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    await asUser((tx) => createTask(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, contactId, taskFromForm(form)));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function updateTaskAction(subAccountId: string, taskId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => updateTask(tx, subAccountId, taskId, taskFromForm(form)));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function setTaskDoneAction(subAccountId: string, taskId: string, done: boolean): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => setTaskDone(tx, subAccountId, taskId, done));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function deleteTaskAction(subAccountId: string, taskId: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => deleteTask(tx, subAccountId, taskId));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}
