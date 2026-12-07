import { conversations, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { bulkUpdateConversations, createAgency, createContact, createSubAccount, parseConversationBulkAction } from "../src";

let t: TestDb;
let owner: string;
let agent: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const ids: string[] = [];
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const rows = () => t.admin.select({ id: conversations.id, unread: conversations.unreadCount, status: conversations.status, starred: conversations.starred, assigned: conversations.assignedUserId }).from(conversations).where(inArray(conversations.id, ids)).orderBy(conversations.createdAt);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agent = await t.createUser("agent@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: agent, role: "user", modules: ["conversations"] });
  const scope = { agencyId, subAccountId, userId: owner };
  for (const name of ["Asha", "Ravi", "Meera"]) {
    const contact = await as(owner, (tx) => createContact(tx, scope, { firstName: name }));
    const [c] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: contact.id, unreadCount: 2 }).returning({ id: conversations.id });
    ids.push(c!.id);
  }
});

afterAll(async () => {
  await t?.cleanup();
});

describe("inbox bulk actions", () => {
  it("marks read / unread, closes and reopens, stars and assigns the ticked conversations only", async () => {
    const two = ids.slice(0, 2);
    expect(await as(owner, (tx) => bulkUpdateConversations(tx, subAccountId, two, { action: "read" }))).toBe(2);
    expect((await rows()).map((r) => r.unread)).toEqual([0, 0, 2]);
    await as(owner, (tx) => bulkUpdateConversations(tx, subAccountId, ids, { action: "unread" }));
    expect((await rows()).map((r) => r.unread)).toEqual([1, 1, 2]);
    await as(owner, (tx) => bulkUpdateConversations(tx, subAccountId, two, { action: "close" }));
    expect((await rows()).map((r) => r.status)).toEqual(["closed", "closed", "open"]);
    await as(owner, (tx) => bulkUpdateConversations(tx, subAccountId, [ids[0]!], { action: "reopen" }));
    expect((await rows()).map((r) => r.status)).toEqual(["open", "closed", "open"]);
    await as(owner, (tx) => bulkUpdateConversations(tx, subAccountId, [...two, ids[0]!], { action: "star" }));
    expect((await rows()).map((r) => r.starred)).toEqual([true, true, false]);
    await as(owner, (tx) => bulkUpdateConversations(tx, subAccountId, ids, { action: "assign", userId: agent }));
    expect((await rows()).map((r) => r.assigned)).toEqual([agent, agent, agent]);
    await as(agent, (tx) => bulkUpdateConversations(tx, subAccountId, [ids[2]!], { action: "assign", userId: null }));
    expect((await rows()).map((r) => r.assigned)).toEqual([agent, agent, null]);
  });

  it("refuses people outside the account, empty picks and outsiders", async () => {
    await expect(as(owner, (tx) => bulkUpdateConversations(tx, subAccountId, ids, { action: "assign", userId: outsider }))).rejects.toThrow("doesn't work in this account");
    await expect(as(owner, (tx) => bulkUpdateConversations(tx, subAccountId, [], { action: "read" }))).rejects.toThrow("Tick at least one");
    expect(await as(outsider, (tx) => bulkUpdateConversations(tx, subAccountId, ids, { action: "close" }))).toBe(0);
  });

  it("reads the menu's values", () => {
    expect(parseConversationBulkAction("close")).toEqual({ action: "close" });
    expect(parseConversationBulkAction("assign:")).toEqual({ action: "assign", userId: null });
    expect(parseConversationBulkAction(`assign:${ids[0]}`)).toEqual({ action: "assign", userId: ids[0] });
    expect(parseConversationBulkAction("assign:nope")).toBeNull();
    expect(parseConversationBulkAction("delete")).toBeNull();
  });
});
