import { contacts, withService, withUser, workflowEvents, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, describeStep, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowProgress, type WorkflowStep } from "../src";

// Automation step "Wait until they reply, book, pay… (or time runs out)".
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

describe("Wait until", () => {
  it("carries on when they reply after the step began, or when time runs out, logging the wait once", async () => {
    const wait: WorkflowStep = { id: "w", type: "wait_until", condition: "replied", tag: "", stepId: "", amount: 2, unit: "hours" };
    expect(describeStep(wait)).toBe("Wait until they reply (at most 2 hours)");
    expect(describeStep({ ...wait, condition: "has_tag", tag: "vip", amount: 1, unit: "days" } as WorkflowStep)).toBe("Wait until they have the tag “vip” (at most 1 day)");

    const wf = await as((tx) => createWorkflow(tx, scope(), "Follow up"));
    await expect(as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "x", trigger: { type: "contact_created" }, steps: [{ ...wait, condition: "has_tag" } as WorkflowStep] }))).rejects.toThrow("Choose the tag for the “Wait until” step");
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Follow up", trigger: { type: "tag_added", tag: "never" }, steps: [wait, { id: "t", type: "add_tag", tag: "after-wait" }] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    const contact = async (name: string) => (await as((tx) => createContact(tx, scope(), { firstName: name, email: `${name}@example.com` }))).id;
    const replier = await contact("asha");
    const silent = await contact("bala");
    const [conv] = await t.admin.execute<{ id: string }>(sql`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${subAccountId}, ${replier}) returning id`);
    const reply = (at: string) => t.admin.execute(sql`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status, created_at) values (${agencyId}, ${subAccountId}, ${conv!.id}, 'inbound', 'email', 'yes please', 'delivered', ${at}::timestamptz)`);
    await reply("2026-01-01T00:00:00Z"); // an old reply doesn't count
    for (const c of [replier, silent]) await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c})`);
    const dueNow = () => t.admin.execute(sql`update workflow_enrollments set next_run_at = now() where workflow_id = ${wf} and status = 'active'`);
    const tags = async (c: string) => (await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, c)))[0]!.tags;
    const waitingRows = async () => (await t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, wf))).filter((r) => r.kind === "waiting").length;

    await runDueWorkflows(run);
    expect(await waitingRows()).toBe(2); // logged once each
    await dueNow();
    await runDueWorkflows(run);
    expect(await waitingRows()).toBe(2); // checked again, not logged again
    expect(await tags(replier)).not.toContain("after-wait");

    await reply(new Date().toISOString());
    await dueNow();
    await runDueWorkflows(run);
    expect(await tags(replier)).toContain("after-wait");
    expect(await tags(silent)).not.toContain("after-wait");

    // Two hours later the silent one carries on too.
    await dueNow();
    await runDueWorkflows(run, { now: () => new Date(Date.now() + 2 * 3_600_000 + 60_000) });
    expect(await tags(silent)).toContain("after-wait");
    const details = (await as((tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail);
    expect(details).toContain("Wait until they reply (at most 2 hours): they did");
    expect(details).toContain("Wait until they reply (at most 2 hours): time ran out");
  });
});
