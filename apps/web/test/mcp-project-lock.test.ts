import { beforeEach, describe, expect, it, vi } from "vitest";

// MCP get_project follows the app: the client's own people see the project from the start, whatever onboarding still
// needs. Only the account's onboarding lock (docs/ONBOARDING-REVAMP.md "Onboarding lock") leaves them the onboarding steps.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const PROJECT = "22222222-2222-4333-8444-555555555555";
const task = (id: string, name: string, o: { owner: "client" | "team"; isOnboarding?: boolean; done?: boolean }) => ({
  id, name, owner: o.owner, isOnboarding: o.isOnboarding ?? false, isApproval: false, done: o.done ?? false, position: 0, taskKey: null, completedAt: null, dueDate: null, assigneeId: null,
});
let onboardingDone = false;
const writes: string[] = [];
const project = () => ({
  id: PROJECT,
  name: "VSL Call Booking Funnel",
  phases: [
    { id: "p1", name: "Client Onboarding", position: 0, tasks: [task("t1", "Logo", { owner: "client", isOnboarding: true, done: onboardingDone })] },
    { id: "p2", name: "Copy & Script", position: 1, tasks: [task("t2", "Write the VSL script", { owner: "team" })] },
  ],
  notes: "Team only",
});

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getProject: async () => project(),
    listProjects: async () => [{ id: PROJECT, name: "VSL Call Booking Funnel", status: "onboarding", progress: { percent: 10, currentPhase: "Copy & Script" } }],
    setProjectStatus: async () => void writes.push("status"),
    applyBoardOp: async () => (writes.push("board"), "t9"),
    saveProjectNotes: async () => void writes.push("notes"),
    launchProject: async () => (writes.push("launch"), PROJECT),
    createProject: async () => (writes.push("create"), PROJECT),
    changeFunnelType: async () => (writes.push("funnel"), "vsl_call"),
    launchProjectIfNone: async () => null,
    applyIntakeToCamInputs: async () => (writes.push("cam"), { filled: [], kept: [] }),
  };
});

const { projectTools } = await import("../src/lib/mcp/tools-projects");

function setup(access: { level: string; modules: string[]; agencyMember: boolean; onboardingLocked?: boolean }) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ ...access, subAccount: { id: SUB, kind: "client" }, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  projectTools(tool, ctx as never);
  const run = (name: string) => (args: Record<string, unknown>) => tools.get(name)!(args) as Promise<Record<string, unknown>>;
  return Object.assign(run("get_project"), { run });
}

const OWNER = { level: "admin", modules: ["onboarding", "projects"], agencyMember: false };
const HELD = { ...OWNER, modules: ["onboarding"], onboardingLocked: true };
const TEAM = { level: "agency_owner", modules: ["projects"], agencyMember: true };
const WRITE_TOOLS: [string, Record<string, unknown>][] = [
  ["set_project_status", { project_id: PROJECT, status: "launched" }],
  ["edit_project_board", { project_id: PROJECT, change: { op: "tick", taskId: "t2", done: true } }],
  ["save_project_notes", { project_id: PROJECT, notes: "x", links: "" }],
  ["launch_project", {}],
  ["create_project", { name: "Mine", status: "onboarding" }],
  ["set_funnel_type", { funnel_type: "vsl_call" }],
  ["use_intake_for_cam_inputs", {}],
];

describe("MCP get_project and the onboarding lock", () => {
  beforeEach(() => {
    onboardingDone = false;
    writes.length = 0;
  });

  it("refuses every project write to the client's own owner, before and after onboarding; the team still writes", async () => {
    for (const done of [false, true]) {
      onboardingDone = done;
      const client = setup(OWNER);
      for (const [name, args] of WRITE_TOOLS) await expect(client.run(name)(args)).rejects.toThrow("Only your agency's team can change the project.");
    }
    expect(writes).toEqual([]);
    const team = setup(TEAM);
    for (const [name, args] of WRITE_TOOLS) await team.run(name)(args);
    expect(writes).toEqual(["status", "board", "notes", "launch", "create", "funnel", "cam"]);
  });

  it("list_projects gives a client held by the onboarding lock the same answer as get_project (no stage, phase or dates)", async () => {
    const locked = (await setup(HELD).run("list_projects")({})) as unknown as Record<string, unknown>[];
    expect(locked).toEqual([{ id: PROJECT, name: "VSL Call Booking Funnel", locked: true, message: expect.any(String), url: expect.stringContaining("/dashboard/onboarding") }]);
    const team = (await setup(TEAM).run("list_projects")({})) as unknown as Record<string, unknown>[];
    expect(team[0]).toHaveProperty("progress");
    // Not held: open while onboarding is still missing something.
    const open = (await setup(OWNER).run("list_projects")({})) as unknown as Record<string, unknown>[];
    expect(open[0]).toHaveProperty("progress");
  });

  it("gives the client only the onboarding steps while the account's onboarding lock holds them", async () => {
    const out = await setup(HELD)({ project_id: PROJECT });
    expect(out.locked).toBe(true);
    expect(out.onboarding).toEqual([{ id: "t1", name: "Logo", done: false }]);
    expect(out).not.toHaveProperty("phases");
    expect(out).not.toHaveProperty("notes");
  });

  it("gives the whole board to the team and, before onboarding is done, to the client", async () => {
    const team = await setup(TEAM)({ project_id: PROJECT });
    expect(team).toHaveProperty("phases");
    expect(team.notes).toBe("Team only");
    const client = await setup({ level: "user", modules: ["onboarding"], agencyMember: false })({ project_id: PROJECT });
    expect(client).toHaveProperty("phases");
    expect(client.locked).toBeUndefined();
    expect(client.notes).toBeNull(); // team notes stay with the team
  });
});
