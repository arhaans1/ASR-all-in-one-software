import { beforeEach, describe, expect, it, vi } from "vitest";

// Deleting team board tasks and website audits, and pinning a custom report to your dashboard, with the core
// functions replaced: items from elsewhere are refused and the right ids are passed on.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const SUB = "22222222-2222-4333-8444-555555555555";
const TASK = "33333333-2222-4333-8444-555555555555";
const AUDIT = "44444444-2222-4333-8444-555555555555";
const REPORT = "55555555-2222-4333-8444-555555555555";
const OTHER = "66666666-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getAgencyAccess: async () => ({ level: "agency_owner" }),
    getTeamCard: async (_tx: unknown, _agency: string, id: string) => (id === TASK ? { id: TASK, boardUserId: "u", title: "Call", notes: "", status: "todo", dueOn: null, subAccountId: null } : null),
    deleteTeamTask: async (...args: unknown[]) => void calls.push({ name: "deleteTeamTask", args }),
    getProspectAudit: async (_tx: unknown, id: string) => (id === AUDIT ? { id, agencyId: AG } : id === OTHER ? { id, agencyId: SUB } : null),
    deleteProspectAudit: async (...args: unknown[]) => void calls.push({ name: "deleteProspectAudit", args }),
    setReportPinned: async (...args: unknown[]) => (calls.push({ name: "setReportPinned", args }), args[4] ? [REPORT] : []),
  };
});

const { projectTools } = await import("../src/lib/mcp/tools-projects");
const { prospectingTools } = await import("../src/lib/mcp/tools-prospecting");
const { moreTools } = await import("../src/lib/mcp/tools-more");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules: ["reporting"], features: {}, scope: { agencyId: AG, subAccountId: SUB, userId: "u" } }),
  };
  projectTools(tool, ctx as never);
  prospectingTools(tool, ctx as never);
  moreTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => void (calls.length = 0));

describe("MCP small tools", () => {
  it("deletes a task on the board only", async () => {
    await setup()("delete_team_task")({ agency_id: AG, task_id: TASK });
    expect(called("deleteTeamTask")[0]!.args.slice(1)).toEqual([AG, TASK]);
    await expect(setup()("delete_team_task")({ agency_id: AG, task_id: OTHER })).rejects.toThrow(/No task/);
  });

  it("deletes this agency's audits only", async () => {
    await setup()("delete_website_audit")({ agency_id: AG, audit_id: AUDIT });
    expect(called("deleteProspectAudit")[0]!.args.slice(1)).toEqual([AG, AUDIT]);
    await expect(setup()("delete_website_audit")({ agency_id: AG, audit_id: OTHER })).rejects.toThrow(/No audit/);
  });

  it("pins a report for the connected person", async () => {
    expect(await setup()("pin_custom_report")({ report_id: REPORT, pinned: true })).toEqual({ pinned: true, dashboardReports: [REPORT] });
    expect(called("setReportPinned")[0]!.args.slice(1)).toEqual([SUB, "u", REPORT, true]);
  });
});
