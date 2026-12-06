import { opportunities, pipelineStages, withService, withUser, workflowEvents, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createPipeline, createSubAccount, createWorkflow, describeStep, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowInput, type WorkflowStep } from "../src";

// Automation step "Update deal" (0324).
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

async function pipeline(name: string) {
  const id = await as((tx) => createPipeline(tx, { agencyId, subAccountId }, { name, stages: ["New", "Won"] }));
  const [stage] = await t.admin.select({ id: pipelineStages.id }).from(pipelineStages).where(eq(pipelineStages.pipelineId, id)).orderBy(asc(pipelineStages.position));
  return { id, stageId: stage!.id };
}
async function deal(p: { id: string; stageId: string }, contactId: string, title: string, value: string, status: "open" | "won" = "open") {
  const [row] = await t.admin
    .insert(opportunities)
    .values({ agencyId, subAccountId, pipelineId: p.id, stageId: p.stageId, contactId, title, value, status })
    .returning({ id: opportunities.id });
  return row!.id;
}
const get = async (id: string) => (await t.admin.select().from(opportunities).where(eq(opportunities.id, id)))[0]!;

async function runSteps(name: string, steps: WorkflowStep[], contactId: string, webhook: Record<string, unknown> = {}) {
  const wf = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, wf, { name, trigger: { type: "tag_added", tag: "never" }, steps }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  await t.admin.execute(
    sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context) values (${agencyId}, ${subAccountId}, ${wf}, ${contactId}, ${JSON.stringify({ webhook })}::jsonb)`,
  );
  await runDueWorkflows(run);
  return t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, wf));
}

describe("Update deal", () => {
  it("renames, sets or adds to the value (merge fields) and changes the owner of the latest open deal", async () => {
    const sales = await pipeline("Sales");
    const other = await pipeline("Other");
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha-deal@example.com" }))).id;
    const old = await deal(sales, c, "Old deal", "100");
    const won = await deal(sales, c, "Won deal", "500", "won"); // newer, but not open
    const elsewhere = await deal(other, c, "Other deal", "50");
    await t.admin.execute(sql`update opportunities set created_at = now() - interval '1 day' where id = ${old}`);

    const steps: WorkflowStep[] = [
      { id: "a", type: "update_opportunity", pipelineId: sales.id, openOnly: true, title: "{{contact.first_name}} – Gold", value: "{{webhook.amount}}", valueMode: "add", owner: "keep", userId: "" },
      { id: "b", type: "update_opportunity", pipelineId: sales.id, openOnly: true, title: "", value: "", valueMode: "set", owner: "user", userId: owner },
    ];
    expect(describeStep(steps[0]!)).toBe("Update deal: name “{{contact.first_name}} – Gold”, add {{webhook.amount}} to the value");
    const events = await runSteps("Upsell", steps, c, { amount: "₹2,499.50" });

    const updated = await get(old);
    expect([updated.title, updated.value, updated.ownerUserId]).toEqual(["Asha – Gold", "2599.50", owner]);
    expect((await get(won)).title).toBe("Won deal");
    expect((await get(elsewhere)).value).toBe("50.00");
    expect(events.some((e) => e.kind === "skipped")).toBe(false);
    expect(events.some((e) => e.kind === "completed")).toBe(true);
  });

  it("skips with a reason: no open deal, not a number, nothing to change; never below 0", async () => {
    const sales = await pipeline("Sales 2");
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Bala", email: "bala-deal@example.com" }))).id;
    const events = await runSteps("No deal", [{ id: "a", type: "update_opportunity", pipelineId: "", openOnly: true, title: "X", value: "", valueMode: "set", owner: "keep", userId: "" }], c);
    expect(events.find((e) => e.kind === "skipped")?.detail).toBe("Update deal: name “X”: no open deal");

    const d = await deal(sales, c, "Bala deal", "300");
    const steps: WorkflowStep[] = [
      { id: "a", type: "update_opportunity", pipelineId: "", openOnly: true, title: "", value: "{{webhook.amount}}", valueMode: "set", owner: "keep", userId: "" },
      { id: "b", type: "update_opportunity", pipelineId: "", openOnly: true, title: "Bala deal", value: "", valueMode: "set", owner: "keep", userId: "" },
      { id: "c", type: "update_opportunity", pipelineId: "", openOnly: true, title: "", value: "-1000", valueMode: "add", owner: "keep", userId: "" },
    ];
    const more = await runSteps("Bad value", steps, c, { amount: "soon" });
    const skipped = more.filter((e) => e.kind === "skipped").map((e) => e.detail);
    expect(skipped).toEqual(["Update deal: value {{webhook.amount}}: the value “soon” isn't a number", "Update deal: name “Bala deal”: nothing to change"]);
    expect((await get(d)).value).toBe("0.00");

    // Only the automations runner may call it.
    await expect(as((tx) => tx.execute(sql`select app.workflow_update_opportunity(${more[0]!.enrollmentId}, null, true, 'x', null, false, 'keep', null)`))).rejects.toThrow();
  });

  it("refuses to save a step that changes nothing or has no team member", () => {
    const base = { name: "x", trigger: { type: "tag_added", tag: "t" } };
    const step = { id: "a", type: "update_opportunity", pipelineId: "", openOnly: true, title: "", value: "", valueMode: "set", owner: "keep", userId: "" };
    expect(workflowInput.safeParse({ ...base, steps: [step] }).error?.issues[0]?.message).toMatch(/changes nothing/);
    expect(workflowInput.safeParse({ ...base, steps: [{ ...step, owner: "user" }] }).error?.issues[0]?.message).toMatch(/team member/);
    expect(workflowInput.safeParse({ ...base, steps: [{ ...step, value: "10" }] }).success).toBe(true);
  });
});
