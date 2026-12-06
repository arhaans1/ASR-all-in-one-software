import { contacts, withService, withUser, workflowEnrollments, workflowEvents, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, describeStep, runDueWorkflows, saveWorkflow, setWorkflowStatus, type WorkflowStep } from "../src";

// Automation step "Go to step".
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Go to step", () => {
  it("repeats steps at most the set number of times, then carries on", async () => {
    const goTo: WorkflowStep = { id: "g", type: "go_to", stepId: "n", times: 2 };
    expect(describeStep(goTo)).toBe("Go to another step (at most 2 times)");
    expect(describeStep({ ...goTo, times: 1 })).toBe("Go to another step (at most 1 time)");

    const wf = await as((tx) => createWorkflow(tx, scope(), "Reminders"));
    const save = (steps: WorkflowStep[]) => as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Reminders", trigger: { type: "tag_added", tag: "never" }, steps }));
    const note: WorkflowStep = { id: "n", type: "add_note", body: "Reminder sent" };
    await expect(save([note, { ...goTo, stepId: "missing" }])).rejects.toThrow("Choose the step for “Go to step”");
    await expect(save([note, { ...goTo, stepId: "g" }])).rejects.toThrow("Choose the step for “Go to step”");
    // Steps inside an If / else can't be gone to.
    await expect(
      save([{ id: "b", type: "if_else", condition: "has_email", tag: "", field: "", value: "", yes: [note], no: [] }, goTo]),
    ).rejects.toThrow("Choose the step for “Go to step”");

    await save([note, goTo, { id: "t", type: "add_tag", tag: "done" }]);
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com" }))).id;
    await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c})`);

    await runDueWorkflows(run);
    const [{ n }] = (await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from contact_notes where contact_id = ${c}`)) as unknown as [{ n: number }];
    expect(n).toBe(3); // once, then twice more
    expect((await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, c)))[0]!.tags).toContain("done");
    const details = (await t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, wf))).map((r) => r.detail);
    expect(details).toContain("Go to another step (at most 2 times): to step 1 (1 of 2)");
    expect(details).toContain("Go to another step (at most 2 times): to step 1 (2 of 2)");
    expect(details).toContain("Go to another step (at most 2 times): already went 2 times, carrying on");
    const [e] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf));
    expect(e!.status).toBe("completed");
  });

  it("counts per run and forgets a Wait until's start, so the wait begins afresh", async () => {
    const wf = await as((tx) => createWorkflow(tx, scope(), "Loop"));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Bala", email: "bala@example.com" }))).id;
    const [row] = await t.admin.execute<{ id: string }>(
      sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context) values (${agencyId}, ${subAccountId}, ${wf}, ${c}, ${JSON.stringify({ waitStep: 0, waitSince: "2026-01-01T00:00:00Z", startDepth: 1 })}::jsonb) returning id`,
    );
    const go = async () => (await run((tx) => tx.execute<{ n: number }>(sql`select app.workflow_goto(${row!.id}, 'g', 2) as n`)))[0]!.n;
    expect(await go()).toBe(1);
    expect(await go()).toBe(2);
    expect(await go()).toBe(0);
    const [e] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.id, row!.id));
    expect(e!.context).toEqual({ startDepth: 1, gotos: { g: 2 } });
    // Only the automations runner may call it.
    await expect(as((tx) => tx.execute(sql`select app.workflow_goto(${row!.id}, 'g', 5)`))).rejects.toThrow();
  });
});
