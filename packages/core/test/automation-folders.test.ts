import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, createWorkflow, duplicateWorkflow, listWorkflows, moveWorkflowsToFolder } from "../src";

// Automation folders (GHL's workflow folders).
let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["automations"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Automation folders", () => {
  it("are set when creating, moved, cleared and kept by Duplicate; only admins move them", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const a = await as(owner, (tx) => createWorkflow(tx, scope, "Webinar reminders", "  Webinar  "));
    const b = await as(owner, (tx) => createWorkflow(tx, scope, "New lead follow-up"));
    const c = await as(owner, (tx) => createWorkflow(tx, scope, "Replay", ""));
    const folders = async () => Object.fromEntries((await as(owner, (tx) => listWorkflows(tx, subAccountId))).map((w) => [w.name, w.folder]));
    expect(await folders()).toEqual({ "Webinar reminders": "Webinar", "New lead follow-up": null, Replay: null });

    expect(await as(owner, (tx) => moveWorkflowsToFolder(tx, subAccountId, [b, c], "Onboarding"))).toBe(2);
    await as(owner, (tx) => moveWorkflowsToFolder(tx, subAccountId, [c], "Webinar"));
    expect(await folders()).toEqual({ "Webinar reminders": "Webinar", "New lead follow-up": "Onboarding", Replay: "Webinar" });
    await as(owner, (tx) => moveWorkflowsToFolder(tx, subAccountId, [b], " "));
    expect((await folders())["New lead follow-up"]).toBeNull();

    await expect(as(owner, (tx) => moveWorkflowsToFolder(tx, subAccountId, [a], "x".repeat(41)))).rejects.toThrow("Keep the folder name to 40 characters");
    await expect(as(owner, (tx) => createWorkflow(tx, scope, "Too long", "x".repeat(41)))).rejects.toThrow("Keep the folder name to 40 characters");
    await expect(as(staff, (tx) => moveWorkflowsToFolder(tx, subAccountId, [a], "Mine"))).rejects.toThrow("only admins can change automations");
    expect((await folders())["Webinar reminders"]).toBe("Webinar");

    const copy = await as(owner, (tx) => duplicateWorkflow(tx, scope, a));
    expect((await as(owner, (tx) => listWorkflows(tx, subAccountId))).find((w) => w.id === copy)?.folder).toBe("Webinar");
  });
});
