import "server-only";
import {
  agencyReport,
  archiveSubAccount,
  setFunnelTypeIfAllowed,
  createSubAccount,
  getAccountBusiness,
  getAgencyAccess,
  getAgencyBillingPause,
  getWorkspaces,
  isPlatformAdmin,
  platformAgencyId,
  setPlatformAgency,
  listAgencyTeam,
  listAllAgencies,
  listArchivedSubAccounts,
  listSubAccounts,
  MODULES,
  reportDays,
  restoreSubAccount,
  setAccountBusiness,
  updateSubAccount,
  UserFacingError,
  visibleModules,
} from "@asr/core";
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
    "Your access in one client account: role and which modules (contacts, opportunities, conversations…) you can use, " +
      "and the business phone and address from Settings → Account ({{location.phone}} / {{location.address}} in messages, documents and pages).",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      const business = await ctx.as((tx) => getAccountBusiness(tx, a.subAccount.id));
      return {
        id: a.subAccount.id,
        name: a.subAccount.name,
        timezone: a.subAccount.timezone,
        businessPhone: business.phone,
        businessAddress: business.address,
        management: a.subAccount.management,
        agency: a.agency.name,
        role: a.level,
        modules: visibleModules(a.level, a.modules).map((m) => m.key),
        allModules: MODULES.filter((m) => m.available).map((m) => ({ key: m.key, label: m.label })),
        // The agency's plan payment to ASR failed: this account is closed until the agency owner pays (Plan & usage).
        ...(a.agencyBilling.paused ? { paused: "The agency's plan payment failed. This account is paused until the agency owner pays from Plan & usage." } : {}),
      };
    },
    { readOnly: true },
  );

  tool(
    "update_business_details",
    "Set the client account's business phone and address (Settings → Account), used by the merge fields {{location.phone}} and " +
      "{{location.address}} in emails, WhatsApp messages, snippets, documents, automations, broadcasts and published pages. " +
      "Needs settings permission in the account. Fields you leave out stay as they are; an empty string clears one.",
    { ...subArg, business_phone: z.string().max(40).optional(), business_address: z.string().max(500).optional() },
    async ({ sub_account_id, business_phone, business_address }) => {
      const a = await ctx.account(sub_account_id);
      const saved = await ctx.as(async (tx) => {
        const now = await getAccountBusiness(tx, a.subAccount.id);
        return setAccountBusiness(tx, a.subAccount.id, { phone: business_phone ?? now.phone ?? "", address: business_address ?? now.address ?? "" });
      });
      return { id: a.subAccount.id, businessPhone: saved.phone, businessAddress: saved.address };
    },
  );

  if (ctx.fixedSubAccountId) return; // old single-account keys stop here

  tool("list_agency_clients", "An agency's client accounts (agency members only).", { agency_id: z.uuid() }, async ({ agency_id }) => {
    await agency(agency_id);
    const [clients, pause] = await ctx.as(async (tx) => [await listSubAccounts(tx, agency_id), await getAgencyBillingPause(tx, agency_id)] as const);
    if (!pause) return clients;
    // A failed payment to ASR paused every client account until it's paid (the pay link reaches owners only).
    return { billingPaused: { since: pause.pausedAt, payUrl: pause.payUrl, payFrom: `${ctx.origin}/agency/${agency_id}/usage` }, clients };
  }, { readOnly: true });

  tool(
    "create_client_account",
    "Create a client account (sub-account) under an agency. Agency members only; plan limits apply. " +
      "funnel_type sets the client's funnel: one of the agency's types (list_agency_funnel_types; the old project_template values VSL, Webinar and CAM still work). " +
      "No project is started: launch it later with launch_project. " +
      "The funnel type is skipped (funnel_type null) when the account has no Projects module. " +
      "management: managed (default; managed by the agency: funnel type, onboarding, project tracker and the agency's fixed Library folders) " +
      "or self (self-managed by the client: none of those, no funnel type, just the Library with their own folders).",
    {
      agency_id: z.uuid(),
      name: z.string().min(2).max(100),
      timezone: z.string().default("Asia/Kolkata"),
      management: z.enum(["managed", "self"]).default("managed"),
      funnel_type: z.string().min(2).max(64).describe("A funnel type key from list_agency_funnel_types (built-in keys like vsl_call, or the agency's own agency_… keys)").optional(),
      project_template: z.enum(["VSL", "Webinar", "CAM"]).optional().describe("Deprecated: use funnel_type."),
    },
    async ({ agency_id, name, timezone, management, funnel_type, project_template }) => {
      await agency(agency_id);
      const { id, funnelType } = await ctx.as(async (tx) => {
        const id = await createSubAccount(tx, { agencyId: agency_id, name, timezone, management });
        const funnelType = management === "managed" ? await setFunnelTypeIfAllowed(tx, id, funnel_type ?? project_template) : null;
        return { id, funnelType };
      });
      return { id, url: `${ctx.origin}/s/${id}`, management, funnel_type: funnelType };
    },
  );

  /** A live client account of this agency (agency scope only: old single-account keys never reach these tools). */
  const clientOf = async (agencyId: string, subAccountId: string) => {
    const sub = (await ctx.as((tx) => listSubAccounts(tx, agencyId))).find((s) => s.id === subAccountId);
    if (!sub) throw new UserFacingError("That client account isn't in this agency (or it was deleted).");
    return sub;
  };

  tool(
    "update_client_account",
    "Rename a client account, change its time zone (IANA name, e.g. Asia/Kolkata), its kind (client = a client business, internal = the agency's own workspace) " +
      "or who manages it (management: managed = by the agency, self = self-managed by the client). Name and time zone need settings permission in the account; " +
      "the kind and management need 'Create client accounts' at the agency. Switching to self turns the agency's fixed Library folders into ordinary folders " +
      "(nothing is deleted) and hides onboarding and the project tracker; switching back adds the fixed folders again. Fields you leave out stay as they are.",
    {
      agency_id: z.uuid(),
      sub_account_id: z.uuid(),
      name: z.string().min(2).max(100).optional(),
      timezone: z.string().min(1).max(64).optional(),
      kind: z.enum(["client", "internal"]).optional(),
      management: z.enum(["managed", "self"]).optional(),
    },
    async ({ agency_id, sub_account_id, name, timezone, kind, management }) => {
      await agency(agency_id);
      const sub = await clientOf(agency_id, sub_account_id);
      await ctx.as((tx) => updateSubAccount(tx, sub.id, { name: name ?? sub.name, timezone: timezone ?? sub.timezone, kind, management }));
      const after = await clientOf(agency_id, sub_account_id);
      return { id: after.id, name: after.name, timezone: after.timezone, kind: after.kind, management: after.management };
    },
  );

  tool(
    "delete_client_account",
    "Delete (archive) a client account: nobody can open it, its pages, forms and booking links stop and nothing more is sent. It can be restored for 7 days " +
      "(restore_client_account), then it's removed for good. Needs 'Delete client accounts' at the agency. Pass the account's exact name as confirm_name. " +
      "Always ask the user before calling this. An internal workspace that sells client plans can't be deleted.",
    { agency_id: z.uuid(), sub_account_id: z.uuid(), confirm_name: z.string().min(1).max(100) },
    async ({ agency_id, sub_account_id, confirm_name }) => {
      await agency(agency_id);
      await clientOf(agency_id, sub_account_id);
      await ctx.as((tx) => archiveSubAccount(tx, sub_account_id, confirm_name));
      const archived = (await ctx.as((tx) => listArchivedSubAccounts(tx, agency_id))).find((a) => a.id === sub_account_id);
      return { archived: true, id: sub_account_id, restorableUntil: archived?.purgeAt ?? null };
    },
    { destructive: true },
  );

  tool(
    "list_deleted_client_accounts",
    "Client accounts of an agency that were deleted (archived) and can still be restored, with the date each is removed for good.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await agency(agency_id);
      return ctx.as((tx) => listArchivedSubAccounts(tx, agency_id));
    },
    { readOnly: true },
  );

  tool(
    "restore_client_account",
    "Bring back a deleted (archived) client account within 7 days of deleting it. Needs 'Delete client accounts' at the agency; plan limits apply.",
    { agency_id: z.uuid(), sub_account_id: z.uuid() },
    async ({ agency_id, sub_account_id }) => {
      await agency(agency_id);
      await ctx.as((tx) => restoreSubAccount(tx, agency_id, sub_account_id));
      return { restored: true, id: sub_account_id, url: `${ctx.origin}/s/${sub_account_id}` };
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

  tool("list_all_agencies", "Super admin only: every agency on the platform with its size, and billingPaused when a failed payment to ASR has paused it.", {}, async () => {
    const admin = await ctx.as((tx) => isPlatformAdmin(tx));
    if (!admin) throw new UserFacingError("Only super admins can list every agency.");
    // billingPaused: ASR's billing paused the agency for a failed renewal (its client accounts are closed until it pays).
    const [agencies, platformId] = await ctx.as(async (tx) => [await listAllAgencies(tx), await platformAgencyId(tx)] as const);
    return agencies.map(({ billingPausedAt, ...a }) => ({ ...a, platformAgency: a.id === platformId, billingPaused: billingPausedAt !== null, billingPausedAt }));
  }, { readOnly: true });

  tool(
    "set_platform_agency",
    "Super admin only: mark (on true) or unmark (on false) the platform's own agency (ASR Media Pro). Its sign-in emails always look like ASR Media Pro's, from noreply@asrmediapro.com with links on the platform, even with its own app domain. Marking one unmarks any other.",
    { agency_id: z.uuid(), on: z.boolean().default(true) },
    async ({ agency_id, on }) => {
      const admin = await ctx.as((tx) => isPlatformAdmin(tx));
      if (!admin) throw new UserFacingError("Only super admins can mark the platform's agency.");
      await ctx.as((tx) => setPlatformAgency(tx, agency_id, on));
      return { agencyId: agency_id, platformAgency: (await ctx.as((tx) => platformAgencyId(tx))) === agency_id };
    },
  );
}
