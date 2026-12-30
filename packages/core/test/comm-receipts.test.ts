import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agencyMembers, withUser, type UserTx } from "@asr/db";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createCommGroup, getCommConversation, getCommMessageInfo, editCommMessage, listCommMessages, postCommMessage, reactToCommMessage } from "../src";
import { COMM_QUOTE_MAX, commOnline, commQuoteLabel, commQuoteOf, commSeenLabel, commTick, firstUnread, newerReceipts, withReceipt, withSeen, type CommConversation, type CommMessage, type CommPerson } from "../src/comm-hub-client";

// Ticks, last seen and quotes (docs/COMM-HUB.md "Online and last seen", "Ticks and message info", "Quoted replies").
const NOW = Date.parse("2026-12-26T14:20:00Z");
const ago = (s: number) => new Date(NOW - s * 1_000).toISOString();

describe("online and last seen", () => {
  it("online within 90 seconds, else last seen in the reader's own time", () => {
    const label = (iso: string | null, timeZone = "UTC") => commSeenLabel(iso, { now: NOW, timeZone });
    expect(commOnline(ago(89), NOW)).toBe(true);
    expect(commOnline(ago(91), NOW)).toBe(false);
    expect(commOnline(null, NOW)).toBe(false);
    expect(label(ago(60))).toBe("Online");
    expect(label("2026-12-26T14:15:00Z")).toBe("Last seen today at 2:15 pm");
    expect(label("2026-12-25T18:40:00Z")).toBe("Last seen yesterday at 6:40 pm");
    expect(label("2026-12-20T18:40:00Z")).toBe("Last seen Dec 20 at 6:40 pm");
    expect(label("2025-12-25T18:40:00Z")).toBe("Last seen Dec 25, 2025 at 6:40 pm");
    // Kolkata is 5:30 ahead: the same moment is already the next day there.
    expect(label("2026-12-25T18:40:00Z", "Asia/Kolkata")).toBe("Last seen today at 12:10 am");
    expect(label(null)).toBe("Not seen yet");
  });
});

const person = (id: string, more: Partial<CommPerson> = {}): CommPerson => ({ id, name: id, label: null, current: true, online: false, ...more }) as CommPerson;
const msg = { topicId: "t", authorId: "me", createdAt: ago(600), placedAt: ago(600), readBefore: [] as string[] };

describe("ticks", () => {
  it("in a DM: sent, delivered once they were seen since, read once they read it", () => {
    const them = (seen: number | null) => [person("me"), person("a", { last_seen_at: seen === null ? null : ago(seen) })];
    expect(commTick(msg, them(null), {})).toBe("sent");
    expect(commTick(msg, them(700), {})).toBe("sent");
    expect(commTick(msg, them(500), {})).toBe("delivered");
    expect(commTick(msg, them(500), { t: { a: ago(700) } })).toBe("delivered");
    expect(commTick(msg, them(500), { t: { a: ago(500) } })).toBe("read");
    // Read in another topic isn't read here.
    expect(commTick(msg, them(500), { u: { a: ago(500) } })).toBe("delivered");
  });

  it("in a group: blue only when everyone else read it; people who left or joined later don't hold it back", () => {
    const people = [person("me"), person("a", { last_seen_at: ago(10) }), person("b", { last_seen_at: ago(10) }), person("gone", { current: false }), person("new", { since: ago(60) })];
    expect(commTick(msg, people, { t: { a: ago(500) } })).toBe("delivered");
    expect(commTick(msg, people, { t: { a: ago(500), b: ago(400) } })).toBe("read");
    expect(commTick({ ...msg, readBefore: ["b"] }, people, { t: { a: ago(500) } })).toBe("read");
    // Its own reads don't count, and alone in a chat it's just sent.
    expect(commTick(msg, [person("me")], { t: { me: ago(1) } })).toBe("sent");
  });

  it("a receipt moves markers forward only, and a slower page copy doesn't take it back", () => {
    const conv = { id: "c", people: [person("me"), person("a")], reads: { t: { a: ago(500) } } } as unknown as CommConversation;
    const next = withReceipt(conv, { user_id: "a", topic_id: "t", read_at: ago(100) });
    expect(next.reads.t!.a).toBe(ago(100));
    expect(next.people[1]!.last_seen_at).toBe(ago(100));
    expect(withReceipt(next, { user_id: "a", topic_id: "t", read_at: ago(300) }).reads.t!.a).toBe(ago(100));
    expect(withReceipt(next, { user_id: "nobody", topic_id: "t", read_at: ago(1) })).toBe(next);
    expect(newerReceipts(next, conv).reads.t!.a).toBe(ago(100));
    expect(withSeen(next, { now: ago(0), seen: { a: ago(5), nobody: ago(1) } }).people.map((p) => p.last_seen_at)).toEqual([undefined, ago(5)]);
  });
});

describe("quotes", () => {
  const m = { id: "m", topicId: "t", authorId: "a", authorName: "Asha", body: "one\n\ntwo", deleted: false, files: [] } as unknown as CommMessage;
  it("one short line, or what the files are", () => {
    expect(commQuoteLabel(commQuoteOf(m))).toBe("one two");
    expect(commQuoteOf({ ...m, body: "x".repeat(500) }).body).toHaveLength(COMM_QUOTE_MAX + 1);
    expect(commQuoteLabel(commQuoteOf({ ...m, body: "", files: [{ name: "plan.pdf", mime: "application/pdf" }] as never }))).toContain("plan.pdf");
    expect(commQuoteLabel(commQuoteOf({ ...m, deleted: true }))).toMatch(/deleted/i);
  });
});

describe("in the database", () => {
  let t: TestDb;
  let owner: string;
  let mate: string;
  const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("receipts-core-owner@example.com");
    mate = await t.createUser("receipts-core-mate@example.com");
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("a quoted reply, its ticks, info and an emoji, end to end", async () => {
    const agencyId = await as(owner, (tx) => createAgency(tx, { name: "Receipts Core" }));
    await t.admin.insert(agencyMembers).values({ agencyId, userId: mate, role: "staff" });
    const conv = await as(owner, (tx) => createCommGroup(tx, agencyId, "Pair", [owner, mate]));
    const open = (user: string) => as(user, async (tx) => (await getCommConversation(tx, conv))!);
    const topicId = (await open(owner)).topics[0]!.id;
    const long = `Shall we   ship\n\nit? ${"y".repeat(300)}`;
    const first = await as(owner, (tx) => postCommMessage(tx, { topicId, body: long }));
    const reply = await as(mate, (tx) => postCommMessage(tx, { topicId, body: "Yes", replyToId: first }));
    const messages = (await as(owner, (tx) => listCommMessages(tx, topicId, { isOperator: true }))).messages;
    const quoted = messages.find((m) => m.id === reply)!;
    expect(quoted).toMatchObject({ parentId: null, replyTo: { id: first, topicId, authorId: owner, deleted: false } });
    // The server's snippet and the one shown while sending are the same.
    expect(quoted.replyTo!.body).toBe(commQuoteOf(messages.find((m) => m.id === first)!).body);
    const c = await open(owner);
    expect(commTick(messages.find((m) => m.id === first)!, c.people, c.reads)).toBe("read"); // replying read it
    expect((await as(owner, (tx) => getCommMessageInfo(tx, first))).people).toMatchObject([{ id: mate, read: true }]);
    await as(mate, (tx) => reactToCommMessage(tx, first, "👍", true));
    await as(owner, (tx) => tx.execute(sql`select app.comm_delete_message(${first}::uuid)`));
    const after = (await as(mate, (tx) => listCommMessages(tx, topicId, { isOperator: false }))).messages.find((m) => m.id === reply)!;
    expect(after.replyTo).toMatchObject({ deleted: true, body: "" });
    await expect(as(mate, (tx) => postCommMessage(tx, { topicId, body: "Again", replyToId: first }))).rejects.toThrow(/isn't here any more/);
  });

  it("formatting typed in a message box: kept apart from the text, also in a quote; without a box, as it was typed", async () => {
    const agencyId = await as(owner, (tx) => createAgency(tx, { name: "Format Core" }));
    const conv = await as(owner, (tx) => createCommGroup(tx, agencyId, "Solo", [owner]));
    const topicId = (await as(owner, async (tx) => (await getCommConversation(tx, conv))!)).topics[0]!.id;
    const id = await as(owner, (tx) => postCommMessage(tx, { topicId, body: "Ship\n*it now* <b>x</b>", markers: true }));
    const old = await as(owner, (tx) => postCommMessage(tx, { topicId, body: "2 *stars*, as typed" }));
    const reply = await as(owner, (tx) => postCommMessage(tx, { topicId, body: "_ok_", markers: true, replyToId: id }));
    const list = async () => new Map((await as(owner, (tx) => listCommMessages(tx, topicId, { isOperator: true }))).messages.map((m) => [m.id, m]));
    const got = await list();
    expect(got.get(id)).toMatchObject({ body: "Ship\nit now <b>x</b>", format: [{ s: 5, e: 11, k: "b" }], editedAt: null });
    expect(got.get(old)).toMatchObject({ body: "2 *stars*, as typed", format: null });
    expect(got.get(reply)).toMatchObject({ body: "ok", format: [{ s: 0, e: 2, k: "i" }], replyTo: { body: "Ship it now <b>x</b>", format: [{ s: 5, e: 11, k: "b" }] } });
    expect(got.get(reply)!.replyTo).toMatchObject({ body: commQuoteOf(got.get(id)!).body, format: commQuoteOf(got.get(id)!).format });
    await as(owner, (tx) => editCommMessage(tx, id, "Ship ~later~"));
    expect((await list()).get(id)).toMatchObject({ body: "Ship later", format: [{ s: 5, e: 10, k: "s" }] });
  });
});

describe("where unread messages start", () => {
  const m = (id: string, s: number, more: object = {}) => ({ id, kind: "user" as const, authorId: "a", createdAt: ago(s), deleted: false, ...more });
  it("the first message by someone else after the last read mark, and how many", () => {
    const list = [m("1", 500), m("2", 400, { authorId: "me" }), m("3", 300, { deleted: true }), m("4", 200, { kind: "system" }), m("5", 100), m("6", 50, { authorId: "me" }), m("7", 10)];
    expect(firstUnread(list, "me", ago(450))).toEqual({ id: "5", count: 2 });
    expect(firstUnread(list, "me", ago(100))).toEqual({ id: "7", count: 1 });
    expect(firstUnread(list, "me", ago(5))).toBeNull();
    // Never opened before: everything would be unread.
    expect(firstUnread(list, "me", null)).toBeNull();
  });
});
