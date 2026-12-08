import { contacts, withService, withUser, workflowEnrollments, workflowEvents, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, runDueWorkflows, saveWorkflow, setWorkflowStatus, testWorkflow, type WorkflowStep } from "../src";

/** docs/AUTOMATIONS-MCP.md "Test run" */
let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const trigger = { type: "tag_added" as const, tag: "never" };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("test run", () => {
  it("runs a draft for one contact on the next tick, skipping the waits", async () => {
    const wf = await as((tx) => createWorkflow(tx, scope(), "Nurture"));
    const steps: WorkflowStep[] = [
      { id: "n", type: "add_note", body: "Hello {{contact.first_name}}" },
      { id: "w", type: "wait", amount: 3, unit: "days" },
      { id: "t", type: "add_tag", tag: "nurtured" },
    ];
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Nurture", trigger, steps }));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com" }))).id;

    const id = await as((tx) => testWorkflow(tx, wf, c));
    await expect(as((tx) => testWorkflow(tx, wf, c))).rejects.toThrow("already going through this automation");

    await runDueWorkflows(run);
    const [e] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.id, id));
    expect(e).toMatchObject({ status: "completed", context: { test: true } });
    expect((await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, c)))[0]!.tags).toContain("nurtured");
    const events = await t.admin.select().from(workflowEvents).where(eq(workflowEvents.enrollmentId, id));
    expect(events.find((x) => x.kind === "enrolled")?.detail).toBe("test run");
    expect(events.find((x) => x.kind === "skipped")?.detail).toBe("Wait 3 days: skipped in a test run");
  });

  it("an ordinary run of a paused automation still waits for it to be turned back on", async () => {
    const wf = await as((tx) => createWorkflow(tx, scope(), "Paused"));
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Paused", trigger, steps: [{ id: "t", type: "add_tag", tag: "should-not" }] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "paused"));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi" }))).id;
    await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c})`);
    await runDueWorkflows(run);
    const [e] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf));
    expect(e!.status).toBe("active");
    expect((await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, c)))[0]!.tags).not.toContain("should-not");
  });

  it("needs steps, a contact in the account and the right to edit automations", async () => {
    const wf = await as((tx) => createWorkflow(tx, scope(), "Empty"));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Meera" }))).id;
    await expect(as((tx) => testWorkflow(tx, wf, c))).rejects.toThrow("Add at least one step and save before testing.");
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Empty", trigger, steps: [{ id: "t", type: "add_tag", tag: "x" }] }));

    const other = await as((tx) => createSubAccount(tx, { agencyId, name: "Other" }));
    const elsewhere = (await as((tx) => createContact(tx, { agencyId, subAccountId: other, userId: owner }, { firstName: "Kiran" }))).id;
    await expect(as((tx) => testWorkflow(tx, wf, elsewhere))).rejects.toThrow("Contact not found.");
    await expect(as((tx) => testWorkflow(tx, wf, "nope"))).rejects.toThrow("Pick a contact to test with.");
    await expect(as((tx) => testWorkflow(tx, wf, c), stranger)).rejects.toThrow("Only people who can edit automations");
  });
});
