import { contactNotes, contacts, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, describeStep, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowProgress, type WorkflowStep } from "../src";

// Automation step "Set Do not disturb" (GHL's "Set contact DND").
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Set Do not disturb", () => {
  it("turns DND on or off for the chosen channels, notes it on the contact, and skips when nothing changes", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const on: WorkflowStep = { id: "on", type: "set_dnd", channels: ["whatsapp"], on: true };
    const off: WorkflowStep = { id: "off", type: "set_dnd", channels: ["email", "whatsapp"], on: false };
    expect(describeStep(on)).toBe("Do not disturb on for WhatsApp");
    expect(describeStep(off)).toBe("Do not disturb off for email and WhatsApp");

    const wf = await as((tx) => createWorkflow(tx, scope, "Opt-out"));
    await expect(as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "x", trigger: { type: "contact_created" }, steps: [{ ...on, channels: [] }] }))).rejects.toThrow("Pick email, WhatsApp or both");
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Opt-out", trigger: { type: "tag_added", tag: "never" }, steps: [on] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const offWf = await as((tx) => createWorkflow(tx, scope, "Opt back in"));
    await as((tx) => saveWorkflow(tx, subAccountId, offWf, { name: "Opt back in", trigger: { type: "tag_added", tag: "never2" }, steps: [off] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, offWf, "active"));

    const c = (await as((tx) => createContact(tx, scope, { firstName: "Nila", email: "nila@example.com" }))).id;
    await t.admin.execute(sql`update contacts set dnd_channels = '{email}' where id = ${c}`);
    const enroll = (w: string) => t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${w}, ${c})`);
    const dnd = async () => (await t.admin.select({ d: contacts.dndChannels }).from(contacts).where(eq(contacts.id, c)))[0]!.d;
    const notes = async () => (await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, c))).map((n) => n.body);

    await enroll(wf);
    await runDueWorkflows(run);
    expect(await dnd()).toEqual(["email", "whatsapp"]);
    expect(await notes()).toEqual(["Do not disturb turned on for WhatsApp by the automation “Opt-out”."]);

    await enroll(wf); // already on: skipped, no second note
    await runDueWorkflows(run);
    expect(await notes()).toHaveLength(1);
    expect((await as((tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail)).toContain("Do not disturb on for WhatsApp: it already was");

    await enroll(offWf);
    await runDueWorkflows(run);
    expect(await dnd()).toEqual([]);
    expect(await notes()).toContain("Do not disturb turned off for email and WhatsApp by the automation “Opt back in”.");
  });
});
