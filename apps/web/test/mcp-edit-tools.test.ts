import { beforeEach, describe, expect, it, vi } from "vitest";

// Editing a project's details and a custom object's names, and marking a conversation read, with the core functions
// replaced: only what's passed changes.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const PROJ = "22222222-2222-4333-8444-555555555555";
const OBJ = "33333333-2222-4333-8444-555555555555";
const CONV = "44444444-2222-4333-8444-555555555555";
const OP = "55555555-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
const project = { id: PROJ, name: "Launch", status: "in_progress", operatorId: OP, operatorName: "Asha", driveFolderUrl: "https://drive.example.test/f", assetsFolderUrl: null, startVideoUrl: null, worksheetUrl: null };
const object = { id: OBJ, key: "property", name: "Property", pluralName: "Properties", description: null, primaryLabel: "Name" };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getProject: async (_tx: unknown, _s: string, id: string) => (id === PROJ ? project : null),
    updateProject: async (...args: unknown[]) => void calls.push({ name: "updateProject", args }),
    getCustomObject: async (_tx: unknown, _s: string, id: string) => (id === OBJ || id === "property" ? object : null),
    updateCustomObject: async (...args: unknown[]) => void calls.push({ name: "updateCustomObject", args }),
    setConversationStarred: async (...args: unknown[]) => void calls.push({ name: "setConversationStarred", args }),
    markConversationUnread: async (...args: unknown[]) => void calls.push({ name: "markConversationUnread", args }),
    markConversationRead: async (...args: unknown[]) => void calls.push({ name: "markConversationRead", args }),
  };
});

const { editTools } = await import("../src/lib/mcp/tools-edits");
const { engageTools } = await import("../src/lib/mcp/tools-engage");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", agencyMember: true, subAccount: { kind: "client" }, modules: ["projects", "conversations", "contacts"], features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  editTools(tool, ctx as never);
  engageTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => void (calls.length = 0));

describe("MCP edits", () => {
  it("changes only the project details passed", async () => {
    const out = (await setup()("update_project")({ project_id: PROJ, worksheet_url: "https://docs.example.test/w", operator_id: null })) as { url: string };
    expect(called("updateProject")[0]!.args.slice(1)).toEqual([
      SUB,
      PROJ,
      { name: "Launch", status: "in_progress", operatorId: null, driveFolderUrl: "https://drive.example.test/f", assetsFolderUrl: "", startVideoUrl: "", worksheetUrl: "https://docs.example.test/w" },
    ]);
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/projects/${PROJ}`);
    await expect(setup()("update_project")({ project_id: OBJ, name: "X" })).rejects.toThrow(/No project/);
  });

  it("renames a custom object found by key", async () => {
    await setup()("update_custom_object")({ object_id: "property", name: "Flat", plural_name: "Flats" });
    expect(called("updateCustomObject")[0]!.args.slice(1)).toEqual([SUB, OBJ, { name: "Flat", pluralName: "Flats", description: null, primaryLabel: "Name" }]);
    await expect(setup()("update_custom_object")({ object_id: "car", name: "X" })).rejects.toThrow(/No custom object/);
  });

  it("marks a conversation read, not together with unread", async () => {
    await setup()("update_conversation")({ conversation_id: CONV, mark_read: true });
    expect(called("markConversationRead")[0]!.args.slice(1)).toEqual([SUB, CONV]);
    await expect(setup()("update_conversation")({ conversation_id: CONV, mark_read: true, mark_unread: true })).rejects.toThrow(/not both/);
  });
});
