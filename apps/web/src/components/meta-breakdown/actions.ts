"use server";

import { createMetaAdsView, deleteMetaAdsView, updateMetaAdsView } from "@asr/core";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/**
 * Saved Meta Ads views from the customise panel (docs/META_ADS.md "Metrics, cards and columns"). The client account's
 * Meta Ads module is checked first; the database (RLS) decides the rest: a shared view needs "Connect and change Meta
 * Ads", a personal one is the person's own.
 */
export type SaveViewInput = { name: string; cards: string[]; columns: string[]; shared: boolean; isDefault: boolean; pinned: boolean };

export async function createMetaViewAction(subAccountId: string, input: SaveViewInput): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "meta_ads");
    return asUser((tx) => createMetaAdsView(tx, subAccountId, ctx.userId, input));
  }, "createMetaView");
}

export type ViewPatch = { name?: string; cards?: string[]; columns?: string[]; isDefault?: boolean; pinned?: boolean };

export async function updateMetaViewAction(subAccountId: string, id: string, patch: ViewPatch): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "meta_ads");
    const view = await asUser((tx) => updateMetaAdsView(tx, subAccountId, ctx.userId, id, patch));
    return view.id;
  }, "updateMetaView");
}

export async function deleteMetaViewAction(subAccountId: string, id: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "meta_ads");
    await asUser((tx) => deleteMetaAdsView(tx, subAccountId, id));
    return id;
  }, "deleteMetaView");
}
