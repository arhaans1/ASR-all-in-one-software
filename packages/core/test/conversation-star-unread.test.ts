import { withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, countUnreadConversations, getConversation, listConversations, markConversationRead, markConversationUnread, openConversation, setConversationStarred } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("other@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  const otherAgency = await as(outsider, (tx) => createAgency(tx, { name: "Other", slug: "other" }));
  await as(outsider, (tx) => createSubAccount(tx, { agencyId: otherAgency, name: "Theirs" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("conversations: star and mark as unread", () => {
  it("stars for the team, filters by Starred, marks unread until opened; other agencies can't", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const asha = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Asha", phone: "+919800000001" }))).id;
    const ravi = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Ravi", phone: "+919800000002" }))).id;
    const a = await as(owner, (tx) => openConversation(tx, scope, asha));
    await as(owner, (tx) => openConversation(tx, scope, ravi));

    await as(owner, (tx) => setConversationStarred(tx, subAccountId, a, true));
    expect((await as(owner, (tx) => listConversations(tx, subAccountId, { status: "starred" }))).map((r) => [r.id, r.starred])).toEqual([[a, true]]);
    expect((await as(owner, (tx) => getConversation(tx, subAccountId, a)))!.starred).toBe(true);

    await as(owner, (tx) => markConversationUnread(tx, subAccountId, a));
    await as(owner, (tx) => markConversationUnread(tx, subAccountId, a)); // still 1, not 2
    expect((await as(owner, (tx) => listConversations(tx, subAccountId, { status: "unread" }))).map((r) => [r.id, r.unreadCount])).toEqual([[a, 1]]);
    // The phone's Inbox tab: how many conversations, and nothing for another agency.
    expect(await as(owner, (tx) => countUnreadConversations(tx, subAccountId))).toBe(1);
    expect(await as(outsider, (tx) => countUnreadConversations(tx, subAccountId))).toBe(0);
    await as(owner, (tx) => markConversationRead(tx, subAccountId, a));
    expect(await as(owner, (tx) => listConversations(tx, subAccountId, { status: "unread" }))).toEqual([]);
    expect(await as(owner, (tx) => countUnreadConversations(tx, subAccountId))).toBe(0);

    await as(owner, (tx) => setConversationStarred(tx, subAccountId, a, false));
    expect(await as(owner, (tx) => listConversations(tx, subAccountId, { status: "starred" }))).toEqual([]);

    // Someone from another agency can't see the thread, so nothing changes.
    await expect(as(outsider, (tx) => setConversationStarred(tx, subAccountId, a, true))).rejects.toThrow("Conversation not found");
    await expect(as(outsider, (tx) => markConversationUnread(tx, subAccountId, a))).rejects.toThrow("Conversation not found");
    expect((await as(owner, (tx) => getConversation(tx, subAccountId, a)))!).toMatchObject({ starred: false, unreadCount: 0 });
  });
});
