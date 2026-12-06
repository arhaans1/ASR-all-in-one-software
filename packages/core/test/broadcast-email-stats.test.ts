import { messages, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { broadcastEmailStats, createAgency, createContact, createSubAccount } from "../src";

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

    const stats = await as(owner, (tx) => broadcastEmailStats(tx, subAccountId, b!.id));
    expect(stats).toEqual({ sent: 5, delivered: 3, opened: 2, clicked: 1, bounced: 1, unsubscribed: 1 });
    const [again] = await t.admin.select().from(messages).where(eq(messages.id, asha.messageId));
    expect(again!.openedAt).toEqual(first!.openedAt);

    // Someone without access to the account sees nothing.
    const stranger = await t.createUser("stranger@example.com");
    expect(await as(stranger, (tx) => broadcastEmailStats(tx, subAccountId, b!.id))).toMatchObject({ sent: 0 });
  });
});
