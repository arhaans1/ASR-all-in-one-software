import { beforeEach, describe, expect, it, vi } from "vitest";

// Deleting and copying automations, stopping a run, deleting calendars, custom values, saved reports, projects and
// team notes, with the core functions replaced: unknown ids are refused, a delete that RLS ignored is reported, and the
// right ids are passed on.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const WF = "22222222-2222-4333-8444-555555555555";
const ENR = "33333333-2222-4333-8444-555555555555";
const CAL = "44444444-2222-4333-8444-555555555555";
const OTHER = "55555555-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
let present = new Set<string>();
let deletable = true;
let enrollment: { id: string; workflowId: string; status: string } | null = null;
const remove = (name: string) => async (_tx: unknown, _sub: string, id: string) => {
  calls.push({ name, args: [id] });
  if (deletable) present.delete(id);
};
const find = (_tx: unknown, _sub: string, id: string) => (present.has(id) ? { id, name: "Thing", status: "draft" } : null);
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getWorkflow: async (...a: [unknown, string, string]) => find(...a),
    deleteWorkflow: remove("deleteWorkflow"),
    workflowDeleteImpact: async (_tx: unknown, _sub: string, ids: string[]) => {
      const found = [...new Set(ids)].filter((id) => present.has(id)).map((id) => ({ id, name: `Flow ${id.slice(0, 2)}`, status: "active", inProgress: 2 }));
      return { workflows: found, inProgress: found.length * 2, references: found.length ? [{ id: OTHER, name: "Starter", status: "draft", targetId: found[0]!.id, targetName: found[0]!.name, kind: "start" }] : [] };
    },
    deleteWorkflows: async (_tx: unknown, _sub: string, ids: string[]) => {
      calls.push({ name: "deleteWorkflows", args: [ids] });
      if (!deletable) throw new real.UserFacingError("You don't have permission to delete automations in this account (Delete automations).");
      ids.forEach((id) => present.delete(id));
      return ids.map((id) => ({ id, name: `Flow ${id.slice(0, 2)}` }));
    },
    duplicateWorkflow: async (_tx: unknown, scope: unknown, id: string) => {
      calls.push({ name: "duplicateWorkflow", args: [scope, id] });
      present.add(OTHER);
      return OTHER;
    },
    getEnrollment: async () => enrollment,
    cancelEnrollment: async (_tx: unknown, id: string) => void calls.push({ name: "cancelEnrollment", args: [id] }),
    getCalendar: async (...a: [unknown, string, string]) => find(...a),
    deleteCalendar: remove("deleteCalendar"),
    listCustomValues: async () => [...present].map((id) => ({ id, key: "offer_price", name: "Offer price", value: "1999", folder: null })),
    deleteCustomValue: remove("deleteCustomValue"),
    getCustomReport: async (...a: [unknown, string, string]) => find(...a),
    deleteCustomReport: remove("deleteCustomReport"),
    getProject: async (...a: [unknown, string, string]) => find(...a),
    deleteProject: remove("deleteProject"),
    listTeamNotes: async () => [...present].map((id) => ({ id, title: "Note" })),
    deleteTeamNote: remove("deleteTeamNote"),
  };
});

const { lifecycleTools } = await import("../src/lib/mcp/tools-lifecycle");

function setup(level = "admin") {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, agencyMember: true, subAccount: { kind: "client" }, modules: ["automations", "calendars", "reporting", "projects"], features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  lifecycleTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  present = new Set([WF, CAL]);
  deletable = true;
  enrollment = null;
});

describe("MCP deleting and copying", () => {
  it("deletes an automation and refuses one from elsewhere", async () => {
    expect(await setup()("delete_workflow")({ workflow_id: WF })).toEqual({ ok: true });
    expect(called("deleteWorkflow")[0]!.args).toEqual([WF]);
    await expect(setup()("delete_workflow")({ workflow_id: OTHER })).rejects.toThrow(/No automation/);
  });

  it("deletes several automations at once, with what was missing, contacts stopped and other automations that used them", async () => {
    const out = await setup()("delete_workflows")({ workflow_ids: [WF, OTHER, WF] });
    expect(out).toEqual({
      deleted: 1,
      workflows: [{ id: WF, name: "Flow 22" }],
      contacts_stopped: 2,
      not_found: [OTHER],
      references: [{ workflow_id: OTHER, workflow_name: "Starter", status: "draft", uses: WF, uses_name: "Flow 22", how: "start" }],
    });
    expect(called("deleteWorkflows")[0]!.args).toEqual([[WF]]);
    await expect(setup()("delete_workflows")({ workflow_ids: [OTHER] })).rejects.toThrow(/None of those automations/);
    present.add(WF);
    deletable = false;
    await expect(setup()("delete_workflows")({ workflow_ids: [WF] })).rejects.toThrow(/permission to delete automations/);
    expect(present.has(WF)).toBe(true);
  });

  it("says so when the delete was not allowed", async () => {
    deletable = false;
    await expect(setup()("delete_calendar")({ calendar_id: CAL })).rejects.toThrow(/can't delete this calendar/);
    await expect(setup("user")("delete_calendar")({ calendar_id: CAL })).rejects.toThrow(/Only admins/);
  });

  it("copies an automation as a draft with its link", async () => {
    const out = (await setup()("duplicate_workflow")({ workflow_id: WF })) as { id: string; url: string };
    expect(out.id).toBe(OTHER);
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/automations/${OTHER}`);
    expect((called("duplicateWorkflow")[0]!.args[0] as { subAccountId: string }).subAccountId).toBe(SUB);
  });

  it("stops a run only of that automation, and only while it runs", async () => {
    await expect(setup()("stop_workflow_run")({ workflow_id: WF, enrollment_id: ENR })).rejects.toThrow(/No run/);
    enrollment = { id: ENR, workflowId: OTHER, status: "active" };
    await expect(setup()("stop_workflow_run")({ workflow_id: WF, enrollment_id: ENR })).rejects.toThrow(/No run/);
    enrollment = { id: ENR, workflowId: WF, status: "completed" };
    expect(await setup()("stop_workflow_run")({ workflow_id: WF, enrollment_id: ENR })).toMatchObject({ status: "completed" });
    expect(called("cancelEnrollment")).toHaveLength(0);
    enrollment = { id: ENR, workflowId: WF, status: "active" };
    expect(await setup()("stop_workflow_run")({ workflow_id: WF, enrollment_id: ENR })).toEqual({ ok: true, status: "cancelled" });
    expect(called("cancelEnrollment")[0]!.args).toEqual([ENR]);
    await expect(setup("user")("stop_workflow_run")({ workflow_id: WF, enrollment_id: ENR })).rejects.toThrow(/Only admins/);
  });

  it("deletes custom values, reports, projects and team notes of this account", async () => {
    expect(await setup()("delete_custom_value")({ custom_value_id: WF })).toEqual({ ok: true, key: "offer_price" });
    await expect(setup()("delete_custom_value")({ custom_value_id: OTHER })).rejects.toThrow(/No custom value/);
    present.add(OTHER);
    await setup()("delete_custom_report")({ report_id: OTHER });
    expect(called("deleteCustomReport")[0]!.args).toEqual([OTHER]);
    await setup()("delete_project")({ project_id: CAL });
    expect(called("deleteProject")[0]!.args).toEqual([CAL]);
    present.add(ENR);
    await setup()("delete_team_note")({ note_id: ENR });
    expect(called("deleteTeamNote")[0]!.args).toEqual([ENR]);
    await expect(setup()("delete_team_note")({ note_id: ENR })).rejects.toThrow(/No team note/);
  });
});
