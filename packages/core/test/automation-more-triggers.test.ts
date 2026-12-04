import { contacts, conversations, messages, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createOpportunity,
  createPipeline,
  createSubAccount,
  createWorkflow,
  listPipelineSummaries,
  listStages,
  moveOpportunity,
  saveWorkflow,
  setOpportunityStatus,
  setWorkflowStatus,
  type WorkflowTrigger,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

async function workflow(name: string, trigger: WorkflowTrigger) {
  const id = await as(owner, (tx) => createWorkflow(tx, scope(), name));
  await as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "a", type: "wait", amount: 1, unit: "days" }], exitOn: [] }));
  await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const enrolled = async (workflowId: string) =>
  (await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, workflowId))).map((r) => r.c);

async function contact(firstName: string, tags: string[] = []) {
  const [row] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName, tags }).returning({ id: contacts.id });
  return row!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("more automation triggers", () => {
  it("deal moved to a stage, created in it, and status changes", async () => {
    await as(owner, (tx) => createPipeline(tx, scope(), { name: "Sales", stages: ["New", "Booked", "Paid"] }));
    const sales = (await as(owner, (tx) => listPipelineSummaries(tx, subAccountId))).find((p) => p.name === "Sales")!;
    const [fresh, booked] = await as(owner, (tx) => listStages(tx, subAccountId, sales.id));
    const anyMove = await workflow("Any stage", { type: "opportunity_stage_changed", pipelineId: null, stageId: null });
    const toBooked = await workflow("Booked", { type: "opportunity_stage_changed", pipelineId: sales.id, stageId: booked!.id });
    const won = await workflow("Won", { type: "opportunity_status_changed", pipelineId: sales.id, status: "won" });
    const anyStatus = await workflow("Any status", { type: "opportunity_status_changed", pipelineId: null, status: null });

    const asha = await contact("Asha");
    const deal = await as(owner, (tx) => createOpportunity(tx, scope(), { contactId: asha, pipelineId: sales.id, stageId: fresh!.id, title: "Asha" }));
    expect(await enrolled(anyMove)).toEqual([asha]);
    expect(await enrolled(toBooked)).toEqual([]);
    await as(owner, (tx) => moveOpportunity(tx, subAccountId, deal.id, booked!.id));
    expect(await enrolled(toBooked)).toEqual([asha]);
    expect(await enrolled(won)).toEqual([]);
    await as(owner, (tx) => setOpportunityStatus(tx, subAccountId, deal.id, "lost", "Too costly"));
    expect(await enrolled(won)).toEqual([]);
    expect(await enrolled(anyStatus)).toEqual([asha]);
    await as(owner, (tx) => setOpportunityStatus(tx, subAccountId, deal.id, "won"));
    expect(await enrolled(won)).toEqual([asha]);

    // A stage without its pipeline can't be saved.
    const bad = await as(owner, (tx) => createWorkflow(tx, scope(), "Bad"));
    await expect(
      as(owner, (tx) => saveWorkflow(tx, subAccountId, bad, { name: "Bad", trigger: { type: "opportunity_stage_changed", pipelineId: null, stageId: booked!.id }, steps: [], exitOn: [] })),
    ).rejects.toThrow("pipeline of the stage");
  });

  it("tag removed", async () => {
    const wf = await workflow("Unsubscribed from VIP", { type: "tag_removed", tag: "VIP" });
    const bala = await contact("Bala", ["vip", "webinar"]);
    await t.admin.update(contacts).set({ tags: ["vip"] }).where(eq(contacts.id, bala));
    expect(await enrolled(wf)).toEqual([]);
    await t.admin.update(contacts).set({ tags: [] }).where(eq(contacts.id, bala));
    expect(await enrolled(wf)).toEqual([bala]);
  });

  it("customer replied, by channel", async () => {
    const anyReply = await workflow("Any reply", { type: "customer_replied", channel: null });
    const waReply = await workflow("WhatsApp reply", { type: "customer_replied", channel: "whatsapp" });
    const chitra = await contact("Chitra");
    const [conv] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: chitra }).returning({ id: conversations.id });
    const say = (channel: string, direction = "inbound") => t.admin.insert(messages).values({ agencyId, subAccountId, conversationId: conv!.id, direction, channel, body: "hi" });
    await say("email", "outbound");
    expect(await enrolled(anyReply)).toEqual([]);
    await say("email");
    expect(await enrolled(anyReply)).toEqual([chitra]);
    expect(await enrolled(waReply)).toEqual([]);
    await say("whatsapp_qr");
    expect(await enrolled(waReply)).toEqual([chitra]);
    // Already in the run: another reply doesn't add them twice.
    await say("whatsapp");
    expect(await enrolled(waReply)).toEqual([chitra]);
  });
});
