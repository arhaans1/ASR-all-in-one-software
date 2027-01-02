import "server-only";
import {
  agencyReport,
  archiveSubAccount,
  createClientAccount,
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
  teamPhones,
  aiLeadCheckAgencies,
  setAiLeadCheckAgency,
} from "@asr/core";
import { z } from "zod";
import { phoneOut } from "./team-phone";
import { addToTeam } from "./add-to-team";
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
    "Create a client account (sub-account) under an agency, like the app's \"New client account\" dialog, in one call. Needs 'Create client accounts' at the agency; plan limits apply. " +
      "management: managed (default; managed by the agency: funnel type, onboarding, project and the agency's fixed Library folders) or self (self-managed by the client: none of those, just the Library with their own folders, and no chat with the agency: they use support tickets). " +
      "kind: client (default, a client business) or internal (the agency's own workspace: no project). " +
      "funnel_type: one of the agency's types (list_agency_funnel_types; the old project_template values VSL, Webinar and CAM still work); a managed client account without one gets the agency's first type. " +
      "A managed client account gets its project launched from the funnel type straight away (\"<Type> Funnel\", in Onboarding, with its tasks, managed by you); " +
      "the funnel type and project are skipped when the account has no Projects module. " +
      "onboarding_lock: locked keeps the client on the Onboarding tab, Team Chat and the Library until onboarding is complete (managed client accounts). " +
      "owner_email and owner_phone, always both, (and owner_name) put the owner on the account as Account owner straight away, with nothing to accept, and email them about signing in (owner in the result; its link is only there when their account couldn't be made and they have to accept an invitation). " +
      "plan_id puts the account on one of the agency's client plans (list_client_plans), template_id starts it from a template (list_templates).",
    {
      agency_id: z.uuid(),
      name: z.string().min(2).max(100),
      timezone: z.string().default("Asia/Kolkata"),
      management: z.enum(["managed", "self"]).default("managed"),
      kind: z.enum(["client", "internal"]).default("client"),
      funnel_type: z.string().min(2).max(64).describe("A funnel type key from list_agency_funnel_types (built-in keys like vsl_call, or the agency's own agency_… keys)").optional(),
      project_template: z.enum(["VSL", "Webinar", "CAM"]).optional().describe("Deprecated: use funnel_type."),
      onboarding_lock: z.enum(["open", "locked"]).default("open"),
      owner_email: z.email().optional(),
      owner_phone: z.string().max(40).describe("The owner's WhatsApp phone number, with country code (e.g. +919876543210; without one it's read as Indian). A new account can sign in with a WhatsApp code sent to it").optional(),
      owner_name: z.string().max(100).optional(),
      plan_id: z.uuid().optional(),
      template_id: z.uuid().optional(),
    },
    async ({ agency_id, name, timezone, management, kind, funnel_type, project_template, onboarding_lock, owner_email, owner_phone, owner_name, plan_id, template_id }) => {
      const access = await agency(agency_id);
      const r = await ctx.as((tx) =>
        createClientAccount(tx, { agencyId: agency_id, userId: ctx.userId }, {
          name,
          kind,
          timezone,
          management,
          onboardingLock: onboarding_lock,
          planId: plan_id ?? null,
          snapshotId: template_id ?? null,
          ownerEmail: owner_email ?? null,
          ownerPhone: owner_phone ?? null,
          ownerName: owner_name,
          funnelType: funnel_type ?? project_template ?? null,
        }),
      );
      if (r.status !== "created" || !r.subAccountId) throw new UserFacingError("The account couldn't be created (see list_client_onboardings).");
      const owner =
        r.token && owner_email
          ? await addToTeam(ctx, { token: r.token, email: owner_email, phone: owner_phone ?? "", name: owner_name, agency: access.agency, accountName: name.trim(), addedBy: access.agency.name })
          : null;
      return {
        id: r.subAccountId,
        url: `${ctx.origin}/s/${r.subAccountId}`,
        management,
        kind,
        funnel_type: r.funnelType,
        project: r.projectId ? { id: r.projectId, url: `${ctx.origin}/s/${r.subAccountId}/dashboard/project?project=${r.projectId}` } : null,
        owner,
      };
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
      "or who manages it (management: managed = by the agency, self = self-managed by the client, which also closes its chat with the agency until it's managed again). Needs 'Edit client accounts' at the agency (agency owners always have it); " +
      "the account's own people with settings permission there can change only its name and time zone. Switching to self turns the agency's fixed Library folders into ordinary folders " +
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

  tool("list_agency_team", "The agency's team (owners and staff), and whether each has a phone number saved (set_agency_member_phone).", { agency_id: z.uuid() }, async ({ agency_id }) => {
    await agency(agency_id);
    const [team, phones] = await ctx.as(async (tx) => [await listAgencyTeam(tx, agency_id), await teamPhones(tx, agency_id)] as const);
    return team.map((m) => ({ ...m, ...phoneOut(phones.get(m.userId)) }));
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

  tool(
    "get_ai_lead_check_agencies",
    "Super admin only: which agencies may use the AI answer check on forms (agency_ids). Each agency then picks its subaccounts (get_ai_lead_check_accounts).",
    {},
    async () => {
      if (!(await ctx.as((tx) => isPlatformAdmin(tx)))) throw new UserFacingError("Only super admins can see which agencies have the AI answer check.");
      return { agency_ids: [...(await ctx.as((tx) => aiLeadCheckAgencies(tx)))] };
    },
    { readOnly: true },
  );

  tool(
    "set_agency_ai_lead_check",
    "Super admin only: turn the AI answer check on forms on or off for an agency. On: the agency picks which subaccounts use it (set_ai_lead_check_accounts). Off: off in all its subaccounts, so their forms let every lead through and booking pages behind them open up. It only ever runs on the agency's or subaccount's own AI key.",
    { agency_id: z.uuid(), on: z.boolean() },
    async ({ agency_id, on }) => {
      if (!(await ctx.as((tx) => isPlatformAdmin(tx)))) throw new UserFacingError("Only super admins can turn the AI answer check on or off for an agency.");
      await ctx.as((tx) => setAiLeadCheckAgency(tx, agency_id, on));
      return { agency_id, on: (await ctx.as((tx) => aiLeadCheckAgencies(tx))).has(agency_id) };
    },
  );
}
