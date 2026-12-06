import { opportunities, pipelineStages, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createPipeline, createSubAccount, createWorkflow, runStaleDealTriggers, saveWorkflow, setWorkflowStatus, workflowInput, type WorkflowTrigger } from "../src";

// "Deal stuck in a stage" trigger (0327): open deals nobody changed for X days, once per quiet spell.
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
  const id = await as((tx) => createPipeline(tx, { agencyId, subAccountId }, { name, stages: ["New", "Proposal"] }));
  const stages = await t.admin.select({ id: pipelineStages.id }).from(pipelineStages).where(eq(pipelineStages.pipelineId, id)).orderBy(asc(pipelineStages.position));
  return { id, stages: stages.map((s) => s.id) };
}
async function deal(p: { id: string }, stageId: string, contactId: string, quietDays: number, status: "open" | "won" = "open") {
  const [row] = await t.admin.insert(opportunities).values({ agencyId, subAccountId, pipelineId: p.id, stageId, contactId, title: "Deal", status }).returning({ id: opportunities.id });
  await quiet(row!.id, quietDays);
  return row!.id;
}
/** Backdate updated_at (the set_updated_at trigger would reset it). */
async function quiet(id: string, days: number) {
  await t.admin.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(sql`update opportunities set updated_at = now() - make_interval(days => ${days}) where id = ${id}`);
  });
}
async function listener(name: string, trigger: WorkflowTrigger) {
  const id = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "w", type: "wait", amount: 1, unit: "days" }] }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const enrolled = async (wf: string) => (await t.admin.select({ c: workflowEnrollments.contactId, ctx: workflowEnrollments.context }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf))).map((r) => r.c).sort();
const contact = async (name: string) => (await as((tx) => createContact(tx, scope(), { firstName: name, email: `${name}@example.com` }))).id;

describe("Deal stuck in a stage", () => {
  it("starts once per quiet spell for open deals in the chosen pipeline / stage", async () => {
    const sales = await pipeline("Sales");
    const other = await pipeline("Other");
    const [asha, bala, chitra, dev, esha] = [await contact("asha"), await contact("bala"), await contact("chitra"), await contact("dev"), await contact("esha")];
    const ashaDeal = await deal(sales, sales.stages[1]!, asha, 10); // stuck in Proposal for 10 days
    await deal(sales, sales.stages[1]!, bala, 3); // only 3 days
    await deal(sales, sales.stages[0]!, chitra, 30); // another stage
    await deal(other, other.stages[1]!, dev, 30); // another pipeline
    await deal(sales, sales.stages[1]!, esha, 30, "won"); // not open

    const proposal = await listener("Stuck in Proposal", { type: "opportunity_stale", pipelineId: sales.id, stageId: sales.stages[1]!, days: 7 });
    const anyDeal = await listener("Any deal quiet for 20 days", { type: "opportunity_stale", pipelineId: null, stageId: null, days: 20 });

    expect(await runStaleDealTriggers(run)).toBe(3);
    expect(await enrolled(proposal)).toEqual([asha]);
    expect(await enrolled(anyDeal)).toEqual([chitra, dev].sort());
    const [e] = await t.admin.select({ ctx: workflowEnrollments.context }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, proposal));
    expect(e!.ctx).toMatchObject({ dealId: ashaDeal, staleDeal: expect.stringContaining(ashaDeal) });

    // Not again for the same quiet spell, even once the run has ended.
    await t.admin.execute(sql`update workflow_enrollments set status = 'completed' where workflow_id = ${proposal}`);
    expect(await runStaleDealTriggers(run)).toBe(0);
    expect(await enrolled(proposal)).toEqual([asha]);

    // The deal changed, then went quiet again: it starts again.
    await quiet(ashaDeal, 8);
    expect(await runStaleDealTriggers(run)).toBe(1);
    expect((await enrolled(proposal)).length).toBe(2);

    // A contact still in the automation isn't added again.
    await quiet(ashaDeal, 9);
    expect(await runStaleDealTriggers(run)).toBe(0);
  });

  it("checks its settings", () => {
    const base = { name: "x", steps: [] };
    expect(workflowInput.safeParse({ ...base, trigger: { type: "opportunity_stale", pipelineId: null, stageId: "s", days: 7 } }).error?.issues[0]?.message).toBe("Choose the pipeline of the stage");
    expect(workflowInput.safeParse({ ...base, trigger: { type: "opportunity_stale", pipelineId: null, stageId: null, days: 0 } }).success).toBe(false);
    expect(workflowInput.parse({ ...base, trigger: { type: "opportunity_stale", pipelineId: null, stageId: null } }).trigger).toMatchObject({ days: 7 });
  });
});
