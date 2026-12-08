import "server-only";
import {
  archiveAgencyFunnelType,
  createAgencyFunnelType,
  FUNNEL_KIND_KEYS,
  funnelTypeTaskCount,
  getAgencyAccess,
  getAgencyFunnelType,
  listAgencyFunnelTypes,
  reorderAgencyFunnelTypes,
  updateAgencyFunnelType,
  UserFacingError,
  type AgencyFunnelType,
} from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

/** Funnel types and their task templates per agency (Client delivery, docs/ONBOARDING-REVAMP.md §9). Agency scope only. */
export function funnelTypeTools(tool: ToolFn, ctx: McpCtx) {
  if (ctx.fixedSubAccountId) return; // old single-account keys have no agency scope

  const member = async (agencyId: string) => {
    const access = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId));
    if (!access) throw new UserFacingError("You aren't in that agency.");
  };
  const summary = (t: AgencyFunnelType) => ({ key: t.key, name: t.name, projectName: t.projectName, builderType: t.builderType, taskCount: funnelTypeTaskCount(t), archived: t.archived });
  const full = (t: AgencyFunnelType) => ({
    ...summary(t),
    phases: t.template.map((p) => ({ name: p.name, due_after: p.dueAfter ?? null, due_days: p.dueDays ?? null, tasks: p.tasks.map((x) => ({ name: x.name, owner: x.owner, is_approval: Boolean(x.isApproval), task_key: x.taskKey ?? null })) })),
  });
  const settingsUrl = (agencyId: string) => `${ctx.origin}/agency/${agencyId}/client-delivery`;
  const builder = z.enum(FUNNEL_KIND_KEYS as [string, ...string[]]);

  tool(
    "list_agency_funnel_types",
    "An agency's funnel types: what its client accounts can pick (New client account, set_funnel_type, launch_project) and the project each launches. " +
      "customised false means the agency still uses the built-in list (the first change copies it).",
    { agency_id: z.uuid(), include_archived: z.boolean().default(false) },
    async ({ agency_id, include_archived }) => {
      await member(agency_id);
      const { customised, types } = await ctx.as((tx) => listAgencyFunnelTypes(tx, agency_id, { includeArchived: include_archived }));
      return { customised, types: types.map(summary), settingsUrl: settingsUrl(agency_id) };
    },
    { readOnly: true },
  );

  tool(
    "get_agency_funnel_type",
    "One of an agency's funnel types with its task template: the phases and tasks a launched project gets after the shared Client Onboarding phase. " +
      "A phase is due due_days after onboarding is complete (due_after onboarding) or after the client's approval task (approval).",
    { agency_id: z.uuid(), key: z.string().min(2).max(64) },
    async ({ agency_id, key }) => {
      await member(agency_id);
      const t = await ctx.as((tx) => getAgencyFunnelType(tx, agency_id, key, { includeArchived: true }));
      if (!t) throw new UserFacingError("Funnel type not found.");
      return full(t);
    },
    { readOnly: true },
  );

  tool(
    "create_agency_funnel_type",
    "Add a funnel type to an agency (agency owners and admins). It gets an agency_<name> key. copy_from starts its template from another type's; " +
      "otherwise it's empty (set phases with update_agency_funnel_type). builder_type: the funnel builder's type for creating its funnel, if any.",
    { agency_id: z.uuid(), name: z.string().min(1).max(80), project_name: z.string().min(1).max(120).optional().describe("Defaults to \"<name> Funnel\""), builder_type: builder.optional(), copy_from: z.string().max(64).optional() },
    async ({ agency_id, name, project_name, builder_type, copy_from }) => {
      await member(agency_id);
      const t = await ctx.as((tx) => createAgencyFunnelType(tx, agency_id, { name, projectName: project_name, builderType: builder_type, copyFrom: copy_from }));
      return full(t);
    },
  );

  const phase = z.object({
    name: z.string().min(1).max(120),
    due_after: z.enum(["onboarding", "approval"]).nullable().optional(),
    due_days: z.number().int().min(0).max(365).nullable().optional(),
    tasks: z
      .array(
        z.object({
          name: z.string().min(1).max(300),
          owner: z.enum(["team", "client"]),
          is_approval: z.boolean().optional(),
          task_key: z.string().max(60).nullable().optional().describe("Keep the key a task already has (some features look tasks up by it)"),
        }),
      )
      .max(100),
  });

  tool(
    "update_agency_funnel_type",
    "Rename an agency's funnel type, change its project name or builder type, or replace its task template (phases, in order). Agency owners and admins. " +
      "Fields left out stay as they are. Projects already launched keep their tasks; set_funnel_type with project_id rebuilds one from the new template.",
    {
      agency_id: z.uuid(),
      key: z.string().min(2).max(64),
      name: z.string().min(1).max(80).optional(),
      project_name: z.string().min(1).max(120).optional(),
      builder_type: builder.nullable().optional(),
      phases: z.array(phase).max(30).optional(),
    },
    async ({ agency_id, key, name, project_name, builder_type, phases }) => {
      await member(agency_id);
      const template = phases?.map((p) => ({
        name: p.name,
        ...(p.due_after ? { dueAfter: p.due_after } : {}),
        ...(p.due_days !== null && p.due_days !== undefined ? { dueDays: p.due_days } : {}),
        tasks: p.tasks.map((x) => ({ name: x.name, owner: x.owner, ...(x.is_approval ? { isApproval: true } : {}), ...(x.task_key ? { taskKey: x.task_key } : {}) })),
      }));
      const t = await ctx.as((tx) => updateAgencyFunnelType(tx, agency_id, key, { name, projectName: project_name, builderType: builder_type, template }));
      return full(t);
    },
  );

  tool(
    "archive_agency_funnel_type",
    "Archive an agency's funnel type so new accounts can't pick it (accounts and projects already on it keep it), or bring it back with archived false. " +
      "Funnel types are never deleted. At least one stays live.",
    { agency_id: z.uuid(), key: z.string().min(2).max(64), archived: z.boolean().default(true) },
    async ({ agency_id, key, archived }) => {
      await member(agency_id);
      await ctx.as((tx) => archiveAgencyFunnelType(tx, agency_id, key, archived));
      return { key, archived };
    },
  );

  tool(
    "reorder_agency_funnel_types",
    "Put an agency's funnel types in this order (as the pickers list them). Types not listed keep their place after these.",
    { agency_id: z.uuid(), keys: z.array(z.string().min(2).max(64)).min(1).max(50) },
    async ({ agency_id, keys }) => {
      await member(agency_id);
      await ctx.as((tx) => reorderAgencyFunnelTypes(tx, agency_id, keys));
      const { types } = await ctx.as((tx) => listAgencyFunnelTypes(tx, agency_id, { includeArchived: true }));
      return { types: types.map(summary) };
    },
  );
}
