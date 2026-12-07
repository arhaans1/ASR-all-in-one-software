"use server";

import { audienceSize, cancelBroadcast, createBroadcast, createResendBroadcast, deleteBroadcast, duplicateBroadcast, saveBroadcast, sendBroadcastTest, startBroadcast, type BroadcastInput } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, requestOrigin, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const base = (sub: string) => `/s/${sub}/broadcasts`;

export async function createBroadcastAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    id = await asUser((tx) => createBroadcast(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "name")));
  });
  if (state?.error) return state;
  redirect(`${base(subAccountId)}/${id}`);
}

export async function saveBroadcastAction(subAccountId: string, id: string, data: BroadcastInput): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "conversations");
    return asUser(async (tx) => {
      await saveBroadcast(tx, subAccountId, id, data);
      return audienceSize(tx, subAccountId, data.audience, data.channel);
    });
  });
}

export async function startBroadcastAction(subAccountId: string, id: string, data: BroadcastInput, scheduledAt: string | null): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "conversations");
    const origin = await requestOrigin();
    const n = await asUser(async (tx) => {
      await saveBroadcast(tx, subAccountId, id, data);
      return startBroadcast(tx, subAccountId, id, origin, scheduledAt ? new Date(scheduledAt) : null);
    });
    revalidatePath(base(subAccountId));
    return n;
  });
}

/** Saves the draft, then sends it to the person (or team members) as a test (docs/CONVERSATIONS.md "Broadcasts"). */
export async function testBroadcastAction(subAccountId: string, id: string, data: BroadcastInput, to: string): Promise<DataResult<string[]>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    await asUser((tx) => saveBroadcast(tx, subAccountId, id, data));
    const r = await asUser((tx) => sendBroadcastTest(tx, (fn) => withService(getDatabase(), fn), { subAccountId, userId: ctx.userId }, id, to));
    return r.sent;
  }, "testBroadcast");
}

export async function cancelBroadcastAction(subAccountId: string, id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "conversations");
    await asUser((tx) => cancelBroadcast(tx, id));
    revalidatePath(`${base(subAccountId)}/${id}`);
  });
}

export async function deleteBroadcastAction(subAccountId: string, id: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await requireModule(subAccountId, "conversations");
    await asUser((tx) => deleteBroadcast(tx, subAccountId, id));
  });
  if (state?.error) return state;
  redirect(base(subAccountId));
}

export async function resendBroadcastAction(subAccountId: string, id: string, who: "not_opened" | "not_clicked", _: ActionState): Promise<ActionState> {
  let next = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    next = await asUser((tx) => createResendBroadcast(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, id, who));
  });
  if (state?.error) return state;
  redirect(`${base(subAccountId)}/${next}`);
}

/** "Duplicate": a draft copy of the saved broadcast (docs/DUPLICATE.md), then opens it. */
export async function duplicateBroadcastAction(subAccountId: string, id: string, _: ActionState): Promise<ActionState> {
  let copy = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    copy = await asUser((tx) => duplicateBroadcast(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, id));
    revalidatePath(base(subAccountId));
  });
  if (state?.error) return state;
  redirect(`${base(subAccountId)}/${copy}`);
}
