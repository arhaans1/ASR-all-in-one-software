import { contacts, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, saveWorkflow, setWorkflowStatus, workflowInput, type WorkflowTrigger } from "../src";

// "Email event" automations for hard bounces, spam complaints and unsubscribes (0332), next to first open / click.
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

async function listener(name: string, trigger: WorkflowTrigger) {
  const id = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "w", type: "wait", amount: 1, unit: "days" }] }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const enrolled = async (wf: string) => (await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf))).map((r) => r.c).sort();

let n = 0;
/** A contact and an email sent to them (an outbound message with an SES id). */
async function emailed() {
  const email = `p${++n}@example.com`;
  const contactId = (await as((tx) => createContact(tx, scope(), { firstName: `P${n}`, email }))).id;
  const [cv] = await t.admin.execute<{ id: string }>(sql`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${subAccountId}, ${contactId}) returning id`);
  const providerId = `ses-${randomUUID()}`;
  await t.admin.execute(
    sql`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status, provider_message_id) values (${agencyId}, ${subAccountId}, ${cv!.id}, 'outbound', 'email', 'Hi', 'sent', ${providerId})`,
  );
  const ses = (type: "Open" | "Bounce" | "Complaint", hard = true) => run((tx) => tx.execute(sql`select app.ses_event(${providerId}, ${type}, ${`{${email}}`}::text[], ${"no such mailbox"}, ${hard})`));
  return { contactId, ses };
}

describe("Email event: bounced, spam, unsubscribed", () => {
  it("starts on a hard bounce or a spam complaint (once per email) and on the first unsubscribe", async () => {
    const bounced = await listener("Bounced", { type: "email_event", event: "bounced", source: "any", broadcastId: null });
    const spam = await listener("Spam", { type: "email_event", event: "complained", source: "any", broadcastId: null });
    const unsub = await listener("Unsubscribed", { type: "email_event", event: "unsubscribed", source: "any", broadcastId: null });
    const opened = await listener("Opened", { type: "email_event", event: "opened", source: "any", broadcastId: null });
    const fromBroadcast = await listener("Bounced broadcast", { type: "email_event", event: "bounced", source: "broadcast", broadcastId: null });

    const a = await emailed();
    await a.ses("Bounce", false); // soft bounce: nothing
    expect(await enrolled(bounced)).toEqual([]);
    await a.ses("Bounce");
    await a.ses("Bounce"); // again for the same email: once
    expect(await enrolled(bounced)).toEqual([a.contactId]);
    expect(await enrolled(fromBroadcast)).toEqual([]); // not a broadcast email
    const [c] = await t.admin.select({ s: contacts.emailStatus }).from(contacts).where(eq(contacts.id, a.contactId));
    expect(c!.s).toBe("bounced");

    const b = await emailed();
    await b.ses("Complaint");
    await b.ses("Open");
    expect(await enrolled(spam)).toEqual([b.contactId]);
    expect(await enrolled(opened)).toEqual([b.contactId]);
    expect(await enrolled(bounced)).toEqual([a.contactId]);

    // Unsubscribing: the first time only (a spam complaint already unsubscribed b, so b doesn't start it).
    const u = await emailed();
    await run((tx) => tx.execute(sql`select app.unsubscribe_contact(${u.contactId})`));
    await run((tx) => tx.execute(sql`select app.unsubscribe_contact(${u.contactId})`));
    await run((tx) => tx.execute(sql`select app.unsubscribe_contact(${b.contactId})`));
    expect(await enrolled(unsub)).toEqual([u.contactId]);
    expect(await enrolled(spam)).toEqual([b.contactId]);
  });

  it("accepts the new events", () => {
    for (const event of ["bounced", "complained", "unsubscribed"]) {
      expect(workflowInput.safeParse({ name: "x", steps: [], trigger: { type: "email_event", event } }).success).toBe(true);
    }
    expect(workflowInput.safeParse({ name: "x", steps: [], trigger: { type: "email_event", event: "delivered" } }).success).toBe(false);
  });
});
