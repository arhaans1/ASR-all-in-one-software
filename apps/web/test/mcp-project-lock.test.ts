import { beforeEach, describe, expect, it, vi } from "vitest";

// MCP get_project follows the Project overview's lock (docs/ONBOARDING-REVAMP.md §2): the client's own people, owners
// included, get only the onboarding steps until onboarding is done; the agency's team gets the whole board.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const PROJECT = "22222222-2222-4333-8444-555555555555";
const task = (id: string, name: string, o: { owner: "client" | "team"; isOnboarding?: boolean; done?: boolean }) => ({
  id, name, owner: o.owner, isOnboarding: o.isOnboarding ?? false, isApproval: false, done: o.done ?? false, position: 0, taskKey: null, completedAt: null, dueDate: null, assigneeId: null,
});
let onboardingDone = false;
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
  return { ...real, getProject: async () => project() };
});

const { projectTools } = await import("../src/lib/mcp/tools-projects");

function setup(access: { level: string; modules: string[]; agencyMember: boolean }) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ ...access, subAccount: { id: SUB, kind: "client" }, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  projectTools(tool, ctx as never);
  return (args: Record<string, unknown>) => tools.get("get_project")!(args) as Promise<Record<string, unknown>>;
}

describe("MCP get_project and the onboarding lock", () => {
  beforeEach(() => {
    onboardingDone = false;
  });

  it("gives the client's Account owner only the onboarding steps while locked", async () => {
    const out = await setup({ level: "admin", modules: ["onboarding", "projects"], agencyMember: false })({ project_id: PROJECT });
    expect(out.locked).toBe(true);
    expect(out.onboarding).toEqual([{ id: "t1", name: "Logo", done: false }]);
    expect(out).not.toHaveProperty("phases");
    expect(out).not.toHaveProperty("notes");
  });

  it("gives the whole board to the team, and to the client once onboarding is done", async () => {
    const team = await setup({ level: "agency_owner", modules: ["projects"], agencyMember: true })({ project_id: PROJECT });
    expect(team).toHaveProperty("phases");
    onboardingDone = true;
    const client = await setup({ level: "user", modules: ["onboarding"], agencyMember: false })({ project_id: PROJECT });
    expect(client).toHaveProperty("phases");
    expect(client.locked).toBeUndefined();
  });
});
