import { beforeEach, describe, expect, it, vi } from "vitest";

// The automation folder tools (docs/AUTOMATIONS-MCP.md "Folders"), with the core database functions replaced: paths,
// folder ids and what gets moved.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const CLIENTS = "22222222-2222-4333-8444-555555555555";
const ONBOARDING = "33333333-2222-4333-8444-555555555555";
const WF = "44444444-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
const folders = [
  { id: CLIENTS, name: "Clients", parentId: null, count: 0, total: 1 },
  { id: ONBOARDING, name: "Onboarding", parentId: CLIENTS, count: 1, total: 1 },
];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listWorkflows: async () => [{ id: WF, name: "Welcome", status: "draft", trigger: {}, folder: "Onboarding", folderId: ONBOARDING, updatedAt: new Date(0), active: 0, completed: 0 }],
    listWorkflowFolders: async () => folders,
    workflowFolderByPath: async (_tx: unknown, scope: { subAccountId: string }, path: string) => (calls.push(["path", scope.subAccountId, path]), path.trim() ? ONBOARDING : null),
    createWorkflowFolder: async (_tx: unknown, _scope: unknown, name: string, parent: string | null) => (calls.push(["create", name, parent]), ONBOARDING),
    renameWorkflowFolder: async (_tx: unknown, sub: string, id: string, name: string) => void calls.push(["rename", sub, id, name]),
    moveWorkflowFolder: async (_tx: unknown, sub: string, id: string, parent: string | null) => void calls.push(["move-folder", sub, id, parent]),
    deleteWorkflowFolder: async (_tx: unknown, sub: string, id: string) => (calls.push(["delete", sub, id]), 1),
    moveWorkflowsIntoFolder: async (_tx: unknown, sub: string, ids: string[], target: string | null) => (calls.push(["move", sub, ids, target]), ids.length),
  };
});

const { engageTools } = await import("../src/lib/mcp/tools-engage");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules: ["automations"], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  engageTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP automation folder tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("list folders and workflows with their paths", async () => {
    expect(await setup()("list_workflow_folders")({})).toEqual([
      { id: CLIENTS, name: "Clients", parent_id: null, path: "Clients", workflows: 0, workflows_with_subfolders: 1 },
      { id: ONBOARDING, name: "Onboarding", parent_id: CLIENTS, path: "Clients / Onboarding", workflows: 1, workflows_with_subfolders: 1 },
    ]);
    expect(await setup()("list_workflows")({})).toEqual([expect.objectContaining({ id: WF, folder: "Onboarding", folder_id: ONBOARDING, folder_path: "Clients / Onboarding" })]);
  });

  it("make folders by name or path, rename, move and delete them", async () => {
    expect(await setup()("create_workflow_folder")({ path: "Clients / Onboarding" })).toEqual({ id: ONBOARDING, path: "Clients / Onboarding" });
    expect(await setup()("create_workflow_folder")({ name: "Onboarding", parent_id: CLIENTS })).toEqual({ id: ONBOARDING, path: "Clients / Onboarding" });
    await expect(setup()("create_workflow_folder")({})).rejects.toThrow("Pass name");
    await setup()("update_workflow_folder")({ folder_id: ONBOARDING, name: "Start", parent_id: null });
    expect(await setup()("delete_workflow_folder")({ folder_id: ONBOARDING })).toEqual({ ok: true, workflows_moved_up: 1 });
    expect(calls).toEqual([
      ["path", SUB, "Clients / Onboarding"],
      ["create", "Onboarding", CLIENTS],
      ["rename", SUB, ONBOARDING, "Start"],
      ["move-folder", SUB, ONBOARDING, null],
      ["delete", SUB, ONBOARDING],
    ]);
  });

  it("move workflows by folder id, by path, or out of any folder", async () => {
    expect(await setup()("move_workflows_to_folder")({ workflow_ids: [WF], folder_id: ONBOARDING })).toEqual({ ok: true, moved: 1, folder_id: ONBOARDING, folder_path: "Clients / Onboarding" });
    expect(await setup()("move_workflows_to_folder")({ workflow_ids: [WF], folder: "Clients/Onboarding" })).toMatchObject({ folder_id: ONBOARDING });
    expect(await setup()("move_workflows_to_folder")({ workflow_ids: [WF], folder: "" })).toEqual({ ok: true, moved: 1, folder_id: null, folder_path: null });
    expect(await setup()("move_workflows_to_folder")({ workflow_ids: [WF], folder_id: null })).toMatchObject({ folder_id: null });
    await expect(setup()("move_workflows_to_folder")({ workflow_ids: [WF] })).rejects.toThrow("Pass folder_id or folder");
    expect(calls.filter((c) => c[0] === "move").map((c) => c[3])).toEqual([ONBOARDING, ONBOARDING, null, null]);
  });
});
