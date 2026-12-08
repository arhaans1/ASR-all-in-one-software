import { contacts, memberships, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addNote, callDuration, contactActivity, createTask, setTaskDone, createAgency, createContact, createSubAccount, deleteCall, listCalls, listNotes, logCall, mergeContacts, pinNote } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let sam: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });
const contact = async (first: string) => (await as(owner, (tx) => createContact(tx, scope(), { firstName: first, email: `${first.toLowerCase()}@example.com` }))).id;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  sam = await t.createUser("sam@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([{ subAccountId, agencyId, userId: sam, role: "user", modules: ["contacts"] }]);
  // Sam sees only the contacts given to him.
  await t.admin.update(memberships).set({ dataScope: "assigned" }).where(and(eq(memberships.userId, sam), eq(memberships.subAccountId, subAccountId)));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("call log", () => {
  it("logs calls with how they went, newest first, and checks the details", async () => {
    const priya = await contact("Priya");
    const now = new Date("2026-12-07T10:00:00Z");
    await as(owner, (tx) => logCall(tx, scope(), priya, { outcome: "no_answer", calledAt: new Date("2026-12-06T09:00:00Z") }, now));
    await as(owner, (tx) => logCall(tx, scope(), priya, { direction: "inbound", outcome: "connected", durationMinutes: 4.5, notes: "Wants braces, call back Friday" }, now));
    const calls = await as(owner, (tx) => listCalls(tx, subAccountId, priya));
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ direction: "inbound", outcome: "connected", durationSeconds: 270, notes: "Wants braces, call back Friday", loggedBy: owner, loggedByName: "owner" });
    expect(calls[1]).toMatchObject({ direction: "outbound", outcome: "no_answer", durationSeconds: null, notes: null });

    await expect(as(owner, (tx) => logCall(tx, scope(), priya, { outcome: "busy", calledAt: new Date("2026-12-08T10:00:00Z") }, now))).rejects.toThrow("A call can't be logged in the future.");
    await expect(as(owner, (tx) => logCall(tx, scope(), priya, { outcome: "busy", durationMinutes: -1 }, now))).rejects.toThrow("Duration can't be negative.");
    await expect(as(owner, (tx) => logCall(tx, scope(), priya, { outcome: "hung_up" as "busy" }, now))).rejects.toThrow("Pick how the call went.");
    expect([callDuration(null), callDuration(45), callDuration(270), callDuration(3900)]).toEqual([null, "45 s", "5 min", "1 h 5 min"]);
  });

  it("follows the contact's data scope; only the person who logged a call, or an admin, deletes it", async () => {
    const ravi = await contact("Ravi");
    const hidden = await contact("Hidden");
    await t.admin.update(contacts).set({ ownerUserId: sam }).where(eq(contacts.id, ravi));
    await expect(as(sam, (tx) => logCall(tx, scope(sam), hidden, { outcome: "connected" }))).rejects.toThrow("You can't log calls for this contact.");
    const samsCall = await as(sam, (tx) => logCall(tx, scope(sam), ravi, { outcome: "voicemail" }));
    const ownersCall = await as(owner, (tx) => logCall(tx, scope(), ravi, { outcome: "connected" }));
    expect(await as(sam, (tx) => listCalls(tx, subAccountId, ravi))).toHaveLength(2);
    expect(await as(sam, (tx) => listCalls(tx, subAccountId, hidden))).toEqual([]);
    // Someone else's call: not Sam's to delete. An admin can delete Sam's.
    await expect(as(sam, (tx) => deleteCall(tx, subAccountId, ownersCall))).rejects.toThrow("Only the person who logged this call, or an admin, can delete it.");
    await as(owner, (tx) => deleteCall(tx, subAccountId, samsCall));
    expect((await as(owner, (tx) => listCalls(tx, subAccountId, ravi))).map((c) => c.id)).toEqual([ownersCall]);
  });

  it("moves calls to the contact kept when duplicates are merged", async () => {
    const keep = await contact("Keep");
    const dup = await contact("Dup");
    await as(owner, (tx) => logCall(tx, scope(), dup, { outcome: "connected", notes: "On the duplicate" }));
    await as(owner, (tx) => mergeContacts(tx, keep, [dup]));
    expect((await as(owner, (tx) => listCalls(tx, subAccountId, keep))).map((c) => c.notes)).toEqual(["On the duplicate"]);
  });
});

describe("pinned notes", () => {
  it("shows pinned notes first, most recently pinned on top, and unpins", async () => {
    const meera = await contact("Meera");
    for (const body of ["First", "Second", "Third"]) await as(owner, (tx) => addNote(tx, scope(), meera, { body }));
    const ids = Object.fromEntries((await as(owner, (tx) => listNotes(tx, subAccountId, meera))).map((n) => [n.body, n.id]));
    expect((await as(owner, (tx) => listNotes(tx, subAccountId, meera))).map((n) => n.body)).toEqual(["Third", "Second", "First"]);
    await as(owner, (tx) => pinNote(tx, subAccountId, ids.First!, true));
    await new Promise((r) => setTimeout(r, 5));
    await as(owner, (tx) => pinNote(tx, subAccountId, ids.Second!, true));
    const pinned = await as(owner, (tx) => listNotes(tx, subAccountId, meera));
    expect(pinned.map((n) => [n.body, !!n.pinnedAt])).toEqual([["Second", true], ["First", true], ["Third", false]]);
    await as(owner, (tx) => pinNote(tx, subAccountId, ids.Second!, false));
    expect((await as(owner, (tx) => listNotes(tx, subAccountId, meera))).map((n) => n.body)).toEqual(["First", "Third", "Second"]);
    await expect(as(owner, (tx) => pinNote(tx, subAccountId, "00000000-0000-4000-8000-000000000000", true))).rejects.toThrow("That note no longer exists.");
  });
});

describe("activity timeline", () => {
  it("puts calls, notes and tasks in one list, newest first, filters by kind and follows the data scope", async () => {
    const asha = await contact("Asha");
    const at = (iso: string) => new Date(iso);
    await as(owner, (tx) => logCall(tx, scope(), asha, { outcome: "connected", durationMinutes: 3, calledAt: at("2026-12-01T10:00:00Z") }, at("2026-12-07T10:00:00Z")));
    await as(owner, (tx) => addNote(tx, scope(), asha, { body: "Wants the evening slot" }));
    const task = await as(owner, (tx) => createTask(tx, scope(), asha, { title: "Send prices" }));
    await as(owner, (tx) => setTaskDone(tx, subAccountId, task, true));

    const all = await as(owner, (tx) => contactActivity(tx, subAccountId, asha));
    expect(all.map((i) => i.kind).sort()).toEqual(["call", "note", "task", "task"]);
    expect(all.at(-1)).toMatchObject({ kind: "call", title: "Outgoing call: Connected · 3 min", by: "owner" });
    expect(all.map((i) => i.title)).toEqual(expect.arrayContaining(["Task added: Send prices", "Task done: Send prices"]));
    expect(all.find((i) => i.kind === "note")).toMatchObject({ title: "Note", detail: "Wants the evening slot" });
    for (let i = 1; i < all.length; i++) expect(+all[i - 1]!.at).toBeGreaterThanOrEqual(+all[i]!.at);

    expect((await as(owner, (tx) => contactActivity(tx, subAccountId, asha, { kinds: ["call"] }))).map((i) => i.kind)).toEqual(["call"]);
    expect(await as(owner, (tx) => contactActivity(tx, subAccountId, asha, { limit: 2 }))).toHaveLength(2);
    // Sam isn't given Asha: nothing.
    expect(await as(sam, (tx) => contactActivity(tx, subAccountId, asha))).toEqual([]);
  });
});
