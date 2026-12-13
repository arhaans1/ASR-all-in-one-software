import "server-only";
import { addStage, createPipeline, deletePipeline, deleteStage, listLostReasons, listPipelineSummaries, listStages, renamePipeline, renameStage, reorderStages, setPipelineAllowDuplicates, UserFacingError } from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const ADMIN_ONLY = "Only admins can change pipelines.";
const name = z.string().trim().min(1).max(60);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Building pipelines: the Opportunities page's pipeline editor as tools. Admin-only like the app;
 * every change runs as the person (row-level security, and the audit trigger logs it).
 */
export function pipelineTools(tool: ToolFn, ctx: McpCtx) {
  async function admin(subAccountId?: string) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "opportunities", { admin: ADMIN_ONLY });
    return a;
  }

  /** A pipeline with its stages in order, and its board link. */
  async function pipelineOut(tx: UserTx, sub: string, pipelineId: string) {
    const p = (await listPipelineSummaries(tx, sub)).find((x) => x.id === pipelineId);
    if (!p) throw new UserFacingError("That pipeline doesn't exist in this client account.");
    const stages = await listStages(tx, sub, pipelineId);
    return { id: p.id, name: p.name, allowDuplicateDeals: p.allowDuplicateDeals ?? false, openDeals: p.openDeals, stages, url: `${ctx.origin}/s/${sub}/opportunities?pipeline=${p.id}` };
  }

  async function stagePipeline(tx: UserTx, sub: string, stageId: string) {
    for (const p of await listPipelineSummaries(tx, sub)) {
      if ((await listStages(tx, sub, p.id)).some((s) => s.id === stageId)) return p.id;
    }
    throw new UserFacingError("That stage doesn't exist in this client account.");
  }

  tool(
    "list_lost_reasons",
    "The reasons this account has given for lost deals, most used first (the same reason typed differently counts once). Pass one as lost_reason to update_opportunity to keep reasons consistent.",
    { ...subArg, limit: z.number().int().min(1).max(50).default(20) },
    async ({ sub_account_id, limit }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "opportunities");
      return { reasons: await ctx.as((tx) => listLostReasons(tx, a.scope.subAccountId, limit)) };
    },
    { readOnly: true },
  );

  tool(
    "create_pipeline",
    "Create a deal pipeline with its stages in order (default stages if none are given). Idempotent: if a pipeline with this name already exists it is returned unchanged (created: false). Returns the pipeline id, stage ids and board link.",
    {
      ...subArg,
      name,
      stages: z.array(name).min(1).max(20).optional().describe("Stage names in order, e.g. [\"New lead\", \"Call booked\", \"Won\"]"),
      allow_duplicate_deals: z.boolean().optional().describe("Let a contact have several open deals in this pipeline. Default false: one open deal per contact"),
    },
    async ({ sub_account_id, name: pipelineName, stages, allow_duplicate_deals }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const existing = (await listPipelineSummaries(tx, sub)).find((p) => same(p.name, pipelineName));
        if (existing) return { created: false, ...(await pipelineOut(tx, sub, existing.id)) };
        const id = await createPipeline(tx, a.scope, { name: pipelineName, stages, allowDuplicateDeals: allow_duplicate_deals });
        return { created: true, ...(await pipelineOut(tx, sub, id)) };
      });
    },
  );

  tool(
    "rename_pipeline",
    "Rename a pipeline.",
    { ...subArg, pipeline_id: z.uuid(), name },
    async ({ sub_account_id, pipeline_id, name: newName }) => {
      const a = await admin(sub_account_id);
      return ctx.as(async (tx) => {
        await renamePipeline(tx, a.scope.subAccountId, pipeline_id, newName);
        return pipelineOut(tx, a.scope.subAccountId, pipeline_id);
      });
    },
  );

  tool(
    "set_pipeline_duplicate_deals",
    "Turn \"Allow duplicate deals\" on or off for a pipeline. Off (the default): a contact has at most one open deal in it. create_opportunity then refuses and names that deal (use update_opportunity), and the Create deal automation step updates it instead of adding another. Won and lost deals don't count. Deals already there are left as they are.",
    { ...subArg, pipeline_id: z.uuid(), allow: z.boolean().describe("true lets a contact have several open deals in this pipeline") },
    async ({ sub_account_id, pipeline_id, allow }) => {
      const a = await admin(sub_account_id);
      return ctx.as(async (tx) => {
        await setPipelineAllowDuplicates(tx, a.scope.subAccountId, pipeline_id, allow);
        return pipelineOut(tx, a.scope.subAccountId, pipeline_id);
      });
    },
  );

  tool(
    "delete_pipeline",
    "Delete a pipeline that has no deals (move or delete them first). The last pipeline can't be deleted.",
    { ...subArg, pipeline_id: z.uuid() },
    async ({ sub_account_id, pipeline_id }) => {
      const a = await admin(sub_account_id);
      await ctx.as((tx) => deletePipeline(tx, a.scope.subAccountId, pipeline_id));
      return { ok: true, deletedPipelineId: pipeline_id };
    },
    { destructive: true },
  );

  tool(
    "add_pipeline_stage",
    "Add a stage to a pipeline, at the end or at a 1-based position. Idempotent: if the pipeline already has a stage with this name, that stage is used (created: false) and moved to the position if one is given. Returns the stage id and the pipeline's stages.",
    { ...subArg, pipeline_id: z.uuid(), name, position: z.number().int().min(1).optional().describe("1 = first stage; omit to add at the end") },
    async ({ sub_account_id, pipeline_id, name: stageName, position }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const before = await pipelineOut(tx, sub, pipeline_id);
        const found = before.stages.find((s) => same(s.name, stageName));
        const stageId = found?.id ?? (await addStage(tx, a.scope, pipeline_id, stageName));
        if (position !== undefined) {
          const ids = (await listStages(tx, sub, pipeline_id)).map((s) => s.id).filter((id) => id !== stageId);
          ids.splice(Math.min(position - 1, ids.length), 0, stageId);
          await reorderStages(tx, sub, pipeline_id, ids);
        }
        return { created: !found, stageId, pipeline: await pipelineOut(tx, sub, pipeline_id) };
      });
    },
  );

  tool(
    "rename_pipeline_stage",
    "Rename a pipeline stage (names are unique within a pipeline, ignoring case).",
    { ...subArg, stage_id: z.uuid(), name },
    async ({ sub_account_id, stage_id, name: newName }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const pipelineId = await stagePipeline(tx, sub, stage_id);
        await renameStage(tx, sub, stage_id, newName);
        return { stageId: stage_id, pipeline: await pipelineOut(tx, sub, pipelineId) };
      });
    },
  );

  tool(
    "reorder_pipeline_stages",
    "Put a pipeline's stages in this order. Pass every stage id of the pipeline exactly once (list_pipelines shows them).",
    { ...subArg, pipeline_id: z.uuid(), stage_ids: z.array(z.uuid()).min(1).max(50) },
    async ({ sub_account_id, pipeline_id, stage_ids }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const current = (await pipelineOut(tx, sub, pipeline_id)).stages.map((s) => s.id);
        const complete = current.length === stage_ids.length && new Set(stage_ids).size === stage_ids.length && current.every((id) => stage_ids.includes(id));
        if (!complete) throw new UserFacingError(`Pass every stage of this pipeline exactly once (it has ${current.length}; list_pipelines shows their ids).`);
        await reorderStages(tx, sub, pipeline_id, stage_ids);
        return pipelineOut(tx, sub, pipeline_id);
      });
    },
  );

  tool(
    "delete_pipeline_stage",
    "Delete a pipeline stage. If it has deals, pass move_deals_to_stage_id (another stage in the same pipeline) and they move there first. A pipeline keeps at least one stage.",
    { ...subArg, stage_id: z.uuid(), move_deals_to_stage_id: z.uuid().optional() },
    async ({ sub_account_id, stage_id, move_deals_to_stage_id }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const pipelineId = await stagePipeline(tx, sub, stage_id);
        await deleteStage(tx, sub, stage_id, move_deals_to_stage_id ?? null);
        return { ok: true, deletedStageId: stage_id, pipeline: await pipelineOut(tx, sub, pipelineId) };
      });
    },
    { destructive: true },
  );
}
