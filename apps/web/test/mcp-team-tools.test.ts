import { beforeEach, describe, expect, it, vi } from "vitest";

// Teams (the "team" data scope) through the connector, with the core functions replaced: a new team needs a name,
// editing keeps the members unless member_ids is given, and unknown team ids are refused.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const SUB = "33333333-2222-4333-8444-555555555555";
const U1 = "44444444-2222-4333-8444-555555555551";
const U2 = "44444444-2222-4333-8444-555555555552";
const T1 = "66666666-2222-4333-8444-555555555555";
const saves: unknown[] = [];
const deletes: string[] = [];
let teams: { id: string; name: string; members: { userId: string; name: string; email: string | null }[] }[] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listTeams: async () => teams,
    saveTeam: async (_tx: unknown, scope: unknown, input: { id: string | null; name: string; memberIds: string[] }) => {
      saves.push({ scope, input });
      const id = input.id ?? T1;
      teams = [...teams.filter((t) => t.id !== id), { id, name: input.name, members: input.memberIds.map((userId) => ({ userId, name: userId, email: null })) }];
      return id;
    },
    deleteTeam: async (_tx: unknown, _s: string, id: string) => void deletes.push(id),
  };
});

const { teamTools } = await import("../src/lib/mcp/tools-teams");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: U1,
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules: ["contacts"], features: {}, scope: { agencyId: AG, subAccountId: SUB, userId: U1 } }),
  };
  teamTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

beforeEach(() => {
  saves.length = 0;
  deletes.length = 0;
  teams = [];
});

describe("MCP teams", () => {
  it("creates a team with its people and lists it", async () => {
    const t = setup();
    await expect(t("save_team")({ sub_account_id: SUB, member_ids: [U1] })).rejects.toThrow("Give the new team a name.");
    const team = (await t("save_team")({ sub_account_id: SUB, name: "Sales", member_ids: [U1, U2] })) as { id: string; members: unknown[] };
    expect(team.id).toBe(T1);
    expect(team.members).toHaveLength(2);
    expect(saves[0]).toEqual({ scope: { agencyId: AG, subAccountId: SUB }, input: { id: null, name: "Sales", memberIds: [U1, U2] } });
    expect(await t("list_teams")({ sub_account_id: SUB })).toHaveLength(1);
  });

  it("renaming keeps the members; member_ids replaces them; unknown ids are refused", async () => {
    teams = [{ id: T1, name: "Sales", members: [{ userId: U1, name: "A", email: null }] }];
    const t = setup();
    await t("save_team")({ sub_account_id: SUB, team_id: T1, name: "Closers" });
    expect(saves.at(-1)).toMatchObject({ input: { id: T1, name: "Closers", memberIds: [U1] } });
    await t("save_team")({ sub_account_id: SUB, team_id: T1, member_ids: [] });
    expect(saves.at(-1)).toMatchObject({ input: { id: T1, name: "Closers", memberIds: [] } });
    await expect(t("save_team")({ sub_account_id: SUB, team_id: "77777777-2222-4333-8444-555555555555", name: "X" })).rejects.toThrow("No team with that id");
  });

  it("deletes a team", async () => {
    const t = setup();
    expect(await t("delete_team")({ sub_account_id: SUB, team_id: T1 })).toEqual({ ok: true });
    expect(deletes).toEqual([T1]);
  });
});
