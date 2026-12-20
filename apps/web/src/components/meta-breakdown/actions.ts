"use server";

import {
  attributionModel,
  checkFormula,
  createMetaAdsCustomMetric,
  createMetaAdsView,
  customMetricDef,
  deleteMetaAdsCustomMetric,
  deleteMetaAdsView,
  formatMetricDef,
  isMetaMetricFormat,
  metaMetricTotals,
  updateMetaAdsCustomMetric,
  updateMetaAdsView,
  UserFacingError,
} from "@asr/core";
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

/**
 * Custom formula metrics from the builder (docs/META_ADS.md "Custom metrics"): the Meta Ads module first; RLS decides the
 * rest (a shared metric needs "Connect and change Meta Ads", a personal one is the person's own).
 */
export type CustomMetricInput = { name: string; formula: string; format: string; lowerIsBetter: boolean; description: string; shared: boolean };

export async function createCustomMetricAction(subAccountId: string, input: CustomMetricInput): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "meta_ads");
    const metric = await asUser((tx) => createMetaAdsCustomMetric(tx, subAccountId, ctx.userId, input));
    return metric.key;
  }, "createMetaCustomMetric");
}

export async function updateCustomMetricAction(subAccountId: string, key: string, patch: Omit<CustomMetricInput, "shared">): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "meta_ads");
    const metric = await asUser((tx) => updateMetaAdsCustomMetric(tx, subAccountId, key, patch));
    return metric.key;
  }, "updateMetaCustomMetric");
}

export async function deleteCustomMetricAction(subAccountId: string, key: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "meta_ads");
    const metric = await asUser((tx) => deleteMetaAdsCustomMetric(tx, subAccountId, key));
    return metric.key;
  }, "deleteMetaCustomMetric");
}

/** A formula worked out on the account's totals for the page's dates (as the person: RLS). */
export async function previewCustomMetricAction(
  subAccountId: string,
  input: { formula: string; format: string },
  range: { since: string; until: string; touch: "first" | "last"; adAccountIds: string[] },
): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "meta_ads");
    const checked = checkFormula(input.formula);
    if (!checked.ok) throw new UserFacingError(checked.error);
    // Dates as YYYY-MM-DD, or both empty (Lifetime).
    const date = (d: unknown) => typeof d === "string" && (d === "" || /^\d{4}-\d{2}-\d{2}$/.test(d));
    if (!date(range.since) || !date(range.until)) throw new UserFacingError("Pick the dates again.");
    const format = isMetaMetricFormat(input.format) ? input.format : "count";
    const accounts = range.adAccountIds.filter((a) => /^act_[0-9]{1,30}$/.test(a)).slice(0, 50);
    const m = await asUser((tx) => metaMetricTotals(tx, subAccountId, { since: range.since, until: range.until }, attributionModel(range.touch), { adAccountIds: accounts, stages: /\bstage_[0-9a-f]{8}/.test(input.formula) }));
    const def = customMetricDef({ key: "cm_preview00", name: "Preview", formula: input.formula, format, lowerIsBetter: false, description: "" });
    return formatMetricDef(def, def.value(m), m);
  }, "previewMetaCustomMetric");
}
