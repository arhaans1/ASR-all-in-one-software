import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agencyMembers, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  acceptInvite, addToCall, createAgency, createSubAccount, ensureCommClientConversation, getCallAvailability, getCommConversation, getWorkspaceTeam, incomingInvites, joinHuddle, leaveRoom, listCommClientDms, listInvitees,
  listWorkspaceCalls, openCommClientDm, startWorkspaceCall, syncRoom, UserFacingError,
} from "../src/index";
import { describeWorkspaceCall, type WorkspaceCall } from "../src/comm-calls-client";

// Team Chat on the agency's own workspace (docs/COMM-HUB.md "Internal workspaces") through the server functions; who may
// do what is tested in packages/db/test/comm-workspace.test.ts.
describe("how a workspace's calls read", () => {
  const person = (id: string, name: string, state: string, joined = state === "left" || state === "joined") => ({ id, name, state, joined });
  const base: WorkspaceCall = { id: "c", kind: "direct", startedBy: "me", createdAt: "2026-12-25T10:00:00Z", endedAt: "2026-12-25T10:05:00Z", mine: "left", durationS: 65, people: [person("me", "Me Myself", "left"), person("a", "Asha Rao", "left")] };
  const read = (c: Partial<WorkspaceCall>) => { const d = describeWorkspaceCall({ ...base, ...c }, "me"); return [d.title, d.detail, d.missed]; };
  it("1:1 calls", () => {
    expect(read({})).toEqual(["You called Asha", "1:05", false]);
    expect(read({ startedBy: "a" })).toEqual(["Asha called you", "1:05", false]);
    expect(read({ durationS: null, people: [base.people[0]!, person("a", "Asha Rao", "missed")] })).toEqual(["You called Asha", "No answer", false]);
    expect(read({ durationS: null, people: [base.people[0]!, person("a", "Asha Rao", "declined")] })).toEqual(["You called Asha", "Declined", false]);
    expect(read({ startedBy: "a", mine: "missed", durationS: null, people: [base.people[1]!, person("me", "Me Myself", "missed")] })).toEqual(["Missed call from Asha", "Missed", true]);
    expect(read({ startedBy: "a", mine: "declined", durationS: null, people: [base.people[1]!, person("me", "Me Myself", "declined")] })).toEqual(["Asha called you", "Declined", false]);
  });
  it("group calls and huddles name who was on them", () => {
    const three = [...base.people, person("b", "Ben K", "left"), person("c", "Cara", "missed")];
    expect(read({ kind: "group", people: three })).toEqual(["Group call with Asha and Ben", "1:05", false]);
    expect(read({ kind: "group", endedAt: null, durationS: null, mine: "joined", people: three })).toEqual(["Group call with Asha and Ben", "On now", false]);
    expect(read({ kind: "group", durationS: null, people: [base.people[0]!, person("a", "Asha Rao", "missed"), person("b", "Ben K", "declined")] })).toEqual(["Group call with Asha and Ben", "No answer", false]);
    expect(read({ kind: "group", startedBy: "a", mine: "missed", people: [person("a", "Asha Rao", "left"), person("b", "Ben K", "left"), person("me", "Me Myself", "missed")] })).toEqual(["Missed group call from Asha", "Missed", true]);
    expect(read({ kind: "huddle", people: three })).toEqual(["Huddle with Asha and Ben", "1:05", false]);
    expect(read({ kind: "huddle", durationS: null, people: [base.people[0]!] })).toEqual(["Huddle", "Nobody joined", false]);
  });
});

describe("a workspace's team through the server functions", () => {
  let t: TestDb;
  let owner: string, staff: string, asha: string, ben: string, cara: string, work: string, acme: string;
  const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
  beforeAll(async () => {
    t = await createTestDb();
    [owner, staff, asha, ben, cara] = await Promise.all(["owner", "staff", "asha", "ben", "cara"].map((n) => t.createUser(`${n}@example.com`))) as [string, string, string, string, string];
    const agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-workspace" }));
    work = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "ASR" }));
    acme = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Acme" }));
    await t.admin.execute(sql`update sub_accounts set kind = 'internal' where id = ${work}`);
    await t.admin.insert(agencyMembers).values({ agencyId, userId: staff, role: "staff" });
    for (const userId of [asha, ben, cara]) await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: work, userId, role: "user", modules: ["contacts"] });
    await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: acme, userId: asha, role: "admin", modules: ["contacts"] });
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("lists only the people added to it, and has no Account Manager", async () => {
    const chat = (await as(asha, async (tx) => getCommConversation(tx, await ensureCommClientConversation(tx, work))))!;
    expect(chat).toMatchObject({ kind: "client", internal: true });
    expect(chat.people.map((p) => [p.id, p.side]).sort()).toEqual([[asha, "account"], [ben, "account"], [cara, "account"]].sort());
    expect((await as(asha, (tx) => getWorkspaceTeam(tx, work)))!.people.map((p) => p.id).sort()).toEqual([asha, ben, cara].sort());
    expect((await as(asha, (tx) => listCommClientDms(tx, work))).map((p) => p.user_id).sort()).toEqual([ben, cara].sort());
    expect(await as(asha, (tx) => getCallAvailability(tx, work))).toBeNull();
    await expect(as(asha, (tx) => openCommClientDm(tx, work, staff))).rejects.toThrow(UserFacingError);
    // The client account next to it is as it was.
    const client = (await as(asha, async (tx) => getCommConversation(tx, await ensureCommClientConversation(tx, acme))))!;
    expect(client).toMatchObject({ internal: false });
    expect(client.people.map((p) => p.side).sort()).toEqual(["agency", "agency", "client"]);
    expect(await as(asha, (tx) => getWorkspaceTeam(tx, acme))).toBeNull();
    expect(await as(asha, (tx) => getCallAvailability(tx, acme))).not.toBeNull();
  });

  it("a 1:1 call, a third person added with +, a huddle, and the history", async () => {
    const [a, b, c] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const beat = (session: string) => ({ session, muted: false, ack: [], messages: [] });
    await expect(as(asha, (tx) => startWorkspaceCall(tx, work, [staff], a))).rejects.toThrow(UserFacingError);
    const ring = await as(asha, (tx) => startWorkspaceCall(tx, work, [ben], a));
    if (!ring.ok) throw new Error(ring.message);
    // Busy: said, not thrown.
    expect(await as(cara, (tx) => startWorkspaceCall(tx, work, [asha, ben], c))).toEqual({ ok: false, message: expect.stringContaining("other calls") });
    await as(ben, (tx) => acceptInvite(tx, ring.invites[0]!, b));
    expect((await as(ben, (tx) => listInvitees(tx, { callId: null, roomId: ring.room }))).map((p) => [p.id, p.side])).toEqual([[cara, "account"]]);
    expect(await as(ben, (tx) => addToCall(tx, { callId: null, roomId: ring.room }, cara))).toMatchObject({ ok: true, room: ring.room });
    const [invite] = await as(cara, (tx) => incomingInvites(tx));
    expect(invite).toMatchObject({ kind: "group", side: "account", from: { id: ben } });
    await as(cara, (tx) => acceptInvite(tx, invite!.id, c));
    expect(await as(asha, (tx) => syncRoom(tx, ring.room, beat(a)))).toMatchObject({ on: true, room: { kind: "group", canAdd: true, people: [{ id: asha }, { id: ben }, { id: cara }] } });
    for (const [u, s] of [[asha, a], [ben, b], [cara, c]] as const) await as(u, (tx) => leaveRoom(tx, ring.room, s));
    const main = await as(asha, (tx) => ensureCommClientConversation(tx, work));
    const room = await as(ben, (tx) => joinHuddle(tx, main, b));
    expect(await as(cara, (tx) => joinHuddle(tx, main, c))).toBe(room);
    expect((await as(cara, (tx) => listWorkspaceCalls(tx, work))).map((x) => [x.kind, x.mine])).toEqual([["huddle", "joined"], ["group", "left"]]);
    expect((await as(asha, (tx) => listWorkspaceCalls(tx, work))).map((x) => x.kind)).toEqual(["group"]);
    await expect(as(asha, (tx) => listWorkspaceCalls(tx, acme))).rejects.toThrow(UserFacingError);
  });
});
