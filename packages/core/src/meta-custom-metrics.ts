import { metaAdsCustomMetrics, subAccounts, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { checkFormula, CUSTOM_METRIC_KEY, isMetaMetricFormat, META_CUSTOM_METRIC_TEMPLATES, stageKey, type MetaCustomMetric, type MetaMetricFormat } from "./meta-metric-catalog";

/**
 * Custom formula metrics for Meta Ads (docs/META_ADS.md "Custom metrics"): saved per client account, for the person or
 * the whole team, and used by their key (`cm_…`) as KPI cards, table columns, sorts and in saved views. Everything runs
 * as the person (RLS: Meta Ads module; a personal metric only for its owner; a shared one changed only with "Connect
 * and change Meta Ads").
 */
export const MAX_CUSTOM_METRICS = 100;

export type MetaAdsCustomMetric = MetaCustomMetric & {
  id: string;
  /** Shared with the account's team (else the person's own). */
  shared: boolean;
  updatedAt: Date;
};

const nameInput = z.string().trim().min(1, "Give the metric a name").max(60, "Keep the name under 60 characters");
const descriptionInput = z.string().trim().max(200, "Keep the description under 200 characters");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHARED_DENIED = 'Saving a metric for the whole team needs "Connect and change Meta Ads". Save it for yourself instead.';
const CHANGE_DENIED = 'Changing a shared metric needs "Connect and change Meta Ads".';

const toMetric = (r: typeof metaAdsCustomMetrics.$inferSelect): MetaAdsCustomMetric => ({
  id: r.id,
  key: r.key,
  name: r.name,
  formula: r.formula,
  format: isMetaMetricFormat(r.format) ? r.format : "count",
  lowerIsBetter: r.lowerIsBetter,
  description: r.description,
  shared: r.ownerId === null,
  updatedAt: r.updatedAt,
});

function formulaInput(v: unknown): string {
  const formula = typeof v === "string" ? v.trim() : "";
  const checked = checkFormula(formula);
  if (!checked.ok) throw new UserFacingError(checked.error);
  return formula;
}

function formatInput(v: unknown): MetaMetricFormat {
  if (v === undefined || v === null || v === "") return "count";
  if (!isMetaMetricFormat(v)) throw new UserFacingError("Pick a format: money, crm_money, count, percent, decimal or roas.");
  return v;
}

const newKey = () => `cm_${randomBytes(6).toString("hex").slice(0, 10)}`;

/** The custom metrics the person sees on this account: the team's first, then their own, by name. */
export async function listMetaAdsCustomMetrics(tx: UserTx, subAccountId: string): Promise<MetaAdsCustomMetric[]> {
  const rows = await tx
    .select()
    .from(metaAdsCustomMetrics)
    .where(eq(metaAdsCustomMetrics.subAccountId, subAccountId))
    .orderBy(sql`${metaAdsCustomMetrics.ownerId} is not null`, asc(sql`lower(${metaAdsCustomMetrics.name})`))
    .limit(MAX_CUSTOM_METRICS * 2);
  return rows.map(toMetric);
}

/** One custom metric by its id or its key (`cm_…`). */
export async function getMetaAdsCustomMetric(tx: UserTx, subAccountId: string, idOrKey: string): Promise<MetaAdsCustomMetric | null> {
  const by = UUID.test(idOrKey) ? eq(metaAdsCustomMetrics.id, idOrKey) : CUSTOM_METRIC_KEY.test(idOrKey) ? eq(metaAdsCustomMetrics.key, idOrKey) : null;
  if (!by) return null;
  const [r] = await tx.select().from(metaAdsCustomMetrics).where(and(eq(metaAdsCustomMetrics.subAccountId, subAccountId), by));
  return r ? toMetric(r) : null;
}

export type MetaAdsCustomMetricInput = {
  name: string;
  formula: string;
  format?: unknown;
  lowerIsBetter?: boolean;
  description?: string;
  shared?: boolean;
};

/** Saves a new custom metric (its formula checked first). Returns it, with its key. */
export async function createMetaAdsCustomMetric(tx: UserTx, subAccountId: string, userId: string, input: MetaAdsCustomMetricInput): Promise<MetaAdsCustomMetric> {
  const name = nameInput.parse(input.name);
  const formula = formulaInput(input.formula);
  const format = formatInput(input.format);
  const description = descriptionInput.parse(input.description ?? "");
  const shared = !!input.shared;
  const [sub] = await tx.select({ agencyId: subAccounts.agencyId }).from(subAccounts).where(eq(subAccounts.id, subAccountId));
  if (!sub) throw new UserFacingError("That account isn't available.");
  const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(metaAdsCustomMetrics).where(eq(metaAdsCustomMetrics.subAccountId, subAccountId));
  if (n >= MAX_CUSTOM_METRICS) throw new UserFacingError(`An account can have up to ${MAX_CUSTOM_METRICS} custom metrics. Delete one first.`);
  try {
    const [row] = await tx
      .insert(metaAdsCustomMetrics)
      .values({ agencyId: sub.agencyId, subAccountId, ownerId: shared ? null : userId, key: newKey(), name, formula, format, lowerIsBetter: !!input.lowerIsBetter, description, createdBy: userId })
      .returning();
    return toMetric(row!);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(shared ? SHARED_DENIED : "You need the Meta Ads module to save custom metrics.");
    throw error;
  }
}

export type MetaAdsCustomMetricPatch = Partial<Omit<MetaAdsCustomMetricInput, "shared">>;

/** Changes a custom metric's name, formula, format, direction or description. Its key and sharing stay. */
export async function updateMetaAdsCustomMetric(tx: UserTx, subAccountId: string, idOrKey: string, patch: MetaAdsCustomMetricPatch): Promise<MetaAdsCustomMetric> {
  const metric = await getMetaAdsCustomMetric(tx, subAccountId, idOrKey);
  if (!metric) throw new UserFacingError("That custom metric isn't there any more.");
  const set: Partial<typeof metaAdsCustomMetrics.$inferInsert> = {};
  if (patch.name !== undefined) set.name = nameInput.parse(patch.name);
  if (patch.formula !== undefined) set.formula = formulaInput(patch.formula);
  if (patch.format !== undefined) set.format = formatInput(patch.format);
  if (patch.lowerIsBetter !== undefined) set.lowerIsBetter = !!patch.lowerIsBetter;
  if (patch.description !== undefined) set.description = descriptionInput.parse(patch.description ?? "");
  if (!Object.keys(set).length) return metric;
  try {
    const rows = await tx
      .update(metaAdsCustomMetrics)
      .set(set)
      .where(and(eq(metaAdsCustomMetrics.subAccountId, subAccountId), eq(metaAdsCustomMetrics.id, metric.id)))
      .returning();
    // RLS hides a row the person may read but not change: nothing comes back.
    if (!rows[0]) throw new UserFacingError(metric.shared ? CHANGE_DENIED : "That custom metric isn't there any more.");
    return toMetric(rows[0]);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(CHANGE_DENIED);
    throw error;
  }
}

/** Deletes a custom metric. Views that show it just leave it out. */
export async function deleteMetaAdsCustomMetric(tx: UserTx, subAccountId: string, idOrKey: string): Promise<MetaAdsCustomMetric> {
  const metric = await getMetaAdsCustomMetric(tx, subAccountId, idOrKey);
  if (!metric) throw new UserFacingError("That custom metric isn't there any more.");
  const rows = await tx
    .delete(metaAdsCustomMetrics)
    .where(and(eq(metaAdsCustomMetrics.subAccountId, subAccountId), eq(metaAdsCustomMetrics.id, metric.id)))
    .returning({ id: metaAdsCustomMetrics.id });
  if (!rows[0]) throw new UserFacingError('Deleting a shared metric needs "Connect and change Meta Ads".');
  return metric;
}

/** The leakage / lost-money templates, one click each. */
export const metaCustomMetricTemplates = () => META_CUSTOM_METRIC_TEMPLATES.map((t) => ({ ...t }));

export type MetaStageVariable = { pipelineId: string; pipeline: string; stageId: string; stage: string; position: number; variable: string; valueVariable: string };

/**
 * Each pipeline stage's formula variables (`stage_<key>`: deals from Meta ads added in the range that reached it;
 * `stage_<key>_value`: their value). Read as the person (RLS: Opportunities; none without it).
 */
export async function metaStageVariables(tx: UserTx, subAccountId: string): Promise<MetaStageVariable[]> {
  const rows = await tx.execute<{ pipeline_id: string; pipeline: string; stage_id: string; stage: string; position: number }>(sql`
    select pl.id as pipeline_id, pl.name as pipeline, st.id as stage_id, st.name as stage, st.position
    from pipelines pl join pipeline_stages st on st.pipeline_id = pl.id
    where pl.sub_account_id = ${subAccountId}
    order by pl.created_at, pl.id, st.position, st.created_at
    limit 500`);
  return rows.map((r) => {
    const k = stageKey(r.stage_id);
    return { pipelineId: r.pipeline_id, pipeline: r.pipeline, stageId: r.stage_id, stage: r.stage, position: Number(r.position), variable: `stage_${k}`, valueVariable: `stage_${k}_value` };
  });
}
