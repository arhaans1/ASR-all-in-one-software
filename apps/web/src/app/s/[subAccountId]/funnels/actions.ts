"use server";

import {
  canManage,
  deleteFunnel,
  instantiateFunnelTemplate,
  publishFunnel,
  saveFunnelSettings,
  setFunnelChecklistItem,
  unpublishFunnel,
  UserFacingError,
  type FunnelSettings,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const base = (subAccountId: string) => `/s/${subAccountId}/funnels`;

async function adminScope(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "funnels");
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can create and change funnels.");
  return { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
}

export async function createFunnelAction(subAccountId: string, input: { type: string; name: string; settings: Partial<FunnelSettings> }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const scope = await adminScope(subAccountId);
    const { id } = await asUser((tx) => instantiateFunnelTemplate(tx, scope, input));
    revalidatePath(base(subAccountId));
    return id;
  }, "createFunnel");
}

export async function saveFunnelSettingsAction(subAccountId: string, funnelId: string, settings: FunnelSettings): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const scope = await adminScope(subAccountId);
    await asUser((tx) => saveFunnelSettings(tx, scope, funnelId, settings));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return null;
  });
}

export async function setChecklistItemAction(subAccountId: string, funnelId: string, key: string, done: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    await asUser((tx) => setFunnelChecklistItem(tx, subAccountId, funnelId, key, done));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return null;
  });
}

export async function publishFunnelAction(subAccountId: string, funnelId: string, on: boolean, allowPlaceholders = false): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    await asUser((tx) => (on ? publishFunnel(tx, subAccountId, funnelId, { allowPlaceholders }) : unpublishFunnel(tx, subAccountId, funnelId)));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return null;
  });
}

export async function deleteFunnelAction(subAccountId: string, funnelId: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await adminScope(subAccountId);
    await asUser((tx) => deleteFunnel(tx, subAccountId, funnelId));
  });
  if (state?.error) return state;
  redirect(base(subAccountId));
}
