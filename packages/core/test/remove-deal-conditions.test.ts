import { communityMembers, opportunities, withService, withUser, workflowEvents, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCommunity,
  createContact,
  createOpportunity,
  createPipeline,
  createSubAccount,
  createWorkflow,
  describeStep,
  listPipelineSummaries,
  listStages,
  runDueWorkflows,
  saveWorkflow,
  setOpportunityStatus,
  setWorkflowStatus,
  type WorkflowStep,
} from "../src";
import { stepSchema } from "../src/workflow-schema";

// Step "Remove deal"; If / else "they're in a community" and "they have a deal that's open / won / lost / abandoned" (0341).
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let sales: string;
let support: string;
let salesNew: string;
let supportNew: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Studio" }));
  await as((tx) => createPipeline(tx, scope(), { name: "Sales", stages: ["New", "Paid"], allowDuplicateDeals: true }));
  await as((tx) => createPipeline(tx, scope(), { name: "Support", stages: ["New", "Done"], allowDuplicateDeals: true }));
  const all = await as((tx) => listPipelineSummaries(tx, subAccountId));
  sales = all.find((p) => p.name === "Sales")!.id;
  support = all.find((p) => p.name === "Support")!.id;
  salesNew = (await as((tx) => listStages(tx, subAccountId, sales)))[0]!.id;
  supportNew = (await as((tx) => listStages(tx, subAccountId, support)))[0]!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

let n = 0;
const contact = async () => (await as((tx) => createContact(tx, scope(), { firstName: `D${++n}`, email: `d${n}-rm@example.com` }))).id;
const deal = (c: string, pipeline: string, stage: string, title: string) => as((tx) => createOpportunity(tx, scope(), { contactId: c, pipelineId: pipeline, stageId: stage, title }, undefined, { allowDuplicate: true }));
const deals = async (c: string) => (await t.admin.select({ title: opportunities.title }).from(opportunities).where(eq(opportunities.contactId, c))).map((r) => r.title).sort();

async function runSteps(c: string, steps: WorkflowStep[]) {
  const wf = await as((tx) => createWorkflow(tx, scope(), `Run ${++n}`));
  await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: `Run ${n}`, trigger: { type: "tag_added", tag: `t${n}` }, steps }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  await t.admin.execute(sql`select app.enroll_contact(${subAccountId}, ${c}, 'tag_added', null, ${`t${n}`})`);
  await runDueWorkflows(run);
  await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "paused"));
  return (await t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, wf)).orderBy(asc(workflowEvents.createdAt)))
    .filter((e) => e.kind !== "enrolled" && e.kind !== "completed")
    .map((e) => [e.kind, e.detail]);
}

describe("Remove deal step", () => {
  it("removes the latest deal (in a pipeline or any), all of them, or only open ones; skips when there's none", async () => {
    const c = await contact();
    const won = await deal(c, sales, salesNew, "Sales won");
    await as((tx) => setOpportunityStatus(tx, subAccountId, won.id, "won"));
    await deal(c, sales, salesNew, "Sales open");
    await deal(c, support, supportNew, "Support 1");
    await deal(c, support, supportNew, "Support 2");

    expect(await runSteps(c, [{ id: "a", type: "remove_opportunity", pipelineId: support, all: false, openOnly: false }])).toEqual([["step", "Remove their latest deal: 1 deal removed"]]);
    expect(await deals(c)).toEqual(["Sales open", "Sales won", "Support 1"]);
    expect(await runSteps(c, [{ id: "a", type: "remove_opportunity", pipelineId: sales, all: true, openOnly: true }])).toEqual([["step", "Remove all their open deals: 1 deal removed"]]);
    expect(await deals(c)).toEqual(["Sales won", "Support 1"]);
    expect(await runSteps(c, [{ id: "a", type: "remove_opportunity", pipelineId: "", all: true, openOnly: false }])).toEqual([["step", "Remove all their deals: 2 deals removed"]]);
    expect(await deals(c)).toEqual([]);
    expect(await runSteps(c, [{ id: "a", type: "remove_opportunity", pipelineId: "", all: false, openOnly: false }])).toEqual([["skipped", "Remove their latest deal: no deal"]]);
    // Another contact's deals are never touched.
    const other = await contact();
    await deal(other, sales, salesNew, "Theirs");
    await runSteps(c, [{ id: "a", type: "remove_opportunity", pipelineId: "", all: true, openOnly: false }]);
    expect(await deals(other)).toEqual(["Theirs"]);
  });

  it("validates, and only the service role runs it", async () => {
    expect(stepSchema.parse({ id: "s", type: "remove_opportunity" })).toEqual({ id: "s", type: "remove_opportunity", pipelineId: "", all: false, openOnly: false });
    expect(stepSchema.safeParse({ id: "s", type: "remove_opportunity", pipelineId: "nope" }).success).toBe(false);
    const fn = "app.workflow_remove_opportunity(uuid, uuid, boolean, boolean)";
    const [g] = await t.admin.execute<{ a: boolean; n: boolean; s: boolean }>(
      sql`select has_function_privilege('authenticated', ${fn}, 'execute') as a, has_function_privilege('anon', ${fn}, 'execute') as n, has_function_privilege('app_service', ${fn}, 'execute') as s`,
    );
    expect(g).toEqual({ a: false, n: false, s: true });
  });
});

describe("If / else: community and deal status", () => {
  it("checks community membership and a deal's status (in a pipeline or any)", async () => {
    const step = (condition: string, field = "", value = "") => ({ id: "c", type: "if_else", condition, tag: "", field, value, yes: [], no: [] }) as WorkflowStep;
    expect(describeStep(step("has_community"))).toBe("If they're in the community");
    expect(describeStep(step("deal_status", sales, "won"))).toBe("If they have a won deal in the pipeline");
    expect(describeStep(step("deal_status", "", "open"))).toBe("If they have an open deal");

    const wf = await as((tx) => createWorkflow(tx, scope(), "Checks"));
    const save = (s: WorkflowStep) => as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Checks", trigger: { type: "contact_created" }, steps: [s] }));
    await expect(save(step("has_community", ""))).rejects.toThrow("Choose the community");
    await expect(save(step("deal_status", "", ""))).rejects.toThrow("Choose the deal status");
    await expect(save(step("deal_status", "nope", "won"))).rejects.toThrow("Choose the deal status");

    const vip = await as((tx) => createCommunity(tx, scope(), "VIP"));
    const club = await as((tx) => createCommunity(tx, scope(), "Club"));
    const c = await contact();
    await t.admin.insert(communityMembers).values({ agencyId, subAccountId, communityId: vip, contactId: c });
    const d = await deal(c, sales, salesNew, "Course");
    await as((tx) => setOpportunityStatus(tx, subAccountId, d.id, "won"));
    const [e] = await t.admin.execute<{ id: string }>(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c}) returning id`);
    const check = async (kind: string, field: string, value = "") =>
      (await run((tx) => tx.execute<{ ok: boolean }>(sql`select app.workflow_check(${e!.id}, ${kind}, '', ${field}, ${value}) as ok`)))[0]!.ok;

    expect(await check("has_community", vip)).toBe(true);
    expect(await check("has_community", club)).toBe(false);
    expect(await check("deal_status", "", "won")).toBe(true);
    expect(await check("deal_status", sales, "won")).toBe(true);
    expect(await check("deal_status", support, "won")).toBe(false);
    expect(await check("deal_status", "", "open")).toBe(false);
    // Removed from the community: no longer counts.
    await t.admin.update(communityMembers).set({ status: "removed" }).where(eq(communityMembers.contactId, c));
    expect(await check("has_community", vip)).toBe(false);
  });
});
