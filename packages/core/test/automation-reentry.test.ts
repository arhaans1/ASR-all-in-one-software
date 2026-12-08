import { workflowEnrollments, withService, withUser, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, getWorkflow, runDueWorkflows, saveWorkflow, setWorkflowStatus, testWorkflow, updateContact } from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Allow re-entry", () => {
  it("off: a contact goes through the automation once; on: every time; test runs don't count", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const make = async (name: string, allowReentry?: boolean) => {
      const id = await as(owner, (tx) => createWorkflow(tx, scope, name));
      await as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name, trigger: { type: "tag_added", tag: "vip" }, steps: [{ id: "s", type: "adjust_score", mode: "add", amount: 1 }], allowReentry }));
      await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
      return id;
    };
    const once = await make("Once", false);
    const again = await make("Every time");
    expect((await as(owner, (tx) => getWorkflow(tx, subAccountId, once)))!.allowReentry).toBe(false);
    expect((await as(owner, (tx) => getWorkflow(tx, subAccountId, again)))!.allowReentry).toBe(true);

    // A test run first: it neither counts nor is blocked.
    const c = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Hema", email: "hema@example.com" }))).id;
    await as(owner, (tx) => testWorkflow(tx, once, c));
    const count = async (wid: string) => (await t.admin.select({ id: workflowEnrollments.id }).from(workflowEnrollments).where(and(eq(workflowEnrollments.workflowId, wid), eq(workflowEnrollments.contactId, c)))).length;
    expect(await count(once)).toBe(1);

    // Tagged, untagged, tagged again (each run finishes in between).
    for (const tags of [["vip"], [], ["vip"], [], ["vip"]]) {
      await as(owner, (tx) => updateContact(tx, subAccountId, c, { firstName: "Hema", email: "hema@example.com", tags }));
      await runDueWorkflows(run, {});
    }
    expect(await count(once)).toBe(2); // the test run + one real run
    expect(await count(again)).toBe(3);

    // Turned back on: the next time starts it again; saving without the setting keeps it.
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, once, { name: "Once", trigger: { type: "tag_added", tag: "vip" }, steps: [{ id: "s", type: "adjust_score", mode: "add", amount: 1 }] }));
    expect((await as(owner, (tx) => getWorkflow(tx, subAccountId, once)))!.allowReentry).toBe(false);
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, once, { name: "Once", trigger: { type: "tag_added", tag: "vip" }, steps: [{ id: "s", type: "adjust_score", mode: "add", amount: 1 }], allowReentry: true }));
    for (const tags of [[], ["vip"]]) {
      await as(owner, (tx) => updateContact(tx, subAccountId, c, { firstName: "Hema", email: "hema@example.com", tags }));
      await runDueWorkflows(run, {});
    }
    expect(await count(once)).toBe(3);
  });
});
