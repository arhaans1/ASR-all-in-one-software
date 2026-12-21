import { beforeEach, describe, expect, it, vi } from "vitest";

// Community growth Track A over MCP, with the core functions replaced: each tool passes the person's scope (in the
// community's portal) and maps its arguments, and reads need the Community module.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const CH = "22222222-2222-4333-8444-555555555555";
const EV = "33333333-2222-4333-8444-555555555555";
const M1 = "44444444-2222-4333-8444-555555555551";
const calls: { name: string; args: unknown[] }[] = [];
const rec =
  (name: string, result: unknown = { ok: true }) =>
  async (...args: unknown[]) => {
    calls.push({ name, args });
    return result;
  };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    setPortalScope: async () => {},
    getEngagementSettings: async () => ({ effortOnlyMode: true, winsChannelId: CH, effortOnlyNotice: "Effort counts." }),
    effortOnlyConflicts: async () => [],
    setEngagementSettings: rec("setEngagementSettings", { effortOnlyMode: true, winsChannelId: null, effortOnlyNotice: null }),
    saveChannelPointsRule: rec("saveChannelPointsRule", []),
    deleteChannelPointsRule: rec("deleteChannelPointsRule", []),
    saveCustomPointAction: rec("saveCustomPointAction"),
    awardCustomPointAction: rec("awardCustomPointAction", 3),
    saveLevelStep: rec("saveLevelStep"),
    markEventAttendance: rec("markEventAttendance", { added: 1, already: 0 }),
    unmarkEventAttendance: rec("unmarkEventAttendance", { removed: 1 }),
  };
});

const { communityGrowthTools } = await import("../src/lib/mcp/tools-community-growth");

let modules = ["community"];
function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "user", modules, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  communityGrowthTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);
const scope = { agencyId: "a", subAccountId: SUB, userId: "u", portalId: SUB };

beforeEach(() => {
  calls.length = 0;
  modules = ["community"];
});

describe("MCP community growth (Track A)", () => {
  it("reads and sets effort-only mode", async () => {
    expect(await setup()("get_community_effort_only")({})).toMatchObject({ effortOnlyMode: true, winsChannelId: CH, effortOnlyNotice: "Effort counts.", blockingSteps: [] });
    await setup()("set_community_effort_only")({ effort_only_mode: true, wins_channel_id: null });
    expect(called("setEngagementSettings")[0]!.args.slice(1)).toEqual([scope, { effortOnlyMode: true, winsChannelId: null, effortOnlyNotice: undefined }]);
  });

  it("maps channel points, custom actions and level steps", async () => {
    await setup()("set_community_channel_points")({ channel_id: CH, points: 0, counts_as_checkin: true });
    expect(called("saveChannelPointsRule")[0]!.args[2]).toEqual({ channelId: CH, points: 0, dailyCap: undefined, enabled: undefined, countsAsCheckin: true });
    await setup()("create_community_point_action")({ label: "Shared a win", points: 3, is_effort_only: true });
    expect(called("saveCustomPointAction")[0]!.args[2]).toMatchObject({ label: "Shared a win", points: 3, isEffortOnly: true });
    expect(await setup()("award_community_point_action")({ contact_id: M1, action_key: "shared_a_win", note: "Nice" })).toEqual({ points: 3 });
    expect(called("awardCustomPointAction")[0]!.args[2]).toEqual({ contactId: M1, actionKey: "shared_a_win", note: "Nice" });
    await setup()("create_community_level_step")({ level: 12, kind: "checkin_streak", days: 7 });
    expect(called("saveLevelStep")[0]!.args[2]).toMatchObject({ level: 12, kind: "checkin_streak", days: 7 });
  });

  it("marks and unmarks attendance for a date", async () => {
    const at = "2026-12-20T10:00:00.000Z";
    expect(await setup()("mark_event_attendance")({ event_id: EV, occurs_at: at, contact_ids: [M1], note: "On Zoom" })).toEqual({ added: 1, already: 0 });
    expect(called("markEventAttendance")[0]!.args[2]).toEqual({ eventId: EV, occursAt: at, contactIds: [M1], note: "On Zoom" });
    await setup()("unmark_event_attendance")({ event_id: EV, occurs_at: at, contact_ids: [M1] });
    expect(called("unmarkEventAttendance")[0]!.args[2]).toEqual({ eventId: EV, occursAt: at, contactIds: [M1] });
  });

  it("needs the Community module", async () => {
    modules = [];
    await expect(setup()("list_community_channel_points")({})).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});
