import { contacts, conversations, messages, messagingChannels, socialAccounts, socialComments, subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  chatMessages,
  createAgency,
  createContact,
  createSubAccount,
  dashboardConversations,
  getConversation,
  listConversations,
  listMessageBlockedContacts,
  readChatToken,
  saveChatWidget,
  sendChatMessage,
  setContactMessagesBlocked,
  startChat,
} from "../src";

/** "Block messages from this contact" (docs/CONVERSATIONS.md "Blocking a contact"). */
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
let asha: string;
let imapId: string;
let fbId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const inbound = async (contactId: string) =>
  (await t.admin.select({ body: messages.body }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId)).where(and(eq(conversations.contactId, contactId), eq(messages.direction, "inbound")))).map((m) => m.body);
const conv = async (contactId: string) => (await t.admin.select().from(conversations).where(eq(conversations.contactId, contactId)))[0];
const email = (from: string, body: string, id: string) =>
  server(async (tx) => (await tx.execute<{ id: string | null }>(sql`select app.record_inbound_email(${imapId}::uuid, ${from}, 'Asha Rao', 'Hi', ${body}, ${id}, '[]'::jsonb) as id`))[0]!.id);
const social = (p: Record<string, string>) => server(async (tx) => (await tx.execute<{ r: Record<string, unknown> | null }>(sql`select app.social_record_inbound(${fbId}::uuid, ${JSON.stringify(p)}::jsonb) as r`))[0]!.r);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-block" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: member, role: "user", modules: ["contacts"] });
  asha = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", lastName: "Rao", email: "asha@example.com", phone: "+919876543210" }))).id;
  [{ id: imapId }] = await t.admin.insert(messagingChannels).values({ agencyId, subAccountId, kind: "imap", address: "hello@smile.in", encryptedSecret: "x", settings: { createContacts: true } }).returning({ id: messagingChannels.id }) as [{ id: string }];
  [{ id: fbId }] = await t.admin.insert(socialAccounts).values({ agencyId, subAccountId, platform: "facebook", externalId: "111", pageId: "111", name: "Smile Dental", encryptedToken: "x" }).returning({ id: socialAccounts.id }) as [{ id: string }];
});
afterAll(async () => {
  await t?.cleanup();
});

describe("blocking a contact's messages", () => {
  it("needs \"Send messages\"; a team member's own contact can't be blocked", async () => {
    await expect(as(member, (tx) => setContactMessagesBlocked(tx, asha, true))).rejects.toThrow('needs "Send messages"');
    const teamContact = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi@smile.in" }))).id;
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.team_sync', 'on', true)`);
      await tx.update(contacts).set({ teamUserId: member }).where(eq(contacts.id, teamContact));
    });
    await expect(as(owner, (tx) => setContactMessagesBlocked(tx, teamContact, true))).rejects.toThrow("someone on your team");
    expect((await t.admin.select().from(contacts).where(eq(contacts.id, asha)))[0]!.messagesBlockedAt).toBeNull();
  });

  it("before blocking, an email arrives as usual", async () => {
    expect(await email("asha@example.com", "First email", "<m1@example.com>")).toBeTruthy();
    expect(await inbound(asha)).toEqual(["First email"]);
    expect((await conv(asha))!.unreadCount).toBe(1);
  });

  it("blocks: unread cleared, a note added, the thread leaves the inbox and dashboard but still opens", async () => {
    expect(await as(owner, (tx) => setContactMessagesBlocked(tx, asha, true))).toBe(true);
    expect(await as(owner, (tx) => setContactMessagesBlocked(tx, asha, true))).toBe(false); // already blocked
    const c = await conv(asha);
    expect(c!.unreadCount).toBe(0);
    const [row] = await t.admin.select().from(contacts).where(eq(contacts.id, asha));
    expect(row!.messagesBlockedAt).toBeInstanceOf(Date);
    expect(row!.messagesBlockedBy).toBe(owner);
    const notes = await t.admin.execute<{ body: string }>(sql`select body from public.contact_notes where contact_id = ${asha}`);
    expect(notes.map((n) => n.body).join("\n")).toContain("Blocked messages from this contact");
    expect((await as(owner, (tx) => listConversations(tx, subAccountId))).map((r) => r.id)).not.toContain(c!.id);
    expect((await as(owner, (tx) => dashboardConversations(tx, subAccountId))).latest.map((r) => r.id)).not.toContain(c!.id);
    const open = await as(owner, (tx) => getConversation(tx, subAccountId, c!.id));
    expect(open!.messagesBlockedAt).toBeInstanceOf(Date);
    expect(open!.messages.map((m) => m.body)).toContain("First email"); // earlier messages stay
    expect(await as(owner, (tx) => listMessageBlockedContacts(tx, subAccountId))).toEqual([
      expect.objectContaining({ contactId: asha, name: "Asha Rao", email: "asha@example.com", blockedAt: expect.any(Date) }),
    ]);
  });

  it("while blocked, new email, chat and Facebook messages and comments are dropped; no new contact is made", async () => {
    const before = (await t.admin.select({ n: sql<number>`count(*)::int` }).from(contacts))[0]!.n;
    expect(await email("asha@example.com", "Second email", "<m2@example.com>")).toBeNull();

    const chat = await as(owner, (tx) => saveChatWidget(tx, scope(), { title: "Talk to us" }));
    const token = await withAnon(t.admin, (tx) => startChat(tx, chat, { name: "Asha Rao", email: "asha@example.com", message: "Are you open?" }));
    expect(readChatToken(chat, token)).toBeTruthy();
    // The visitor doesn't see the earlier history (the session starts now, not at the epoch).
    expect(await server((tx) => chatMessages(tx, chat, token))).toEqual([]);
    await server((tx) => sendChatMessage(tx, chat, token, "Hello?"));

    expect(await social({ kind: "dm", user_id: "900", mid: "mid.1", name: "Asha Rao", text: "DM while unknown" })).toMatchObject({ message_id: expect.any(String) });
    const fbContact = (await t.admin.execute<{ contact_id: string }>(sql`select contact_id from public.social_identities where external_user_id = '900'`))[0]!.contact_id;
    // Link the Facebook person to Asha (as a merge would), then they're blocked there too.
    await t.admin.execute(sql`update public.social_identities set contact_id = ${asha} where external_user_id = '900'`);
    expect(await social({ kind: "dm", user_id: "900", mid: "mid.2", text: "DM while blocked" })).toEqual({ duplicate: true });
    expect(await social({ kind: "comment", user_id: "900", comment_id: "222_333", post_id: "222", text: "Comment while blocked" })).toEqual({ duplicate: true });
    expect(await t.admin.select().from(socialComments).where(eq(socialComments.contactId, asha))).toEqual([]);

    expect(await inbound(asha)).toEqual(["First email"]);
    expect((await conv(asha))!.unreadCount).toBe(0);
    expect((await conv(asha))!.aiPendingAt ?? null).toBeNull();
    expect((await t.admin.select({ n: sql<number>`count(*)::int` }).from(contacts))[0]!.n).toBe(before + 1); // only the unknown Facebook person
    expect(fbContact).not.toBe(asha);
  });

  it("sending to a blocked contact still works (notes and outbound aren't dropped)", async () => {
    const c = await conv(asha);
    await t.admin.insert(messages).values({ agencyId, subAccountId, conversationId: c!.id, direction: "note", channel: "note", body: "Spam, blocked", status: "sent" });
    expect((await t.admin.select().from(messages).where(and(eq(messages.conversationId, c!.id), eq(messages.direction, "note")))).length).toBe(1);
  });

  it("WhatsApp (QR): a blocked contact's message changes nothing on their conversation; a blocked group drops the whole group", async () => {
    const [{ id: qrId }] = (await t.admin.insert(messagingChannels).values({ agencyId, subAccountId, kind: "whatsapp_qr", address: "+919000000001", encryptedSecret: "x", ownerUserId: owner }).returning({ id: messagingChannels.id })) as [{ id: string }];
    const before = (await conv(asha))!;
    const wa = (fn: "record_inbound_message" | "wa_group_inbound", ...args: string[]) =>
      server(async (tx) => (await tx.execute<{ id: string | null }>(fn === "record_inbound_message"
        ? sql`select app.record_inbound_message(${qrId}::uuid, ${args[0]}, 'Asha Rao', ${args[1]}, ${args[2]}) as id`
        : sql`select app.wa_group_inbound(${qrId}::uuid, ${args[0]}, ${args[1]}, 'Asha', ${args[2]}, ${args[3]}) as id`))[0]!.id);
    expect(await wa("record_inbound_message", "919876543210", "WhatsApp while blocked", "wamid.1")).toBeNull();
    const after = (await conv(asha))!;
    expect([after.whatsappQrChannelId, after.assignedUserId, after.updatedAt]).toEqual([before.whatsappQrChannelId, before.assignedUserId, before.updatedAt]);
    expect(before.whatsappQrChannelId).toBeNull();

    const [group] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Spam group", waGroupJid: "120363000000000001@g.us", waGroupChannelId: qrId }).returning({ id: contacts.id });
    expect(await wa("wa_group_inbound", "120363000000000001@g.us", "919876543210", "Hi group", "wamid.g1")).toBeTruthy();
    expect(await as(owner, (tx) => setContactMessagesBlocked(tx, group!.id, true))).toBe(true);
    const g = (await conv(group!.id))!;
    expect(await wa("wa_group_inbound", "120363000000000001@g.us", "919876543210", "Hi again", "wamid.g2")).toBeNull();
    expect((await conv(group!.id))!.updatedAt).toEqual(g.updatedAt);
    expect(await inbound(group!.id)).toEqual(["Asha (+919876543210): Hi group"]);
    await as(owner, (tx) => setContactMessagesBlocked(tx, group!.id, false));
  });

  it("unblocks: later messages arrive as usual; what was sent while blocked isn't brought back", async () => {
    expect(await as(owner, (tx) => setContactMessagesBlocked(tx, asha, false))).toBe(true);
    const [row] = await t.admin.select().from(contacts).where(eq(contacts.id, asha));
    expect(row!.messagesBlockedAt).toBeNull();
    expect(row!.messagesBlockedBy).toBeNull();
    expect(await email("asha@example.com", "Third email", "<m3@example.com>")).toBeTruthy();
    expect(await inbound(asha)).toEqual(["First email", "Third email"]);
    expect((await conv(asha))!.unreadCount).toBe(1);
    expect((await as(owner, (tx) => listConversations(tx, subAccountId))).map((r) => r.id)).toContain((await conv(asha))!.id);
    expect(await as(owner, (tx) => listMessageBlockedContacts(tx, subAccountId))).toEqual([]);
  });
});
