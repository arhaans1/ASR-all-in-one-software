import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, createWorkflow, listWorkflows, moveWorkflowsToFolder, renameWorkflowFolder } from "../src";

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const folders = async () => Object.fromEntries((await as(owner, (tx) => listWorkflows(tx, subAccountId))).map((w) => [w.name, w.folder]));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([{ subAccountId, agencyId, userId: member, role: "user", modules: ["automations"] }]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("automation folders", () => {
  it("files automations in folders, renames, merges and removes folders", async () => {
    const a = await as(owner, (tx) => createWorkflow(tx, scope(), "Webinar reminders", "  Webinar   funnel "));
    const b = await as(owner, (tx) => createWorkflow(tx, scope(), "Lead nurture"));
    const c = await as(owner, (tx) => createWorkflow(tx, scope(), "Old follow-up", "Archive"));
    expect(await folders()).toEqual({ "Webinar reminders": "Webinar funnel", "Lead nurture": null, "Old follow-up": "Archive" });

    expect(await as(owner, (tx) => moveWorkflowsToFolder(tx, subAccountId, [b], "Webinar funnel"))).toBe(1);
    // Renaming into another folder's name merges the two.
    expect(await as(owner, (tx) => renameWorkflowFolder(tx, subAccountId, "Archive", "Webinar funnel"))).toBe(1);
    expect(await folders()).toEqual({ "Webinar reminders": "Webinar funnel", "Lead nurture": "Webinar funnel", "Old follow-up": "Webinar funnel" });
    expect(await as(owner, (tx) => renameWorkflowFolder(tx, subAccountId, "Webinar funnel", "Webinars"))).toBe(3);
    // An empty name takes them out (the automations stay).
    expect(await as(owner, (tx) => moveWorkflowsToFolder(tx, subAccountId, [c], " "))).toBe(1);
    expect(await as(owner, (tx) => renameWorkflowFolder(tx, subAccountId, "Webinars", ""))).toBe(2);
    expect(await folders()).toEqual({ "Webinar reminders": null, "Lead nurture": null, "Old follow-up": null });

    await expect(as(owner, (tx) => renameWorkflowFolder(tx, subAccountId, "Nope", "X"))).rejects.toThrow(/no folder/);
    await expect(as(owner, (tx) => moveWorkflowsToFolder(tx, subAccountId, [a], "x".repeat(61)))).rejects.toThrow(/60 characters/);
    await expect(as(owner, (tx) => moveWorkflowsToFolder(tx, subAccountId, ["not-an-id"], "X"))).rejects.toThrow(/at least one/);
  });

  it("only admins move automations", async () => {
    const [w] = await as(owner, (tx) => listWorkflows(tx, subAccountId));
    await expect(as(member, (tx) => moveWorkflowsToFolder(tx, subAccountId, [w!.id], "Mine"))).rejects.toThrow(/Only admins/);
    expect((await folders())[w!.name]).toBeNull();
  });
});
