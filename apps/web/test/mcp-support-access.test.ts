import { beforeEach, describe, expect, it, vi } from "vitest";

// The agency's Support access page and My profile as MCP tools, with the core functions replaced: members of the agency
// only, the grant's fields passed through, and fields left out of a profile change kept.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const OTHER = "22222222-2222-4333-8444-555555555555";
const STAFF = "44444444-2222-4333-8444-555555555559";
const U1 = "44444444-2222-4333-8444-555555555551";
const calls: { name: string; args: unknown[] }[] = [];
let profile = { fullName: "Asha", email: "a@example.test", phone: "+91 98765 43210", timeZone: "Asia/Kolkata" };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getAgencyAccess: async (_tx: unknown, _u: string, id: string) => (id === AG ? { role: "owner" } : null),
    listSupportGrants: async () => [
      { id: "g1", kind: "grant", status: "active", platform_user_id: STAFF, platform_user_name: "Ravi (ASR)", sub_account_name: null, reason: "Checkout bug", granted_by_name: "Asha", expires_at: "2026-12-14T00:00:00Z", created_at: "2026-12-13T00:00:00Z" },
    ],
    listPlatformStaff: async () => [{ user_id: STAFF, name: "Ravi (ASR)", email: "r@asr.test", role: "support" }],
    grantSupport: async (_tx: unknown, a: string, i: unknown) => (calls.push({ name: "grantSupport", args: [a, i] }), "g2"),
    extendSupportGrant: async (_tx: unknown, ...a: unknown[]) => void calls.push({ name: "extendSupportGrant", args: a }),
    revokeSupportGrant: async (_tx: unknown, ...a: unknown[]) => void calls.push({ name: "revokeSupportGrant", args: a }),
    getMyProfileDetails: async () => profile,
    saveMyProfile: async (_tx: unknown, u: string, i: typeof profile) => {
      calls.push({ name: "saveMyProfile", args: [u, i] });
      profile = { ...profile, ...i };
    },
  };
});

const { supportAccessTools } = await import("../src/lib/mcp/tools-support-access");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: U1, origin: "https://crm.example.test", as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}) };
  supportAccessTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  profile = { fullName: "Asha", email: "a@example.test", phone: "+91 98765 43210", timeZone: "Asia/Kolkata" };
});

describe("support access tools", () => {
  it("lists grants and the ASR staff who can be given access", async () => {
    const r = (await setup()("list_support_access")({ agency_id: AG })) as { grants: { staffName: string; status: string }[]; staff: { userId: string }[] };
    expect(r.grants[0]).toMatchObject({ staffName: "Ravi (ASR)", status: "active" });
    expect(r.staff[0]!.userId).toBe(STAFF);
  });

  it("refuses agencies the person isn't in", async () => {
    const t = setup();
    await expect(t("grant_support_access")({ agency_id: OTHER, staff_user_id: STAFF, hours: 24 })).rejects.toThrow(/not a member/);
    await expect(t("revoke_support_access")({ agency_id: OTHER, grant_id: "g1" })).rejects.toThrow(/not a member/);
    expect(calls).toHaveLength(0);
  });

  it("grants, extends and revokes", async () => {
    const t = setup();
    const g = (await t("grant_support_access")({ agency_id: AG, staff_user_id: STAFF, hours: 72, reason: "Payments" })) as { grantId: string };
    expect(g.grantId).toBe("g2");
    expect(called("grantSupport")[0]!.args).toEqual([AG, { platformUserId: STAFF, subAccountId: null, hours: 72, reason: "Payments" }]);
    await t("extend_support_access")({ agency_id: AG, grant_id: "g2", hours: 24 });
    expect(called("extendSupportGrant")[0]!.args).toEqual(["g2", 24]);
    await t("revoke_support_access")({ agency_id: AG, grant_id: "g2" });
    expect(called("revokeSupportGrant")[0]!.args).toEqual(["g2"]);
  });
});

describe("my profile tools", () => {
  it("changes only the fields given", async () => {
    const r = (await setup()("update_my_profile")({ time_zone: "Europe/London" })) as typeof profile;
    expect(called("saveMyProfile")[0]!.args).toEqual([U1, { fullName: "Asha", phone: "+91 98765 43210", timeZone: "Europe/London" }]);
    expect(r.timeZone).toBe("Europe/London");
  });
});
