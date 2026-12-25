import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  archiveMyTeamChannel, commClientUnread, createAgency, createMyTeamChannel, createSubAccount, ensureCommClientConversation, getCommConversation, getCommThread, getMyTeam, listCommMessages, listCommMessagesSince,
  listMyTeamChannels, markCommRead, openMyTeamDm, postCommMessage, reactToCommMessage, renameMyTeamChannel, setMyTeamChannelMembers, startMyTeamCall, syncRoom, setRoomCamera, acceptInvite, UserFacingError,
} from "../src/index";
import { isMyTeamKind, isTeamDmKind, myTeamHref, withReaction } from "../src/comm-hub-client";

// Team Chat's My team through the server functions (docs/COMM-HUB.md "My team"); its isolation is tested table by table in
// packages/db/test/comm-my-team.test.ts.
describe("My team helpers", () => {
  it("builds the addresses the pushes use", () => {
    expect(myTeamHref("s1")).toBe("/s/s1/team-chat?tab=team");
    expect(myTeamHref("s1", { channel: "c1" })).toBe("/s/s1/team-chat?tab=team&channel=c1");
    expect(myTeamHref("s1", { user: "u1" })).toBe("/s/s1/team-chat?tab=team&with=u1");
    expect([isMyTeamKind("account_dm"), isMyTeamKind("client_dm"), isTeamDmKind("account_dm"), isTeamDmKind("account_group")]).toEqual([true, false, true, false]);
  });
  it("adds and takes back a reaction", () => {
    const one = withReaction([], "👍", "a", true);
    expect(one).toEqual([{ emoji: "👍", users: ["a"] }]);
    const two = withReaction(withReaction(one, "👍", "b", true), "👍", "b", true);
    expect(two).toEqual([{ emoji: "👍", users: ["a", "b"] }]);
    expect(withReaction(two, "👍", "a", false)).toEqual([{ emoji: "👍", users: ["b"] }]);
    expect(withReaction(one, "👍", "a", false)).toEqual([]);
    expect(withReaction(one, "🎉", "a", false)).toEqual(one);
  });
});

describe("My team through the server functions", () => {
  let t: TestDb;
  let owner: string, boss: string, asha: string, ravi: string, sub: string;
  const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
  beforeAll(async () => {
    t = await createTestDb();
    [owner, boss, asha, ravi] = await Promise.all(["owner", "boss", "asha", "ravi"].map((n) => t.createUser(`${n}@example.com`))) as [string, string, string, string];
    const agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-my-team" }));
    sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dr Mehta" }));
    for (const [userId, role] of [[boss, "admin"], [asha, "user"], [ravi, "user"]] as const) await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: sub, userId, role, modules: ["contacts"] });
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("channels, threads, reactions and unread counts", async () => {
    expect(await as(boss, (tx) => getMyTeam(tx, sub))).toMatchObject({ can_manage: true, channels: [] });
    expect(await as(owner, (tx) => getMyTeam(tx, sub))).toBeNull();
    const ch = await as(boss, (tx) => createMyTeamChannel(tx, sub, "sales", [boss, asha]));
    await expect(as(asha, (tx) => createMyTeamChannel(tx, sub, "mine", [asha]))).rejects.toThrow(UserFacingError);
    await expect(as(owner, (tx) => createMyTeamChannel(tx, sub, "peek", [owner]))).rejects.toThrow(UserFacingError);
    const conv = (await as(asha, (tx) => getCommConversation(tx, ch)))!;
    expect(conv).toMatchObject({ kind: "account_group", name: "sales", canPost: true, isOperator: false, canManageTopics: false });
    expect(conv.people.map((p) => p.side)).toEqual(["account", "account"]);
    for (const user of [ravi, owner]) expect(await as(user, (tx) => getCommConversation(tx, ch))).toBeNull();
    const topicId = conv.topics[0]!.id;
    const root = await as(boss, (tx) => postCommMessage(tx, { topicId, body: "Numbers are up" }));
    expect(await as(asha, (tx) => commClientUnread(tx, sub))).toEqual({ agency: 0, team: 1 });
    expect(await as(owner, (tx) => commClientUnread(tx, sub))).toMatchObject({ team: 0 });
    await as(asha, (tx) => markCommRead(tx, topicId));
    expect(await as(asha, (tx) => commClientUnread(tx, sub))).toEqual({ agency: 0, team: 0 });
    await as(asha, (tx) => postCommMessage(tx, { topicId, body: "Well done", parentId: root }));
    const since = new Date().toISOString();
    await as(asha, (tx) => reactToCommMessage(tx, root, "👍", true));
    await as(boss, (tx) => reactToCommMessage(tx, root, "👍", true));
    // A reaction alone brings the message again in the live feed.
    expect(await as(boss, (tx) => listCommMessagesSince(tx, topicId, since, { isOperator: false }))).toMatchObject([{ id: root, reactions: [{ emoji: "👍", users: [asha, boss] }] }]);
    expect((await as(asha, (tx) => listCommMessages(tx, topicId, { isOperator: false }))).messages).toMatchObject([{ id: root, replyCount: 1 }]);
    expect((await as(asha, (tx) => getCommThread(tx, root, { isOperator: false })))!.replies).toHaveLength(1);
    await as(boss, (tx) => renameMyTeamChannel(tx, ch, "deals"));
    await as(boss, (tx) => setMyTeamChannelMembers(tx, ch, [boss, ravi]));
    expect(await as(asha, (tx) => getCommConversation(tx, ch))).toBeNull();
    expect((await as(ravi, (tx) => getMyTeam(tx, sub)))!.channels).toMatchObject([{ name: "deals", members: 2 }]);
    await as(boss, (tx) => archiveMyTeamChannel(tx, ch));
    expect((await as(ravi, (tx) => getMyTeam(tx, sub)))!.channels).toEqual([]);
    expect(await as(boss, (tx) => listMyTeamChannels(tx, sub))).toMatchObject([{ id: ch, name: "deals", archived: true }]);
  });

  it("direct messages go by the other person's name, and a 1:1 call has cameras", async () => {
    const dm = await as(asha, (tx) => openMyTeamDm(tx, sub, ravi));
    expect(await as(ravi, (tx) => openMyTeamDm(tx, sub, asha))).toBe(dm);
    expect(await as(ravi, (tx) => getCommConversation(tx, dm))).toMatchObject({ kind: "account_dm", name: "asha", otherUserId: asha });
    expect(await as(boss, (tx) => getCommConversation(tx, dm))).toBeNull();
    const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
    const ring = await as(asha, (tx) => startMyTeamCall(tx, sub, ravi, a));
    if (!ring.ok) throw new Error(ring.message);
    await expect(as(owner, (tx) => startMyTeamCall(tx, sub, ravi, crypto.randomUUID()))).rejects.toThrow(UserFacingError);
    expect(await as(ravi, (tx) => acceptInvite(tx, ring.invite, b))).toBe(ring.room);
    await as(asha, (tx) => setRoomCamera(tx, ring.room, a, true));
    const seen = await as(ravi, (tx) => syncRoom(tx, ring.room, { session: b, muted: false, ack: [], messages: [] }));
    expect(seen).toMatchObject({ on: true, room: { kind: "direct", side: "account", canAdd: false, recording: null } });
    if (seen.on) expect(Object.fromEntries(seen.room.people.map((p) => [p.id, p.camera]))).toEqual({ [asha]: true, [ravi]: false });
    // The agency can't join by the call's id.
    expect(await as(owner, (tx) => syncRoom(tx, ring.room, { session: crypto.randomUUID(), muted: false, ack: [], messages: [] })).catch(() => ({ on: false }))).toMatchObject({ on: false });
  });

  it("an internal workspace has only the one Team Chat, also for its account-only people", async () => {
    const agencyId = (await as(owner, (tx) => tx.execute<{ id: string }>(sql`select agency_id as id from sub_accounts where id = ${sub}`)))[0]!.id;
    const internal = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "ASR HQ" }));
    await t.admin.execute(sql`update sub_accounts set kind = 'internal' where id = ${internal}`);
    for (const [userId, role] of [[boss, "admin"], [asha, "user"]] as const) await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: internal, userId, role, modules: ["contacts"] });
    for (const user of [boss, asha, owner]) expect(await as(user, (tx) => getMyTeam(tx, internal))).toBeNull();
    await expect(as(boss, (tx) => createMyTeamChannel(tx, internal, "sales", [boss, asha]))).rejects.toThrow(UserFacingError);
    await expect(as(boss, (tx) => listMyTeamChannels(tx, internal))).rejects.toThrow(UserFacingError);
    await expect(as(asha, (tx) => openMyTeamDm(tx, internal, boss))).rejects.toThrow(UserFacingError);
    await expect(as(asha, (tx) => startMyTeamCall(tx, internal, boss, crypto.randomUUID()))).rejects.toThrow(UserFacingError);
    // The shared chat works as ever.
    const chat = (await as(asha, async (tx) => getCommConversation(tx, await ensureCommClientConversation(tx, internal))))!;
    expect(chat).toMatchObject({ kind: "client", canPost: true });
    await as(boss, (tx) => postCommMessage(tx, { topicId: chat.topics[0]!.id, body: "Morning" }));
    expect(await as(asha, (tx) => commClientUnread(tx, internal))).toEqual({ agency: 1, team: 0 });
    // The same people still have My team on the client account.
    for (const user of [boss, asha]) expect(await as(user, (tx) => getMyTeam(tx, sub))).not.toBeNull();
  });
});
