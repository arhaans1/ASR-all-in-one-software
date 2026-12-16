import { beforeEach, describe, expect, it, vi } from "vitest";

// Client plans and feature gating through the connector, with the core functions replaced: members only, plans,
// accounts and templates of this agency only, and a plan edit keeps what isn't passed.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const OTHER = "22222222-2222-4333-8444-555555555555";
const P1 = "33333333-2222-4333-8444-555555555555";
const SUB = "44444444-2222-4333-8444-555555555555";
const T1 = "55555555-2222-4333-8444-555555555555";
const REQ = "66666666-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
let plans = [{ id: P1, name: "Growth", price: 4999, currency: "INR", interval: "month", accounts: 2, snapshot_id: null as string | null, features: { social: "locked" } as Record<string, string> }];
let owner = false;
let subs = [{ id: SUB, name: "Smile Dental", planId: null as string | null, features: {} as Record<string, string> }];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    isPlatformOwner: async () => owner,
    agencyEntitlements: async (_tx: unknown, id: string) => [{ key: "social", label: "Social planner", planState: "enabled", override: id === AG ? "locked" : null, state: "locked" }],
    setAgencyFeature: async (_tx: unknown, ...a: unknown[]) => void calls.push({ name: "setAgencyFeature", args: a }),
    getAgencyAccess: async (_tx: unknown, _u: string, id: string) => (id === AG ? { role: "owner" } : null),
    listClientPlans: async () => plans,
    listSubAccountPlans: async () => subs,
    listSnapshots: async () => [{ id: T1 }],
    saveClientPlan: async (_tx: unknown, a: string, id: string | null, input: { name: string; price: number; interval: string }) => {
      calls.push({ name: "saveClientPlan", args: [a, id, input] });
      plans = plans.map((p) => (p.id === id ? { ...p, ...input } : p));
      return id ?? P1;
    },
    deleteClientPlan: async (_tx: unknown, id: string) => void calls.push({ name: "deleteClientPlan", args: [id] }),
    setPlanFeature: async (_tx: unknown, id: string, f: string, s: string | null) => {
      calls.push({ name: "setPlanFeature", args: [id, f, s] });
      plans = plans.map((p) => (p.id === id ? { ...p, features: { ...p.features, [f]: s! } } : p));
    },
    setPlanSnapshot: async (_tx: unknown, id: string, t: string | null) => void calls.push({ name: "setPlanSnapshot", args: [id, t] }),
    setSubAccountPlan: async (_tx: unknown, id: string, p: string | null) => {
      calls.push({ name: "setSubAccountPlan", args: [id, p] });
      subs = subs.map((s) => (s.id === id ? { ...s, planId: p } : s));
    },
    setSubAccountFeature: async (_tx: unknown, id: string, f: string, s: string | null) => void calls.push({ name: "setSubAccountFeature", args: [id, f, s] }),
    listUpgradeRequests: async () => [{ id: REQ, sub_account_id: SUB, sub_account_name: "Smile Dental", feature_key: "social", feature_label: "Social planner", requested_by_name: "Asha", created_at: "2026-12-01" }],
    listOnboardings: async () => ({
      attention: [{ id: "o1", source: "checkout", status: "duplicate", owner_email: "a@example.test", owner_name: "Asha", note: "Email already has an account", sub_account_id: null, sub_account_name: null, plan_name: "Growth", invitation_id: null, invitation_accepted: false, created_at: "2026-12-01" }],
      recent: [{ id: "o2", source: "manual", status: "created", owner_email: "r@example.test", owner_name: "Ravi", note: null, sub_account_id: SUB, sub_account_name: "Smile Dental", plan_name: null, invitation_id: "i1", invitation_accepted: true, created_at: "2026-12-02" }],
    }),
    resolveOnboarding: async (_tx: unknown, id: string) => void calls.push({ name: "resolveOnboarding", args: [id] }),
    resolveUpgradeRequest: async (_tx: unknown, id: string) => void calls.push({ name: "resolveUpgradeRequest", args: [id] }),
    listAgencySuperadminKeys: async () => [{ key: "funnels.custom_code", enabled: false }],
    setAgencySuperadminKey: async (_tx: unknown, ...a: unknown[]) => void calls.push({ name: "setAgencySuperadminKey", args: a }),
    requestUpgrade: async (_tx: unknown, ...a: unknown[]) => (calls.push({ name: "requestUpgrade", args: a }), REQ),
  };
});

const { planTools } = await import("../src/lib/mcp/tools-plans");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: "u", origin: "https://crm.example.test", as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}), account: async () => ({ features: { social: "locked", courses: "enabled" }, scope: { agencyId: AG, subAccountId: SUB, userId: "u" } }) };
  planTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  plans = [{ id: P1, name: "Growth", price: 4999, currency: "INR", interval: "month", accounts: 2, snapshot_id: null, features: { social: "locked" } }];
  subs = [{ id: SUB, name: "Smile Dental", planId: null, features: {} }];
});

describe("MCP client plans", () => {
  it("lists plans, accounts and the feature list for members only", async () => {
    const out = (await setup()("list_client_plans")({ agency_id: AG })) as { plans: unknown[]; accounts: unknown[]; features: { key: string }[] };
    expect(out.plans[0]).toMatchObject({ id: P1, price: 4999, features: { social: "locked" } });
    expect(out.accounts[0]).toEqual({ id: SUB, name: "Smile Dental", planId: null, overrides: {} });
    expect(out.features.map((f) => f.key)).toContain("social");
    await expect(setup()("list_client_plans")({ agency_id: OTHER })).rejects.toThrow(/not a member/);
  });

  it("changes a plan's price and keeps its name and interval; a new plan needs a name", async () => {
    expect(await setup()("save_client_plan")({ agency_id: AG, plan_id: P1, price: 5999 })).toMatchObject({ price: 5999, name: "Growth" });
    expect(called("saveClientPlan")[0]!.args).toEqual([AG, P1, { name: "Growth", price: 5999, currency: "INR", interval: "month" }]);
    await expect(setup()("save_client_plan")({ agency_id: AG, price: 10 })).rejects.toThrow(/needs a name/);
  });

  it("sets plan features and its template, refusing other agencies' templates", async () => {
    expect(await setup()("set_plan_feature")({ agency_id: AG, plan_id: P1, feature: "social", state: "enabled" })).toMatchObject({ features: { social: "enabled" } });
    await setup()("set_plan_template")({ agency_id: AG, plan_id: P1, template_id: T1 });
    expect(called("setPlanSnapshot")[0]!.args).toEqual([P1, T1]);
    await expect(setup()("set_plan_template")({ agency_id: AG, plan_id: P1, template_id: REQ })).rejects.toThrow(/No template/);
    await expect(setup()("delete_client_plan")({ agency_id: AG, plan_id: REQ })).rejects.toThrow(/No client plan/);
  });

  it("puts an account on a plan and overrides a feature", async () => {
    expect(await setup()("set_client_plan")({ agency_id: AG, sub_account_id: SUB, plan_id: P1 })).toMatchObject({ planId: P1 });
    await setup()("set_client_feature")({ agency_id: AG, sub_account_id: SUB, feature: "courses", state: null });
    expect(called("setSubAccountFeature")[0]!.args).toEqual([SUB, "courses", null]);
    await expect(setup()("set_client_plan")({ agency_id: AG, sub_account_id: REQ, plan_id: null })).rejects.toThrow(/isn't in this agency/);
  });

  it("lists and resolves upgrade requests", async () => {
    expect(await setup()("list_upgrade_requests")({ agency_id: AG })).toEqual([{ id: REQ, subAccountId: SUB, account: "Smile Dental", feature: "social", featureLabel: "Social planner", requestedBy: "Asha", at: "2026-12-01" }]);
    await setup()("resolve_upgrade_request")({ agency_id: AG, request_id: REQ });
    expect(called("resolveUpgradeRequest")[0]!.args).toEqual([REQ]);
    await expect(setup()("resolve_upgrade_request")({ agency_id: AG, request_id: P1 })).rejects.toThrow(/No open upgrade request/);
  });

  it("lists onboardings and dismisses only ones needing attention", async () => {
    const out = (await setup()("list_client_onboardings")({ agency_id: AG })) as { needsAttention: unknown[]; recent: unknown[] };
    expect(out.needsAttention[0]).toMatchObject({ id: "o1", status: "duplicate", account: null, invitationAccepted: null });
    expect(out.recent[0]).toMatchObject({ account: { id: SUB, name: "Smile Dental" }, invitationAccepted: true });
    await setup()("dismiss_client_onboarding")({ agency_id: AG, onboarding_id: "o1" });
    expect(called("resolveOnboarding")[0]!.args).toEqual(["o1"]);
    await expect(setup()("dismiss_client_onboarding")({ agency_id: AG, onboarding_id: "o2" })).rejects.toThrow(/needing attention/);
  });

  it("shows an agency's entitlements to its members or the owner, and lets only the owner change them", async () => {
    owner = false;
    const t = setup();
    expect(await t("get_agency_entitlements")({ agency_id: AG })).toEqual([{ key: "social", label: "Social planner", planState: "enabled", override: "locked", state: "locked" }]);
    await expect(t("get_agency_entitlements")({ agency_id: OTHER })).rejects.toThrow(/not a member/);
    await expect(t("set_agency_entitlement")({ agency_id: AG, feature: "social", state: "locked" })).rejects.toThrow(/Only the platform owner/);
    expect(called("setAgencyFeature")).toHaveLength(0);
    owner = true;
    expect(await t("get_agency_entitlements")({ agency_id: OTHER })).toHaveLength(1);
    expect(await t("set_agency_entitlement")({ agency_id: OTHER, feature: "social", state: null })).toMatchObject({ key: "social" });
    expect(called("setAgencyFeature")[0]!.args).toEqual([OTHER, "social", null]);
    owner = false;
  });

  it("asks the agency for a locked feature only", async () => {
    const t = setup();
    expect(await t("request_upgrade")({ sub_account_id: SUB, feature: "social" })).toEqual({ requestId: REQ, feature: "social" });
    expect(calls.find((c) => c.name === "requestUpgrade")!.args).toEqual([SUB, "social"]);
    await expect(t("request_upgrade")({ sub_account_id: SUB, feature: "courses" })).rejects.toThrow(/already included/);
  });

  it("shows an agency's super-admin-only permissions with labels, and only the owner switches them", async () => {
    const t = setup();
    expect(await t("list_agency_superadmin_keys")({ agency_id: AG })).toEqual({ keys: [{ key: "funnels.custom_code", enabled: false, label: "Custom code on pages (head/body scripts)" }] });
    await expect(t("list_agency_superadmin_keys")({ agency_id: OTHER })).rejects.toThrow();
    await expect(t("set_agency_superadmin_key")({ agency_id: AG, key: "funnels.custom_code", on: true })).rejects.toThrow(/platform owner/);
    owner = true;
    await t("set_agency_superadmin_key")({ agency_id: OTHER, key: "funnels.custom_code", on: true });
    expect(calls.find((c) => c.name === "setAgencySuperadminKey")!.args).toEqual([OTHER, "funnels.custom_code", true]);
    owner = false;
  });
});
