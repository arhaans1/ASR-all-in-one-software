import { contacts, workflowEnrollments, workflowEvents, withService, withUser, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, runDueWorkflows, saveWorkflow, setWorkflowStatus, updateContact, type WorkflowStep } from "../src";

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

const scope = () => ({ agencyId, subAccountId, userId: owner });
async function workflow(name: string, startTag: string, steps: WorkflowStep[]) {
  const id = await as(owner, (tx) => createWorkflow(tx, scope(), name));
  await as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name, trigger: { type: "tag_added", tag: startTag }, steps }));
  await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
let n = 0;
async function contactWith(tags: string[]) {
  n += 1;
  const email = `c${n}@example.com`;
  const id = (await as(owner, (tx) => createContact(tx, scope(), { firstName: `C${n}`, email, tags }))).id;
  return { id, tag: async (more: string[]) => as(owner, (tx) => updateContact(tx, subAccountId, id, { firstName: `C${n}`, email, tags: more })) };
}
const tagsOf = async (id: string) => (await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, id)))[0]!.tags;
const enrollment = async (wid: string, cid: string) => (await t.admin.select().from(workflowEnrollments).where(and(eq(workflowEnrollments.workflowId, wid), eq(workflowEnrollments.contactId, cid))))[0]!;

describe("Goal event step", () => {
  it("is a main step and needs its tag", async () => {
    const id = await as(owner, (tx) => createWorkflow(tx, scope(), "Bad"));
    await expect(as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name: "Bad", trigger: { type: "tag_added", tag: "x" }, steps: [{ id: "g", type: "goal", goal: "tag_added", tag: "", ifNotMet: "continue" }] }))).rejects.toThrow("Choose the tag");
    await expect(
      as(owner, (tx) =>
        saveWorkflow(tx, subAccountId, id, { name: "Bad", trigger: { type: "tag_added", tag: "x" }, steps: [{ id: "i", type: "if_else", condition: "has_phone", tag: "", field: "", value: "", yes: [{ id: "g", type: "goal", goal: "order_paid", tag: "", ifNotMet: "continue" }], no: [] }] }),
      ),
    ).rejects.toThrow("main steps");
  });

  it("a contact who reaches the goal during a wait jumps to it and skips the steps in between", async () => {
    const wid = await workflow("Reminders", "lead", [
      { id: "w", type: "wait", amount: 2, unit: "days" },
      { id: "r", type: "add_tag", tag: "reminded" },
      { id: "g", type: "goal", goal: "tag_added", tag: "booked", ifNotMet: "continue" },
      { id: "a", type: "add_tag", tag: "after-goal" },
    ]);
    const c = await contactWith(["lead"]);
    await runDueWorkflows(run, {});
    expect((await enrollment(wid, c.id)).status).toBe("active"); // waiting 2 days
    await c.tag(["lead", "booked"]);
    await runDueWorkflows(run, {});
    const e = await enrollment(wid, c.id);
    expect(e.status).toBe("completed");
    expect(await tagsOf(c.id)).toEqual(expect.arrayContaining(["after-goal"]));
    expect(await tagsOf(c.id)).not.toContain("reminded");
    const events = await t.admin.select({ kind: workflowEvents.kind, detail: workflowEvents.detail }).from(workflowEvents).where(eq(workflowEvents.enrollmentId, e.id));
    expect(events.some((x) => x.kind === "goal" && x.detail?.includes("jumped to step 3"))).toBe(true);
    expect(e.context).not.toHaveProperty("goal_hit");
  });

  it("wait: parks at the goal until it's reached; end: stops the run", async () => {
    const waiting = await workflow("Wait for pay", "buyer", [
      { id: "g", type: "goal", goal: "tag_added", tag: "paid", ifNotMet: "wait" },
      { id: "a", type: "add_tag", tag: "thanks" },
    ]);
    const ending = await workflow("End", "buyer", [
      { id: "g", type: "goal", goal: "tag_added", tag: "vip", ifNotMet: "end" },
      { id: "a", type: "add_tag", tag: "nope" },
    ]);
    const c = await contactWith(["buyer"]);
    await runDueWorkflows(run, {});
    expect((await enrollment(waiting, c.id)).status).toBe("active");
    expect((await enrollment(ending, c.id)).status).toBe("completed");
    expect(await tagsOf(c.id)).not.toContain("nope");
    expect(await tagsOf(c.id)).not.toContain("thanks");
    await c.tag(["buyer", "paid"]);
    await runDueWorkflows(run, {});
    expect((await enrollment(waiting, c.id)).status).toBe("completed");
    expect(await tagsOf(c.id)).toContain("thanks");
  });

  it("a goal they're already past changes nothing: the wait goes on", async () => {
    const wid = await workflow("Past", "past", [
      { id: "g", type: "goal", goal: "tag_added", tag: "vip2", ifNotMet: "continue" },
      { id: "w", type: "wait", amount: 1, unit: "days" },
      { id: "a", type: "add_tag", tag: "late" },
    ]);
    const c = await contactWith(["past"]);
    await runDueWorkflows(run, {});
    const before = await enrollment(wid, c.id);
    await c.tag(["past", "vip2"]);
    await runDueWorkflows(run, {});
    const after = await enrollment(wid, c.id);
    expect(after.status).toBe("active");
    expect(after.currentStep).toBe(before.currentStep);
    expect(Math.abs(after.nextRunAt!.getTime() - before.nextRunAt!.getTime())).toBeLessThan(1000);
    expect(await tagsOf(c.id)).not.toContain("late");
  });
});
