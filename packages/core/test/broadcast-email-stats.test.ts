import { messages, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { broadcastEmailStats, createAgency, createContact, createSubAccount, createWorkflow, saveWorkflow, setWorkflowStatus } from "../src";

// Email broadcast results: opens and clicks recorded by ses_event (messages.opened_at / clicked_at).
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Broadcast email stats", () => {
  it("counts delivered, opened, clicked, bounced and unsubscribed for the broadcast's emails", async () => {
    const [b] = await t.admin.execute<{ id: string }>(
      sql`insert into broadcasts (agency_id, sub_account_id, name, subject, body, status) values (${agencyId}, ${subAccountId}, 'Diwali offer', 'Offer', 'Hi', 'sent') returning id`,
    );
    const send = async (name: string, status = "sent") => {
      const contactId = (await as(owner, (tx) => createContact(tx, scope(), { firstName: name, email: `${name}@example.com` }))).id;
      const [conv] = await t.admin.execute<{ id: string }>(sql`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${subAccountId}, ${contactId}) returning id`);
      const [m] = await t.admin.execute<{ id: string }>(
        sql`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status, provider_message_id) values (${agencyId}, ${subAccountId}, ${conv!.id}, 'outbound', 'email', 'Offer', 'Hi', ${status}, ${`ses-${name}`}) returning id`,
      );
      await t.admin.execute(sql`insert into broadcast_recipients (agency_id, sub_account_id, broadcast_id, contact_id, email, status, message_id) values (${agencyId}, ${subAccountId}, ${b!.id}, ${contactId}, ${`${name}@example.com`}, 'sent', ${m!.id})`);
      return { contactId, messageId: m!.id };
    };
    const event = (name: string, type: string, hard = false) =>
      run((tx) => tx.execute(sql`select app.ses_event(${`ses-${name}`}, ${type}, ${`{${name}@example.com}`}::text[], ${hard ? "General" : null}, ${hard})`));

    // "Email opened or link clicked" automations: any email opened, and clicks in this broadcast only.
    const workflow = async (name: string, trigger: { type: "email_event"; event: "opened" | "clicked"; broadcastId: string | null }) => {
      const id = await as(owner, (tx) => createWorkflow(tx, scope(), name));
      await as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "w", type: "wait", amount: 1, unit: "days" }] }));
      await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
      return id;
    };
    const opened = await workflow("Opened", { type: "email_event", event: "opened", broadcastId: null });
    const clicked = await workflow("Clicked this offer", { type: "email_event", event: "clicked", broadcastId: b!.id });
    const otherBroadcast = await workflow("Clicked another", { type: "email_event", event: "clicked", broadcastId: "00000000-0000-4000-8000-000000000000" });
    const enrolled = async (wf: string) => (await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf))).map((r) => r.c).sort();

    const asha = await send("asha", "delivered");
    await send("bala", "delivered");
    await send("chitra");
    const dev = await send("dev", "delivered");
    await send("esha");

    await event("asha", "Open");
    await event("asha", "Open"); // a second open changes nothing
    const [first] = await t.admin.select().from(messages).where(eq(messages.id, asha.messageId));
    expect(first).toMatchObject({ status: "read", openedAt: expect.any(Date), clickedAt: null });
    await event("bala", "Click"); // a click means it was opened too
    await event("chitra", "Bounce", true);
    await t.admin.execute(sql`update contacts set unsubscribed_at = now() + interval '1 minute' where id = ${dev.contactId}`);

    const bala = (await t.admin.execute<{ contact_id: string }>(sql`select cv.contact_id from messages m join conversations cv on cv.id = m.conversation_id where m.provider_message_id = 'ses-bala'`))[0]!.contact_id;
    expect(await enrolled(opened)).toEqual([asha.contactId, bala].sort()); // a click counts as opened; asha's second open didn't add again
    expect(await enrolled(clicked)).toEqual([bala]);
    expect(await enrolled(otherBroadcast)).toEqual([]);
    await t.admin.execute(sql`update workflow_enrollments set status = 'completed' where workflow_id = ${clicked}`);
    await event("bala", "Click"); // only the first click starts it
    expect(await enrolled(clicked)).toEqual([bala]);

    const stats = await as(owner, (tx) => broadcastEmailStats(tx, subAccountId, b!.id));
    expect(stats).toEqual({ sent: 5, delivered: 3, opened: 2, clicked: 1, bounced: 1, unsubscribed: 1 });
    const [again] = await t.admin.select().from(messages).where(eq(messages.id, asha.messageId));
    expect(again!.openedAt).toEqual(first!.openedAt);

    // Someone without access to the account sees nothing.
    const stranger = await t.createUser("stranger@example.com");
    expect(await as(stranger, (tx) => broadcastEmailStats(tx, subAccountId, b!.id))).toMatchObject({ sent: 0 });
  });
});
