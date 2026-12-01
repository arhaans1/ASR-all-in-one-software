import "server-only";
import { agencyReport, createSubAccount, getAgencyAccess, getWorkspaces, isPlatformAdmin, listAgencyTeam, listAllAgencies, listSubAccounts, MODULES, reportDays, UserFacingError, visibleModules } from "@asr/core";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

/** Workspaces, client accounts, agency and super-admin tools. */
export function workspaceTools(tool: ToolFn, ctx: McpCtx) {
  const agency = async (agencyId: string) => {
    const access = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId));
    if (!access) throw new UserFacingError("You're not a member of that agency.");
    return access;
  };

  tool(
    "list_workspaces",
    "Start here. The agencies and client accounts (sub-accounts) you can work in, with your role. Pass a client account's id as sub_account_id to the other tools.",
    {},
    async () => {
      const [ws, superAdmin] = await ctx.as(async (tx) => [await getWorkspaces(tx, ctx.userId), await isPlatformAdmin(tx)] as const);
      const subs = ctx.fixedSubAccountId ? ws.subAccounts.filter((s) => s.id === ctx.fixedSubAccountId) : ws.subAccounts;
      return {
        you: { superAdmin },
        agencies: ctx.fixedSubAccountId ? [] : ws.agencies.map((a) => ({ id: a.id, name: a.name, role: a.role })),
        clientAccounts: subs.map((s) => ({ id: s.id, name: s.name, agency: s.agencyName, agencyId: s.agencyId })),
      };
    },
    { readOnly: true },
  );

  tool(
    "get_workspace",
    "Your access in one client account: role and which modules (contacts, opportunities, conversations…) you can use.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      return {
        id: a.subAccount.id,
        name: a.subAccount.name,
        timezone: a.subAccount.timezone,
        agency: a.agency.name,
        role: a.level,
        modules: visibleModules(a.level, a.modules).map((m) => m.key),
        allModules: MODULES.filter((m) => m.available).map((m) => ({ key: m.key, label: m.label })),
      };
    },
    { readOnly: true },
  );

  if (ctx.fixedSubAccountId) return; // old single-account keys stop here

  tool("list_agency_clients", "An agency's client accounts (agency members only).", { agency_id: z.uuid() }, async ({ agency_id }) => {
    await agency(agency_id);
    return ctx.as((tx) => listSubAccounts(tx, agency_id));
  }, { readOnly: true });

  tool(
    "create_client_account",
    "Create a client account (sub-account) under an agency. Agency members only; plan limits apply.",
    { agency_id: z.uuid(), name: z.string().min(2).max(100), timezone: z.string().default("Asia/Kolkata") },
    async ({ agency_id, name, timezone }) => {
      await agency(agency_id);
      const id = await ctx.as((tx) => createSubAccount(tx, { agencyId: agency_id, name, timezone }));
      return { id, url: `${ctx.origin}/s/${id}` };
    },
  );

  tool("list_agency_team", "The agency's team (owners and staff).", { agency_id: z.uuid() }, async ({ agency_id }) => {
    await agency(agency_id);
    return ctx.as((tx) => listAgencyTeam(tx, agency_id));
  }, { readOnly: true });

  tool(
    "get_agency_report",
    "Every client account of an agency with its leads, deals, bookings, payments and messages over 7, 30 or 90 days.",
    { agency_id: z.uuid(), days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30) },
    async ({ agency_id, days }) => {
      await agency(agency_id);
      return ctx.as((tx) => agencyReport(tx, agency_id, reportDays(days)));
    },
    { readOnly: true },
  );

  tool("list_all_agencies", "Super admin only: every agency on the platform with its size.", {}, async () => {
    const admin = await ctx.as((tx) => isPlatformAdmin(tx));
    if (!admin) throw new UserFacingError("Only super admins can list every agency.");
    return ctx.as((tx) => listAllAgencies(tx));
  }, { readOnly: true });
}
