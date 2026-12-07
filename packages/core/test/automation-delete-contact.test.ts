import { contacts, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, describeStep, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowProgress, type SimpleStep, type WorkflowStep } from "../src";

// Automation step "Delete contact" (GHL's "Delete contact" action).
let t: TestDb;
let owner: string;
let helper: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  helper = await t.createUser("helper@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: helper, role: "user", modules: ["automations"] });
});

afterAll(async () => {
  await t?.cleanup();
});

const del: SimpleStep = { id: "del", type: "delete_contact" };
const tag = (id: string, name: string): SimpleStep => ({ id, type: "add_tag", tag: name });

describe("Delete contact step", () => {
  it("must be the last step of its list, and only people who can delete contacts can save it", async () => {
    expect(describeStep(del)).toBe("Delete contact");
    const scope = { agencyId, subAccountId, userId: owner };
    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "Clean up"));
    const save = (userId: string, steps: WorkflowStep[]) => as(userId, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Clean up", trigger: { type: "tag_added", tag: "spam" }, steps }));

    await expect(save(owner, [del, tag("t", "after")])).rejects.toThrow("“Delete contact” must be the last step");
    await expect(
      save(owner, [{ id: "if", type: "if_else", condition: "has_tag", tag: "spam", field: "", value: "", yes: [del, tag("t", "after")], no: [] }, tag("t2", "x")]),
    ).rejects.toThrow("“Delete contact” must be the last step");
    // Last in a branch is fine: the other branch carries on.
    await save(owner, [{ id: "if", type: "if_else", condition: "has_tag", tag: "spam", field: "", value: "", yes: [tag("t", "deleting"), del], no: [] }, tag("t2", "kept")]);
    await expect(save(helper, [del])).rejects.toThrow("Only people who can delete contacts can add a “Delete contact” step.");
  });

  it("deletes the contact, ends the run and cancels their other runs", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const waiting = await as(owner, (tx) => createWorkflow(tx, scope, "Nurture"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, waiting, { name: "Nurture", trigger: { type: "tag_added", tag: "nurture" }, steps: [{ id: "w", type: "wait", amount: 3, unit: "days" }, tag("n", "nurtured")] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, waiting, "active"));
    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "Remove spam"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Remove spam", trigger: { type: "tag_added", tag: "spam" }, steps: [tag("t", "spam-checked"), del] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    const c = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Spam", email: "spam@example.com" }))).id;
    const keep = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Kavya", email: "kavya@example.com" }))).id;
    const enroll = (w: string, contactId: string) => t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${w}, ${contactId})`);
    await enroll(waiting, c);
    await runDueWorkflows(run);

    await enroll(wf, c);
    await runDueWorkflows(run);
    expect(await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, c))).toEqual([]);
    expect(await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, keep))).toHaveLength(1);
    const runs = await t.admin.execute<{ workflow_id: string; status: string }>(sql`select workflow_id, status from workflow_enrollments where contact_id = ${c}`);
    expect(Object.fromEntries(runs.map((r) => [r.workflow_id, r.status]))).toEqual({ [wf]: "completed", [waiting]: "cancelled" });
    expect((await as(owner, (tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail)).toContain("Delete contact: done (the contact was deleted)");
  });
});
