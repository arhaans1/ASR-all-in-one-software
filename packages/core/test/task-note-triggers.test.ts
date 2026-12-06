import { contactNotes, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addNote, createAgency, createContact, createSubAccount, createTask, createWorkflow, saveWorkflow, setTaskDone, setWorkflowStatus, type WorkflowTrigger } from "../src";

// Automation triggers "Task completed" and "Note added".
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
});

afterAll(async () => {
  await t?.cleanup();
});

async function workflow(name: string, trigger: WorkflowTrigger) {
  const id = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "a", type: "wait", amount: 1, unit: "days" }] }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const enrolled = async (workflowId: string) => (await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, workflowId))).length;
const reset = () => t.admin.execute(sql`delete from workflow_enrollments`);

describe("Task completed and Note added triggers", () => {
  it("starts on a task marked done, optionally only tasks assigned to one person", async () => {
    const mine = await workflow("My tasks done", { type: "task_completed", assignedUserId: owner });
    const anyone = await workflow("Any task done", { type: "task_completed", assignedUserId: null });
    const contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi-task@example.com" }))).id;

    const assigned = await as((tx) => createTask(tx, scope(), contactId, { title: "Call Ravi", assignedUserId: owner }));
    const unassigned = await as((tx) => createTask(tx, scope(), contactId, { title: "Send brochure" }));
    expect([await enrolled(mine), await enrolled(anyone)]).toEqual([0, 0]); // creating a task starts nothing

    await as((tx) => setTaskDone(tx, subAccountId, unassigned, true));
    expect([await enrolled(mine), await enrolled(anyone)]).toEqual([0, 1]);
    await reset();
    await as((tx) => setTaskDone(tx, subAccountId, assigned, true));
    expect([await enrolled(mine), await enrolled(anyone)]).toEqual([1, 1]);

    // Reopened and done again: starts again (once the earlier run is over).
    await reset();
    await as((tx) => setTaskDone(tx, subAccountId, assigned, false));
    expect(await enrolled(anyone)).toBe(0);
    await as((tx) => setTaskDone(tx, subAccountId, assigned, true));
    expect(await enrolled(anyone)).toBe(1);
  });

  it("starts on a note a team member writes, optionally containing a keyword; never on system notes", async () => {
    await reset();
    const keyword = await workflow("Callback note", { type: "note_added", keyword: "CallBack" });
    const anyNote = await workflow("Any note", { type: "note_added", keyword: null });
    const contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Meena", email: "meena-note@example.com" }))).id;

    // A note without an author (the system or an automation wrote it) starts nothing.
    await t.admin.insert(contactNotes).values({ agencyId, subAccountId, contactId, body: "Please callback — written by an automation" });
    expect([await enrolled(keyword), await enrolled(anyNote)]).toEqual([0, 0]);

    await as((tx) => addNote(tx, scope(), contactId, { body: "Interested, send pricing" }));
    expect([await enrolled(keyword), await enrolled(anyNote)]).toEqual([0, 1]);
    await reset();
    await as((tx) => addNote(tx, scope(), contactId, { body: "Asked for a callback on Monday" }));
    expect([await enrolled(keyword), await enrolled(anyNote)]).toEqual([1, 1]);
  });
});
