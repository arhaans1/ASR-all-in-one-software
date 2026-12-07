import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, createWorkflow, getWorkflow, listWorkflowVersions, restoreWorkflowVersion, saveWorkflow } from "../src";

/** docs/AUTOMATIONS-MCP.md "Version history" */
let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("workflow version history", () => {
  it("each save keeps the version it replaced; restoring puts it back and keeps the current one", async () => {
    const id = await as((tx) => createWorkflow(tx, { agencyId, subAccountId, userId: owner }, "Welcome"));
    const trigger = { type: "tag_added" as const, tag: "lead" };
    await as((tx) => saveWorkflow(tx, subAccountId, id, { name: "Welcome", trigger, steps: [{ id: "a", type: "add_tag", tag: "one" }] }));
    await as((tx) =>
      saveWorkflow(tx, subAccountId, id, {
        name: "Welcome v2",
        trigger,
        steps: [{ id: "b", type: "if_else", condition: "has_tag", tag: "vip", field: "", value: "", yes: [{ id: "c", type: "add_tag", tag: "gold" }], no: [] }],
      }),
    );
    const list = await as((tx) => listWorkflowVersions(tx, subAccountId, id));
    expect(list.map((v) => v.name)).toEqual(["Welcome", "Welcome"]); // newest first: the one-step version, then the empty draft
    expect(list[0]).toMatchObject({ trigger: "Tag added", stepCount: 1, replacedBy: "owner" }) // the profile's name (the test user's is "owner");
    expect(list[0]!.steps).toHaveLength(1);
    expect(list[1]).toMatchObject({ stepCount: 0, trigger: "Form submitted" });

    const { name } = await as((tx) => restoreWorkflowVersion(tx, subAccountId, id, list[0]!.id));
    expect(name).toBe("Welcome");
    expect((await as((tx) => getWorkflow(tx, subAccountId, id)))?.steps).toEqual([{ id: "a", type: "add_tag", tag: "one" }]);
    const after = await as((tx) => listWorkflowVersions(tx, subAccountId, id));
    expect(after[0]).toMatchObject({ name: "Welcome v2", stepCount: 2 });
    expect(after[0]!.steps[1]).toContain("↳ Yes:");
  });

  it("someone outside the account can't see or restore versions", async () => {
    const id = await as((tx) => createWorkflow(tx, { agencyId, subAccountId, userId: owner }, "Private"));
    await as((tx) => saveWorkflow(tx, subAccountId, id, { name: "Private v2", trigger: { type: "contact_created" }, steps: [] }));
    const [v] = await as((tx) => listWorkflowVersions(tx, subAccountId, id));
    expect(await as((tx) => listWorkflowVersions(tx, subAccountId, id), stranger)).toEqual([]);
    await expect(as((tx) => restoreWorkflowVersion(tx, subAccountId, id, v!.id), stranger)).rejects.toThrow("Version not found.");
    await expect(as((tx) => restoreWorkflowVersion(tx, subAccountId, id, "nope"))).rejects.toThrow("Version not found.");
  });
});
