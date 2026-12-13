import { contacts, conversations, messages, messagingChannels, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { bulkUpdateConversations, createAgency, createContact, createSubAccount, deleteConversationMessage, deleteConversations, listAuditLog, listConversations } from "../src";

/** "Delete message" / "Delete conversation" (docs/CONVERSATIONS.md "Deleting messages and conversations"). */
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let asha: string;
let ravi: string;
let imapId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const email = (from: string, body: string, id: string) =>
  server(async (tx) => (await tx.execute<{ id: string | null }>(sql`select app.record_inbound_email(${imapId}::uuid, ${from}, 'X', 'Hi', ${body}, ${id}, '[]'::jsonb) as id`))[0]!.id);
const conv = async (contactId: string) => (await t.admin.select().from(conversations).where(eq(conversations.contactId, contactId)))[0];
const bodies = async (conversationId: string) => (await t.admin.select({ body: messages.body }).from(messages).where(eq(messages.conversationId, conversationId)).orderBy(messages.createdAt)).map((m) => m.body);
const note = async (conversationId: string, body: string) =>
  (await t.admin.insert(messages).values({ agencyId, subAccountId, conversationId, direction: "note", channel: "note", body, status: "sent", sentBy: owner }).returning({ id: messages.id }))[0]!.id;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-delete" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  // Conversations, but without "Send messages".
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: viewer, role: "user", modules: ["contacts", "conversations"] });
  await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect)
    select m.id, 'conversations.send', 'deny' from public.memberships m where m.user_id = ${viewer} and m.sub_account_id = ${subAccountId}
    on conflict (membership_id, permission_key) do update set effect = 'deny'`);
  asha = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", lastName: "Rao", email: "asha@example.com" }))).id;
  ravi = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi@example.com" }))).id;
  [{ id: imapId }] = (await t.admin.insert(messagingChannels).values({ agencyId, subAccountId, kind: "imap", address: "hello@smile.in", encryptedSecret: "x" }).returning({ id: messagingChannels.id })) as [{ id: string }];
  await email("asha@example.com", "First", "<a1@example.com>");
  await email("asha@example.com", "Second", "<a2@example.com>");
  await email("ravi@example.com", "Hello from Ravi", "<r1@example.com>");
});
afterAll(async () => {
  await t?.cleanup();
});

describe("deleting messages and conversations", () => {
  it("needs \"Send messages\"", async () => {
    const c = (await conv(asha))!;
    const [m] = await t.admin.select({ id: messages.id }).from(messages).where(eq(messages.conversationId, c.id)).limit(1);
    expect(await as(viewer, (tx) => listConversations(tx, subAccountId))).toHaveLength(2); // they can see the inbox
    await expect(as(viewer, (tx) => deleteConversationMessage(tx, m!.id))).rejects.toThrow('Deleting messages needs "Send messages"');
    await expect(as(viewer, (tx) => deleteConversations(tx, subAccountId, [c.id]))).rejects.toThrow('Deleting conversations needs "Send messages"');
    // Nor straight through the table (the new restrictive delete policy).
    await as(viewer, (tx) => tx.delete(conversations).where(eq(conversations.id, c.id)));
    expect(await conv(asha)).toBeTruthy();
    expect(await bodies(c.id)).toEqual(["First", "Second"]);
  });

  it("deletes one message: the list shows what's left, unread can't exceed it, and the log says what it was", async () => {
    const c = (await conv(asha))!;
    expect(c.unreadCount).toBe(2);
    expect(c.lastMessagePreview).toBe("Hi: Second");
    const [second] = await t.admin.select({ id: messages.id }).from(messages).where(and(eq(messages.conversationId, c.id), eq(messages.body, "Second")));
    expect(await as(owner, (tx) => deleteConversationMessage(tx, second!.id))).toBe(true);
    expect(await as(owner, (tx) => deleteConversationMessage(tx, second!.id))).toBe(false); // already gone
    expect(await bodies(c.id)).toEqual(["First"]);
    const after = (await conv(asha))!;
    expect(after.lastMessagePreview).toBe("Hi: First");
    expect(after.unreadCount).toBe(1);

    const n = await note(c.id, "Wrong person");
    expect(await as(owner, (tx) => deleteConversationMessage(tx, n))).toBe(true);
    const log = await as(owner, (tx) => listAuditLog(tx, { agencyId, subAccountId }, { entityType: "messages" }));
    expect(log.map((e) => [e.action, e.label]).sort()).toEqual([
      ["delete", "Message from Asha Rao"],
      ["delete", "Note on Asha Rao"],
    ]);
    const actors = await t.admin.execute<{ actor: string; metadata: Record<string, unknown> }>(sql`select actor_user_id as actor, metadata from public.audit_log where entity_type = 'messages' and action = 'delete'`);
    expect(actors.map((a) => a.actor)).toEqual([owner, owner]);
    expect(actors.find((a) => a.metadata.direction === "inbound")!.metadata).toMatchObject({ contact_id: asha, conversation_id: c.id, channel: "email" });
    expect(log.find((e) => e.label === "Message from Asha Rao")!.summary).toMatch(/^deleted message$/i);
  });

  it("deletes conversations (also in bulk): messages gone, contacts and their other history stay; another account's ids are skipped", async () => {
    const a = (await conv(asha))!;
    const r = (await conv(ravi))!;
    await t.admin.execute(sql`insert into public.contact_notes (agency_id, sub_account_id, contact_id, body) values (${agencyId}, ${subAccountId}, ${asha}, 'VIP')`);
    const foreign = (await as(owner, (tx) => createContact(tx, { agencyId, subAccountId: otherSub, userId: owner }, { firstName: "Other" }))).id;
    const [fc] = await t.admin.insert(conversations).values({ agencyId, subAccountId: otherSub, contactId: foreign }).returning({ id: conversations.id });
    await expect(as(owner, (tx) => deleteConversations(tx, subAccountId, Array.from({ length: 201 }, () => crypto.randomUUID())))).rejects.toThrow("up to 200");

    expect(await as(owner, (tx) => deleteConversations(tx, subAccountId, [a.id, fc!.id]))).toBe(1);
    expect(await conv(asha)).toBeUndefined();
    expect(await bodies(a.id)).toEqual([]);
    expect((await conv(foreign))!.id).toBe(fc!.id); // other account untouched
    expect((await t.admin.select().from(contacts).where(eq(contacts.id, asha))).length).toBe(1);
    expect((await t.admin.execute(sql`select 1 from public.contact_notes where contact_id = ${asha}`)).length).toBe(1);
    const log = await as(owner, (tx) => listAuditLog(tx, { agencyId, subAccountId }, { entityType: "conversations", action: "delete" }));
    expect(log[0]).toMatchObject({ label: "Conversation with Asha Rao", summary: expect.stringMatching(/^deleted conversation$/i) });
    const [row] = await t.admin.execute<{ actor: string; metadata: Record<string, unknown> }>(sql`select actor_user_id as actor, metadata from public.audit_log where entity_type = 'conversations' and action = 'delete' and entity_id = ${a.id}`);
    expect(row).toMatchObject({ actor: owner, metadata: { contact_id: asha, messages: 1 } });

    // The bulk bar's other actions still work, and Ravi's thread is still there.
    expect(await as(owner, (tx) => bulkUpdateConversations(tx, subAccountId, [r.id], { action: "star" }))).toBe(1);
    expect((await as(owner, (tx) => listConversations(tx, subAccountId))).map((x) => x.id)).toEqual([r.id]);
  });

  it("a later message from the contact starts a new conversation as usual", async () => {
    await email("asha@example.com", "Are you there?", "<a3@example.com>");
    const c = (await conv(asha))!;
    expect(await bodies(c.id)).toEqual(["Are you there?"]);
    expect(c.unreadCount).toBe(1);
    expect((await as(owner, (tx) => listConversations(tx, subAccountId))).map((x) => x.contactId)).toContain(asha);
  });
});
