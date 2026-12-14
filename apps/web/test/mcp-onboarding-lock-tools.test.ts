import { beforeEach, describe, expect, it, vi } from "vitest";

// Onboarding lock through the connector (docs/ONBOARDING-REVAMP.md "Onboarding lock"), with the core functions
// replaced: the account is checked first, the database decides who may change it, and the state comes back.
vi.mock("server-only", () => ({}));
const SUB = "55555555-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
let lock: "open" | "locked" = "open";
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getOnboardingLock: async (_tx: unknown, sub: string) => (sub === SUB ? { lock, completedAt: null, lockable: true } : null),
    setOnboardingLock: async (_tx: unknown, sub: string, to: "open" | "locked") => (calls.push(["set", sub, to]), void (lock = to)),
  };
});

const { onboardingLockTools } = await import("../src/lib/mcp/tools-onboarding-lock");

function setup(account: (sub?: string) => Promise<unknown> = async (sub) => ({ scope: { subAccountId: sub ?? SUB } })) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: "u", origin: "https://crm.example.test", as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}), account };
  onboardingLockTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

beforeEach(() => {
  calls.length = 0;
  lock = "open";
});

describe("MCP onboarding lock", () => {
  it("reads the setting", async () => {
    expect(await setup()("get_onboarding_lock")({ sub_account_id: SUB })).toEqual({
      lock: "open",
      lockable: true,
      lockedForClient: false,
      onboardingCompletedAt: null,
      url: `https://crm.example.test/s/${SUB}/dashboard/onboarding`,
    });
  });

  it("locks and unlocks, in the account the person can open", async () => {
    expect(await setup()("set_onboarding_lock")({ sub_account_id: SUB, lock: "locked" })).toMatchObject({ lock: "locked", lockedForClient: true });
    expect(await setup()("set_onboarding_lock")({ sub_account_id: SUB, lock: "open" })).toMatchObject({ lock: "open", lockedForClient: false });
    expect(calls).toEqual([["set", SUB, "locked"], ["set", SUB, "open"]]);
    const refused = setup(async () => {
      throw new Error("You don't have access to that client account.");
    });
    await expect(refused("set_onboarding_lock")({ sub_account_id: SUB, lock: "locked" })).rejects.toThrow(/don't have access/);
    expect(calls).toHaveLength(2);
  });
});
