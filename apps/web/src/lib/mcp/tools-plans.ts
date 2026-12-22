import "server-only";
import {
  agencyEntitlements,
  deleteClientPlan,
  FEATURE_STATES,
  FEATURES,
  getAgencyAccess,
  isPlatformOwner,
  PERMISSIONS,
  listClientPlans,
  listAgencySuperadminKeys,
  listOnboardings,
  listSnapshots,
  listSubAccountPlans,
  listUpgradeRequests,
  resolveOnboarding,
  resolveUpgradeRequest,
  saveClientPlan,
  setAgencyFeature,
  setAgencySuperadminKey,
  setPlanFeature,
  setPlanSnapshot,
  setPlanStorageLimit,
  setClientStorageLimit,
  storageLimitBytes,
  agencyStorage,
  setSubAccountFeature,
  setSubAccountPlan,
  requestUpgrade,
  UserFacingError,
} from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

const FEATURE_KEYS = FEATURES.map((f) => f.key) as [string, ...string[]];
const state = z.enum(["enabled", "locked", "hidden"]).nullable().describe("enabled, locked (shown with an upgrade prompt, nothing runs), hidden, or null to follow the plan / default");

/**
 * Client plans and feature gating (Agency → Features; docs/HIERARCHY.md "Phase 3: plans and feature gating"): the agency's own plans
 * for its client accounts, which features each switches on, locks or hides, which plan each account is on, per-account
 * overrides and clients' upgrade requests. As the person under RLS; the app.* functions check the agency permissions.
 */
export function planTools(tool: ToolFn, ctx: McpCtx) {
  const agency = async (agencyId: string) => {
    if (!(await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId)))) throw new UserFacingError("You're not a member of that agency.");
  };
  const plan = async (agencyId: string, planId: string) => {
    await agency(agencyId);
    const p = (await ctx.as((tx) => listClientPlans(tx, agencyId))).find((x) => x.id === planId);
    if (!p) throw new UserFacingError("No client plan with that id in this agency (list_client_plans shows them).");
    return p;
  };
  const account = async (agencyId: string, subAccountId: string) => {
    await agency(agencyId);
    const s = (await ctx.as((tx) => listSubAccountPlans(tx, agencyId))).find((x) => x.id === subAccountId);
    if (!s) throw new UserFacingError("That client account isn't in this agency.");
    return s;
  };
  const shapePlan = (p: Awaited<ReturnType<typeof listClientPlans>>[number]) => ({
    id: p.id,
    name: p.name,
    price: p.price,
    currency: p.currency,
    interval: p.interval,
    accounts: p.accounts,
    templateId: p.snapshot_id,
    storageLimitGb: p.storageLimitBytes === null ? null : p.storageLimitBytes / 1024 ** 3,
    features: p.features,
  });

  tool(
    "list_client_plans",
    "The agency's client plans (price in whole rupees, interval, accounts on it, the template new accounts on it get, and each feature's state), every client account's plan and own overrides, and the feature list. A feature not listed on a plan uses its default.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await agency(agency_id);
      const [plans, accounts] = await Promise.all([ctx.as((tx) => listClientPlans(tx, agency_id)), ctx.as((tx) => listSubAccountPlans(tx, agency_id))]);
      return {
        plans: plans.map(shapePlan),
        accounts: accounts.map((a) => ({ id: a.id, name: a.name, planId: a.planId, overrides: a.features })),
        features: FEATURES.map((f) => ({ key: f.key, label: f.label, default: f.defaultState })),
        states: FEATURE_STATES,
        url: `${ctx.origin}/agency/${agency_id}/features`,
      };
    },
    { readOnly: true },
  );

  tool(
    "save_client_plan",
    "Add a client plan, or change one with plan_id: name, price in whole rupees interval (month, year or one_time) and storage_limit_gb, the most each client account on it can store (null: no limit; an account's own limit from set_client_storage_limit wins). Features are set with set_plan_feature.",
    {
      agency_id: z.uuid(),
      plan_id: z.uuid().optional(),
      name: z.string().min(1).max(60).optional(),
      price: z.number().int().min(0).max(100_000_000).optional(),
      interval: z.enum(["month", "year", "one_time"]).optional(),
      storage_limit_gb: z.number().min(0.1).max(1_000_000).nullable().optional(),
    },
    async ({ agency_id, plan_id, name, price, interval, storage_limit_gb }) => {
      const before = plan_id ? await plan(agency_id, plan_id) : (await agency(agency_id), null);
      if (!before && !name) throw new UserFacingError("A new plan needs a name.");
      const id = await ctx.as(async (tx) => {
        const saved = await saveClientPlan(tx, agency_id, plan_id ?? null, {
          name: name ?? before!.name,
          price: price ?? before?.price ?? 0,
          currency: "INR",
          interval: (interval ?? before?.interval ?? "month") as "month" | "year" | "one_time",
        });
        if (storage_limit_gb !== undefined) await setPlanStorageLimit(tx, saved, storageLimitBytes(storage_limit_gb));
        return saved;
      });
      return shapePlan(await plan(agency_id, id));
    },
  );

  tool(
    "get_agency_storage",
    "How much each of the agency's client accounts stores (Library files and contacts' files; archived Library files are listed apart and don't count), the agency's total, and each account's storage limit in GB: its own, else its plan's, else none.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await agency(agency_id);
      const rows = await ctx.as((tx) => agencyStorage(tx, agency_id));
      const toGb = (b: number | null) => (b === null ? null : b / 1024 ** 3);
      return {
        totalBytes: rows.reduce((a, r) => a + r.libraryBytes + r.contactBytes, 0),
        accounts: rows.map((r) => ({ id: r.subAccountId, name: r.name, usedBytes: r.libraryBytes + r.contactBytes, libraryBytes: r.libraryBytes, archivedLibraryBytes: r.archivedBytes, contactFileBytes: r.contactBytes, files: r.files, ownLimitGb: toGb(r.ownLimit), planLimitGb: toGb(r.planLimit), plan: r.planName, limitGb: toGb(r.ownLimit ?? r.planLimit) })),
        url: `${ctx.origin}/agency/${agency_id}/usage`,
      };
    },
    { readOnly: true },
  );

  tool(
    "set_client_storage_limit",
    "Set the most a client account can store, in GB (Library and contacts' files together); null removes its own limit, so its plan's applies, else none. New files past the limit are refused; nothing already stored is touched.",
    { agency_id: z.uuid(), sub_account_id: z.uuid(), limit_gb: z.number().min(0.1).max(1_000_000).nullable() },
    async ({ agency_id, sub_account_id, limit_gb }) => {
      await account(agency_id, sub_account_id);
      await ctx.as((tx) => setClientStorageLimit(tx, sub_account_id, storageLimitBytes(limit_gb)));
      const r = (await ctx.as((tx) => agencyStorage(tx, agency_id))).find((x) => x.subAccountId === sub_account_id);
      return { id: sub_account_id, limitGb: limit_gb, usedBytes: r ? r.libraryBytes + r.contactBytes : null };
    },
  );

  tool(
    "delete_client_plan",
    "Delete a client plan. Ask the user first.",
    { agency_id: z.uuid(), plan_id: z.uuid() },
    async ({ agency_id, plan_id }) => {
      const p = await plan(agency_id, plan_id);
      await ctx.as((tx) => deleteClientPlan(tx, plan_id));
      return { ok: true, name: p.name };
    },
    { destructive: true },
  );

  tool(
    "set_plan_feature",
    "Set what a client plan does with one feature (feature keys from list_client_plans). A client account can never be above the agency's own entitlement.",
    { agency_id: z.uuid(), plan_id: z.uuid(), feature: z.enum(FEATURE_KEYS), state },
    async ({ agency_id, plan_id, feature, state: s }) => {
      await plan(agency_id, plan_id);
      await ctx.as((tx) => setPlanFeature(tx, plan_id, feature, s));
      return shapePlan(await plan(agency_id, plan_id));
    },
  );

  tool(
    "set_plan_template",
    "Pick the template (list_templates) that new client accounts on this plan are set up from, or null for none.",
    { agency_id: z.uuid(), plan_id: z.uuid(), template_id: z.uuid().nullable() },
    async ({ agency_id, plan_id, template_id }) => {
      await plan(agency_id, plan_id);
      if (template_id && !(await ctx.as((tx) => listSnapshots(tx, agency_id))).some((t) => t.id === template_id)) {
        throw new UserFacingError("No template with that id in this agency (list_templates shows them).");
      }
      await ctx.as((tx) => setPlanSnapshot(tx, plan_id, template_id));
      return shapePlan(await plan(agency_id, plan_id));
    },
  );

  tool(
    "set_client_plan",
    "Put a client account on a client plan (plan_id), or on no plan (null): its features follow the plan from then on.",
    { agency_id: z.uuid(), sub_account_id: z.uuid(), plan_id: z.uuid().nullable() },
    async ({ agency_id, sub_account_id, plan_id }) => {
      await account(agency_id, sub_account_id);
      if (plan_id) await plan(agency_id, plan_id);
      await ctx.as((tx) => setSubAccountPlan(tx, sub_account_id, plan_id));
      const now = await account(agency_id, sub_account_id);
      return { id: now.id, name: now.name, planId: now.planId, overrides: now.features };
    },
  );

  tool(
    "set_client_feature",
    "Override one feature for one client account, whatever its plan says (null removes the override).",
    { agency_id: z.uuid(), sub_account_id: z.uuid(), feature: z.enum(FEATURE_KEYS), state },
    async ({ agency_id, sub_account_id, feature, state: s }) => {
      await account(agency_id, sub_account_id);
      await ctx.as((tx) => setSubAccountFeature(tx, sub_account_id, feature, s));
      const now = await account(agency_id, sub_account_id);
      return { id: now.id, name: now.name, planId: now.planId, overrides: now.features };
    },
  );

  tool(
    "get_agency_entitlements",
    "What an agency may use (Agency → Features, the top table): each feature's state from the agency's ASR plan, the platform owner's override and the result. Client plans and accounts can't go above it.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      if (!(await ctx.as((tx) => isPlatformOwner(tx)))) await agency(agency_id);
      return ctx.as((tx) => agencyEntitlements(tx, agency_id));
    },
    { readOnly: true },
  );

  tool(
    "set_agency_entitlement",
    "Platform owner only: override what one agency may use for one feature, whatever its ASR plan says (null goes back to the plan). Locking or hiding it also applies to every client account of that agency.",
    { agency_id: z.uuid(), feature: z.enum(FEATURE_KEYS), state },
    async ({ agency_id, feature, state: s }) => {
      if (!(await ctx.as((tx) => isPlatformOwner(tx)))) throw new UserFacingError("Only the platform owner can change an agency's entitlements.");
      await ctx.as((tx) => setAgencyFeature(tx, agency_id, feature, s));
      return (await ctx.as((tx) => agencyEntitlements(tx, agency_id))).find((e) => e.key === feature);
    },
  );

  const superadminKeys = async (agencyId: string) => {
    const keys = await ctx.as((tx) => listAgencySuperadminKeys(tx, agencyId));
    return keys.map((k) => ({ ...k, label: PERMISSIONS.find((p) => p.key === k.key)?.label ?? k.key }));
  };
  const SUPERADMIN_KEYS = PERMISSIONS.filter((p) => p.superadminOnly).map((p) => p.key) as [string, ...string[]];

  tool(
    "list_agency_superadmin_keys",
    "Agency → Roles › Super-admin-only permissions: the permission keys only the platform owner can switch on for an agency (unofficial WhatsApp, custom code, custom domains, Log in as, write tokens and so on), and whether each is on. Until one is on, the agency's roles can't include it. Members, or the platform owner for any agency.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      if (!(await ctx.as((tx) => isPlatformOwner(tx)))) await agency(agency_id);
      return { keys: await superadminKeys(agency_id) };
    },
    { readOnly: true },
  );

  tool(
    "set_agency_superadmin_key",
    "Platform owner only: switch one super-admin-only permission on or off for an agency (list_agency_superadmin_keys). On lets the agency's roles include it.",
    { agency_id: z.uuid(), key: z.enum(SUPERADMIN_KEYS), on: z.boolean() },
    async ({ agency_id, key, on }) => {
      if (!(await ctx.as((tx) => isPlatformOwner(tx)))) throw new UserFacingError("Only the platform owner can change super-admin-only permissions.");
      await ctx.as((tx) => setAgencySuperadminKey(tx, agency_id, key, on));
      return (await superadminKeys(agency_id)).find((k) => k.key === key);
    },
  );

  tool(
    "request_upgrade",
    "A locked feature's upgrade prompt › Ask for an upgrade: tells the agency this client account wants a feature its plan doesn't include (it shows in their list_upgrade_requests). Anyone on the account's team.",
    { sub_account_id: z.uuid().optional().describe("Client account id (from list_workspaces)"), feature: z.enum(FEATURE_KEYS) },
    async ({ sub_account_id, feature }) => {
      const a = await ctx.account(sub_account_id);
      if (a.features?.[feature] !== "locked") throw new UserFacingError("That feature is already included in this client account's plan.");
      const id = await ctx.as((tx) => requestUpgrade(tx, a.scope.subAccountId, feature));
      return { requestId: id, feature };
    },
  );

  tool(
    "list_upgrade_requests",
    "Open upgrade requests: a client asked for a locked feature from its upgrade prompt.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await agency(agency_id);
      return (await ctx.as((tx) => listUpgradeRequests(tx, agency_id))).map((r) => ({
        id: r.id,
        subAccountId: r.sub_account_id,
        account: r.sub_account_name,
        feature: r.feature_key,
        featureLabel: r.feature_label,
        requestedBy: r.requested_by_name,
        at: r.created_at,
      }));
    },
    { readOnly: true },
  );

  tool(
    "resolve_upgrade_request",
    "Mark an upgrade request handled (it leaves the list). Changing the plan or feature is a separate step (set_client_plan, set_client_feature).",
    { agency_id: z.uuid(), request_id: z.uuid() },
    async ({ agency_id, request_id }) => {
      await agency(agency_id);
      if (!(await ctx.as((tx) => listUpgradeRequests(tx, agency_id))).some((r) => r.id === request_id)) throw new UserFacingError("No open upgrade request with that id.");
      await ctx.as((tx) => resolveUpgradeRequest(tx, request_id));
      return { ok: true };
    },
  );

  tool(
    "list_client_onboardings",
    "New client accounts from onboarding (by hand, from a template, or bought at checkout): the recent ones, and the ones that need attention (a duplicate or a failed setup not yet dismissed), with whether the owner accepted their invitation.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await agency(agency_id);
      const { attention, recent } = await ctx.as((tx) => listOnboardings(tx, agency_id));
      const shape = (r: (typeof recent)[number]) => ({
        id: r.id,
        source: r.source,
        status: r.status,
        owner: { name: r.owner_name, email: r.owner_email },
        note: r.note,
        account: r.sub_account_id ? { id: r.sub_account_id, name: r.sub_account_name } : null,
        plan: r.plan_name,
        invitationAccepted: r.invitation_id ? r.invitation_accepted : null,
        at: r.created_at,
      });
      return { needsAttention: attention.map(shape), recent: recent.map(shape) };
    },
    { readOnly: true },
  );

  tool(
    "dismiss_client_onboarding",
    "Dismiss a duplicate or failed onboarding from the attention list once it's been dealt with.",
    { agency_id: z.uuid(), onboarding_id: z.uuid() },
    async ({ agency_id, onboarding_id }) => {
      await agency(agency_id);
      if (!(await ctx.as((tx) => listOnboardings(tx, agency_id))).attention.some((r) => r.id === onboarding_id)) {
        throw new UserFacingError("No onboarding needing attention with that id (list_client_onboardings shows them).");
      }
      await ctx.as((tx) => resolveOnboarding(tx, onboarding_id));
      return { ok: true };
    },
  );
}
