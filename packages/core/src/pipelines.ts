import { opportunities, pipelineStages, pipelines, type UserTx } from "@asr/db";
import { and, asc, count, eq, max, sql } from "drizzle-orm";
import { z } from "zod";
import { textArray, type CustomFieldChanges } from "./contacts";
import { isPermissionDenied, UserFacingError } from "./errors";
import { assertOneOpenDeal } from "./opportunities";
import { DEFAULT_PIPELINE_STAGES } from "./tenancy";

const name = (what: string) => z.string().trim().min(1, `Give the ${what} a name`).max(60, `Keep the ${what} name under 60 characters`);

const MANAGE_ONLY = "Only admins can change pipelines.";

function rethrow(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError(MANAGE_ONLY);
  throw error;
}

/** Runs a pipeline-structure change; RLS lets only managers through. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    rethrow(error);
  }
}

export type PipelineSummary = { id: string; name: string; allowDuplicateDeals?: boolean; openDeals: number; stageCount: number };

/** Pipelines with how many stages and open deals each has. */
export async function listPipelineSummaries(tx: UserTx, subAccountId: string): Promise<PipelineSummary[]> {
  return tx
    .select({
      id: pipelines.id,
      name: pipelines.name,
      allowDuplicateDeals: pipelines.allowDuplicateDeals,
      openDeals: sql<number>`(select count(*)::int from ${opportunities} o where o.pipeline_id = pipelines.id and o.status = 'open')`,
      stageCount: sql<number>`(select count(*)::int from ${pipelineStages} s where s.pipeline_id = pipelines.id)`,
    })
    .from(pipelines)
    .where(eq(pipelines.subAccountId, subAccountId))
    .orderBy(asc(pipelines.createdAt));
}

/** The cookie that remembers the pipeline someone last opened in an account (read by Opportunities). */
export const pipelineCookie = (subAccountId: string) => `asr_pipeline_${subAccountId}`;

/**
 * The pipeline Opportunities opens when the address names none: the one this person used last, else the first
 * (oldest) pipeline that has open deals, else the first. An empty default pipeline no longer hides the deals.
 */
export function defaultPipeline<P extends Pick<PipelineSummary, "id" | "openDeals">>(list: P[], remembered?: string | null): P | undefined {
  return (remembered ? list.find((p) => p.id === remembered) : undefined) ?? list.find((p) => p.openDeals > 0) ?? list[0];
}

export async function listStages(tx: UserTx, subAccountId: string, pipelineId: string) {
  return tx
    .select({ id: pipelineStages.id, name: pipelineStages.name, position: pipelineStages.position })
    .from(pipelineStages)
    .where(and(eq(pipelineStages.subAccountId, subAccountId), eq(pipelineStages.pipelineId, pipelineId)))
    .orderBy(asc(pipelineStages.position), asc(pipelineStages.createdAt));
}

/** Every pipeline with its stages in order (for pickers such as the contacts filter). */
export async function listPipelinesWithStages(tx: UserTx, subAccountId: string): Promise<{ id: string; name: string; stages: { id: string; name: string }[] }[]> {
  const ps = await tx.select({ id: pipelines.id, name: pipelines.name }).from(pipelines).where(eq(pipelines.subAccountId, subAccountId)).orderBy(asc(pipelines.createdAt));
  const stages = await tx
    .select({ id: pipelineStages.id, name: pipelineStages.name, pipelineId: pipelineStages.pipelineId })
    .from(pipelineStages)
    .where(eq(pipelineStages.subAccountId, subAccountId))
    .orderBy(asc(pipelineStages.position), asc(pipelineStages.createdAt));
  return ps.map((p) => ({ ...p, stages: stages.filter((s) => s.pipelineId === p.id).map(({ id, name }) => ({ id, name })) }));
}

export async function createPipeline(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  input: { name: string; stages?: string[]; allowDuplicateDeals?: boolean },
): Promise<string> {
  const pipelineName = name("pipeline").parse(input.name);
  const stageNames = z
    .array(name("stage"))
    .min(1)
    .max(20)
    .refine((list) => new Set(list.map((n) => n.toLowerCase())).size === list.length, "Give each stage a different name")
    .parse(input.stages ?? DEFAULT_PIPELINE_STAGES);
  return guarded(async () => {
    const [p] = await tx.insert(pipelines).values({ ...scope, name: pipelineName, allowDuplicateDeals: input.allowDuplicateDeals === true }).returning({ id: pipelines.id });
    await tx
      .insert(pipelineStages)
      .values(stageNames.map((n, position) => ({ ...scope, pipelineId: p!.id, name: n, position })));
    return p!.id;
  });
}

export async function renamePipeline(tx: UserTx, subAccountId: string, pipelineId: string, newName: string) {
  const value = name("pipeline").parse(newName);
  await guarded(async () => {
    const rows = await tx
      .update(pipelines)
      .set({ name: value })
      .where(and(eq(pipelines.subAccountId, subAccountId), eq(pipelines.id, pipelineId)))
      .returning({ id: pipelines.id });
    if (rows.length === 0) throw new UserFacingError(MANAGE_ONLY);
  });
}

/**
 * Turns "Allow duplicate deals" on or off for a pipeline (docs/CONTACTS.md "Duplicate deals"). Off: one contact has at
 * most one open deal in it. Deals already there are left as they are.
 */
export async function setPipelineAllowDuplicates(tx: UserTx, subAccountId: string, pipelineId: string, allow: boolean) {
  await guarded(async () => {
    const rows = await tx
      .update(pipelines)
      .set({ allowDuplicateDeals: allow })
      .where(and(eq(pipelines.subAccountId, subAccountId), eq(pipelines.id, pipelineId)))
      .returning({ id: pipelines.id });
    if (rows.length === 0) throw new UserFacingError(MANAGE_ONLY);
  });
}

/** How many contacts have more than one open deal in the pipeline (to tidy up by hand; deals the person can see). */
export async function contactsWithDuplicateOpenDeals(tx: UserTx, subAccountId: string, pipelineId: string): Promise<number> {
  const [row] = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from (
      select contact_id from opportunities
       where sub_account_id = ${subAccountId} and pipeline_id = ${pipelineId} and status = 'open'
       group by contact_id having count(*) > 1) d`);
  return row?.n ?? 0;
}

/** Deletes a pipeline that has no deals (deals would be lost), and never the last one. */
export async function deletePipeline(tx: UserTx, subAccountId: string, pipelineId: string) {
  await guarded(async () => {
    const [{ n: total } = { n: 0 }] = await tx.select({ n: count() }).from(pipelines).where(eq(pipelines.subAccountId, subAccountId));
    if (total <= 1) throw new UserFacingError("You need at least one pipeline.");
    const [{ n: deals } = { n: 0 }] = await tx
      .select({ n: count() })
      .from(opportunities)
      .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.pipelineId, pipelineId)));
    if (deals > 0) {
      throw new UserFacingError(`This pipeline still has ${deals} ${deals === 1 ? "deal" : "deals"}. Move or delete them first.`);
    }
    const rows = await tx
      .delete(pipelines)
      .where(and(eq(pipelines.subAccountId, subAccountId), eq(pipelines.id, pipelineId)))
      .returning({ id: pipelines.id });
    if (rows.length === 0) throw new UserFacingError(MANAGE_ONLY);
  });
}

/** A pipeline can't have two stages with the same name (ignoring case): the board and "move its deals to" would be ambiguous. */
async function assertStageNameFree(tx: UserTx, subAccountId: string, pipelineId: string, value: string, exceptStageId?: string) {
  const [clash] = await tx
    .select({ id: pipelineStages.id })
    .from(pipelineStages)
    .where(
      and(
        eq(pipelineStages.subAccountId, subAccountId),
        eq(pipelineStages.pipelineId, pipelineId),
        sql`lower(${pipelineStages.name}) = lower(${value})`,
        exceptStageId ? sql`${pipelineStages.id} <> ${exceptStageId}` : undefined,
      ),
    )
    .limit(1);
  if (clash) throw new UserFacingError(`This pipeline already has a stage called "${value}".`);
}

export async function addStage(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  pipelineId: string,
  stageName: string,
): Promise<string> {
  const value = name("stage").parse(stageName);
  await assertStageNameFree(tx, scope.subAccountId, pipelineId, value);
  return guarded(async () => {
    const [{ top } = { top: null }] = await tx
      .select({ top: max(pipelineStages.position) })
      .from(pipelineStages)
      .where(and(eq(pipelineStages.subAccountId, scope.subAccountId), eq(pipelineStages.pipelineId, pipelineId)));
    const [row] = await tx
      .insert(pipelineStages)
      .values({ ...scope, pipelineId, name: value, position: (top ?? -1) + 1 })
      .returning({ id: pipelineStages.id });
    return row!.id;
  });
}

export async function renameStage(tx: UserTx, subAccountId: string, stageId: string, newName: string) {
  const value = name("stage").parse(newName);
  const [stage] = await tx
    .select({ pipelineId: pipelineStages.pipelineId })
    .from(pipelineStages)
    .where(and(eq(pipelineStages.subAccountId, subAccountId), eq(pipelineStages.id, stageId)));
  if (stage) await assertStageNameFree(tx, subAccountId, stage.pipelineId, value, stageId);
  await guarded(async () => {
    const rows = await tx
      .update(pipelineStages)
      .set({ name: value })
      .where(and(eq(pipelineStages.subAccountId, subAccountId), eq(pipelineStages.id, stageId)))
      .returning({ id: pipelineStages.id });
    if (rows.length === 0) throw new UserFacingError(MANAGE_ONLY);
  });
}

/** Puts a pipeline's stages in the given order. The list must contain exactly its stages. */
export async function reorderStages(tx: UserTx, subAccountId: string, pipelineId: string, stageIds: string[]) {
  const ids = z.array(z.uuid()).min(1).parse(stageIds);
  await guarded(async () => {
    const current = await listStages(tx, subAccountId, pipelineId);
    const same = current.length === ids.length && current.every((s) => ids.includes(s.id)) && new Set(ids).size === ids.length;
    if (!same) throw new UserFacingError("The stages changed while you were editing. Refresh and try again.");
    for (const [position, id] of ids.entries()) {
      const rows = await tx
        .update(pipelineStages)
        .set({ position })
        .where(and(eq(pipelineStages.subAccountId, subAccountId), eq(pipelineStages.id, id)))
        .returning({ id: pipelineStages.id });
      if (rows.length === 0) throw new UserFacingError(MANAGE_ONLY);
    }
  });
}

/**
 * Deletes a stage. If it has deals, they are moved to `moveToStageId` (which must be in the
 * same pipeline) first; without one, deleting a stage with deals is refused.
 */
export async function deleteStage(tx: UserTx, subAccountId: string, stageId: string, moveToStageId?: string | null) {
  await guarded(async () => {
    const [stage] = await tx
      .select({ id: pipelineStages.id, pipelineId: pipelineStages.pipelineId })
      .from(pipelineStages)
      .where(and(eq(pipelineStages.subAccountId, subAccountId), eq(pipelineStages.id, stageId)));
    if (!stage) throw new UserFacingError("That stage no longer exists.");
    const siblings = await listStages(tx, subAccountId, stage.pipelineId);
    if (siblings.length <= 1) throw new UserFacingError("A pipeline needs at least one stage.");

    const [{ n: deals } = { n: 0 }] = await tx
      .select({ n: count() })
      .from(opportunities)
      .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.stageId, stageId)));
    if (deals > 0) {
      const target = siblings.find((s) => s.id === moveToStageId && s.id !== stageId);
      if (!target) throw new UserFacingError("Choose a stage to move this stage's deals to.");
      await tx
        .update(opportunities)
        .set({ stageId: target.id })
        .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.stageId, stageId)));
    }
    const rows = await tx
      .delete(pipelineStages)
      .where(and(eq(pipelineStages.subAccountId, subAccountId), eq(pipelineStages.id, stageId)))
      .returning({ id: pipelineStages.id });
    if (rows.length === 0) throw new UserFacingError(MANAGE_ONLY);
  });
}

// ── Deals ───────────────────────────────────────────────────────────────────────────

export const opportunityUpdateInput = z.object({
  title: z.string().trim().min(1, "Give the deal a name").max(200),
  value: z.coerce.number().min(0, "Value can't be negative").max(1e12),
  contactId: z.uuid("Pick a contact"),
  status: z.enum(["open", "won", "lost", "abandoned"]),
  lostReason: z.string().trim().max(500).optional(),
});

export async function updateOpportunity(
  tx: UserTx,
  subAccountId: string,
  opportunityId: string,
  input: z.input<typeof opportunityUpdateInput>,
  custom?: CustomFieldChanges,
) {
  const data = opportunityUpdateInput.parse(input);
  // Reopening it or giving it to another contact mustn't make a second open deal (docs/CONTACTS.md "Duplicate deals").
  const [before] = await tx
    .select({ status: opportunities.status, contactId: opportunities.contactId })
    .from(opportunities)
    .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.id, opportunityId)));
  const rows = await tx
    .update(opportunities)
    .set({
      title: data.title,
      value: data.value.toFixed(2),
      contactId: data.contactId,
      status: data.status,
      lostReason: data.status === "lost" ? data.lostReason || null : null,
      ...(custom
        ? { customFields: sql`(${opportunities.customFields} - ${textArray(custom.clear)}) || ${JSON.stringify(custom.set)}::jsonb` }
        : {}),
    })
    .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.id, opportunityId)))
    .returning({ id: opportunities.id });
  if (rows.length === 0) throw new UserFacingError("That deal no longer exists.");
  if (data.status === "open" && before && (before.status !== "open" || before.contactId !== data.contactId)) {
    await assertOneOpenDeal(tx, subAccountId, [opportunityId]);
  }
}

export async function deleteOpportunity(tx: UserTx, subAccountId: string, opportunityId: string) {
  const rows = await tx
    .delete(opportunities)
    .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.id, opportunityId)))
    .returning({ id: opportunities.id });
  if (rows.length === 0) throw new UserFacingError("That deal no longer exists.");
}
