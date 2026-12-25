import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { agencyMembers, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Team Chat on the agency's own workspaces, `sub_accounts.kind = 'internal'` (1520, docs/COMM-HUB.md "Internal
 * workspaces"): only the people added to the workspace itself are on its team, they message and call each other (1:1,
 * groups people are added to, huddles), and there's no Account Manager to call. Client accounts stay as they were.
 */

let t: TestDb;
// owner and staff: the agency-wide team, not added. ops: agency-wide, and added to the workspace.
const PEOPLE = ["owner", "staff", "ops", "asha", "ben", "cara", "client", "platform", "otherAgency"] as const;
const U = {} as Record<(typeof PEOPLE)[number], string>;
let agency: string;
let work: string;
let acme: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const val = async <T>(userId: string, query: ReturnType<typeof sql>) => (await as(userId, (tx) => tx.execute<{ v: T }>(query)))[0]!.v;
const all = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))] as T[];
async function pg(p: Promise<unknown>) {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string; hint?: string; message?: string } };
    return { code: err.cause?.code ?? err.code, hint: err.cause?.hint, message: err.cause?.message };
  }
}
const code = async (p: Promise<unknown>) => (await pg(p))?.code;
const ids = (list: string[]) => `{${list.join(",")}}`;
const sorted = (list: string[]) => [...list].sort();

type Person = { id: string; side: string; current: boolean; label: string | null; manager: boolean; team: boolean };
const people = (user: string, conv: string) => val<Person[]>(user, sql`select app.comm_people(${conv}::uuid) as v`);
const chat = (user: string, sub = work) => val<string>(user, sql`select app.comm_ensure_client_conversation(${sub}::uuid) as v`);
const main = async (conv: string) => (await all<{ id: string }>(sql`select id from comm_topics where conversation_id = ${conv} and is_default`))[0]!.id;
const post = (user: string, topic: string, body: string, mentions: string[] = []) =>
  val<string>(user, sql`select app.comm_post_message(${topic}::uuid, ${body}, null, false, ${ids(mentions)}::uuid[], '[]'::jsonb) as v`);
const dm = (user: string, other: string, sub = work) => val<string>(user, sql`select app.comm_open_client_dm(${sub}::uuid, ${other}::uuid) as v`);
type Dm = { user_id: string; role: string | null };
const dms = (user: string, sub = work) => val<Dm[]>(user, sql`select app.comm_client_dms(${sub}::uuid) as v`);
type Team = { on: boolean; people: { id: string; role: string; busy: boolean }[] } | null;
const team = (user: string, sub = work) => val<Team>(user, sql`select app.comm_workspace_team(${sub}::uuid) as v`);

const page = {} as Record<string, string>;
const S = (u: string) => (page[u] ??= randomUUID());
const ring = (user: string, to: string[], sub = work) => val<{ room: string; invites: string[] }>(user, sql`select app.comm_workspace_call(${sub}::uuid, ${ids(to)}::uuid[], ${S(user)}::uuid) as v`);
const accept = (user: string, invite: string) => val<string>(user, sql`select app.comm_room_accept(${invite}::uuid, ${S(user)}::uuid) as v`);
const decline = (user: string, invite: string) => val<string>(user, sql`select app.comm_room_decline(${invite}::uuid) as v`);
const leave = (user: string, room: string) => val(user, sql`select app.comm_room_leave(${room}::uuid, ${S(user)}::uuid) as v`);
const huddle = (user: string, conv: string) => val<string>(user, sql`select app.comm_room_huddle_join(${conv}::uuid, ${S(user)}::uuid) as v`);
const add = (user: string, room: string, who: string) => val<{ room: string; invite: string }>(user, sql`select app.comm_room_invite(null, ${room}::uuid, ${who}::uuid) as v`);
const invitees = async (user: string, room: string) => (await val<{ id: string; side: string }[]>(user, sql`select app.comm_room_invitees(null, ${room}::uuid) as v`)).map((p) => p.id);
type Sync = { ended?: boolean; kind: string; side: string; title: string | null; can_add: boolean; people: { id: string; state: string }[] };
const sync = (user: string, room: string) => val<Sync>(user, sql`select app.comm_room_sync(${room}::uuid, ${S(user)}::uuid, false) as v`);
const incoming = (user: string) => val<{ id: string; kind: string; side: string; from: { id: string } }[]>(user, sql`select app.comm_room_incoming() as v`);
type Entry = { kind: string; started_by: string; ended_at: string | null; mine: string; duration_s: number | null; people: { id: string; state: string; joined: boolean }[] };
const log = (user: string, sub = work) => val<Entry[]>(user, sql`select app.comm_workspace_calls(${sub}::uuid) as v`);
/** Calls can't be started twice within 3 seconds. */
const later = () => t.admin.execute(sql`update comm_call_rooms set created_at = created_at - interval '10 seconds'`);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of PEOPLE) U[k] = await t.createUser(`workspace-${k.toLowerCase()}@example.com`);
  agency = await val<string>(U.owner, sql`select app.create_agency('My Agency', 'workspace-agency') as v`);
  await val<string>(U.otherAgency, sql`select app.create_agency('Other Agency', 'workspace-other') as v`);
  [work, acme] = await as(U.owner, async (tx) =>
    (await tx.insert(subAccounts).values([{ agencyId: agency, name: "My Agency" }, { agencyId: agency, name: "Acme" }]).returning({ id: subAccounts.id })).map((r) => r.id) as [string, string]);
  await t.admin.execute(sql`update sub_accounts set kind = 'internal' where id = ${work}`);
  await t.admin.insert(agencyMembers).values([U.staff, U.ops].map((userId) => ({ agencyId: agency, userId, role: "staff" as const })));
  await t.admin.insert(subAccountMembers).values([
    ...[work, acme].map((subAccountId) => ({ agencyId: agency, subAccountId, userId: U.asha, role: "admin" as const })),
    { agencyId: agency, subAccountId: work, userId: U.ben, role: "user", modules: ["contacts"] },
    { agencyId: agency, subAccountId: work, userId: U.cara, role: "user", modules: ["contacts"] },
    { agencyId: agency, subAccountId: acme, userId: U.client, role: "admin" },
  ]);
  await as(U.owner, (tx) => tx.execute(sql`select app.assign_staff(${agency}, ${U.ops}, ${work}, (select id from roles where key = 'agency_staff' and agency_id is null))`));
  await t.admin.execute(sql`insert into platform_admins (user_id, role) values (${U.platform}, 'owner')`);
  await as(U.platform, (tx) => tx.execute(sql`select app.owner_open(${agency}::uuid, ${work}::uuid, null)`));
}, 120_000);
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(async () => {
  await t.admin.execute(sql`delete from comm_call_rooms; delete from comm_calls; delete from comm_messages; delete from comm_conversations where kind = 'client_dm'; delete from comm_push_queue`);
});

describe("the workspace's team", () => {
  it("is who was added to it: closers and added operations people, not the agency-wide team", async () => {
    const want = sorted([U.ops, U.asha, U.ben, U.cara]);
    const conv = await chat(U.asha);
    for (const viewer of [U.asha, U.ben, U.owner]) {
      const list = await people(viewer, conv);
      expect(sorted(list.map((p) => p.id))).toEqual(want);
      expect(list.every((p) => p.side === "account" && p.current && !p.manager)).toBe(true);
      expect(sorted((await team(viewer))!.people.map((p) => p.id))).toEqual(want);
      expect((await team(viewer))!.on).toBe(true);
    }
    expect((await people(U.asha, conv)).find((p) => p.id === U.ops)).toMatchObject({ team: true });
    expect((await people(U.asha, conv)).find((p) => p.id === U.ben)).toMatchObject({ team: false });
    // Taken off the workspace: gone from the list, even though they're still on the agency's team.
    await t.admin.execute(sql`update memberships set status = 'suspended' where sub_account_id = ${work} and user_id = ${U.ops}`);
    expect(sorted((await people(U.asha, conv)).map((p) => p.id))).toEqual(sorted([U.asha, U.ben, U.cara]));
    await t.admin.execute(sql`update memberships set status = 'active' where sub_account_id = ${work} and user_id = ${U.ops}`);
  });

  it("a client account still has the agency's team and the client's people, and no My Team list", async () => {
    const conv = await chat(U.client, acme);
    const list = await people(U.client, conv);
    const side = (s: string) => sorted(list.filter((p) => p.side === s).map((p) => p.id));
    expect(side("agency")).toEqual(sorted([U.owner, U.staff, U.ops]));
    expect(side("client")).toEqual(sorted([U.asha, U.client]));
    expect(sorted((await dms(U.client, acme)).map((p) => p.user_id))).toEqual(sorted([U.owner, U.staff, U.ops]));
    expect(await team(U.client, acme)).toBeNull();
    expect(await code(dm(U.client, U.asha, acme))).toBe("22023");
  });

  it("agency people who wrote there keep their name on the message, without a place on the list", async () => {
    const conv = await chat(U.owner);
    await post(U.owner, await main(conv), "Hi all");
    expect((await people(U.asha, conv)).find((p) => p.id === U.owner)).toMatchObject({ side: "agency", current: false, label: expect.stringContaining("My Agency") });
  });

  it("mentions and notifications reach the workspace's team only, with links that open its Team Chat", async () => {
    for (const u of [U.owner, U.staff, U.ops, U.asha, U.ben]) await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (${u}, ${`https://push.example.com/w-${u}`}, repeat('p', 87), repeat('a', 22)) on conflict do nothing`);
    const topic = await main(await chat(U.asha));
    const m = await post(U.asha, topic, "@Staff @Ben", [U.staff, U.ben]);
    expect(await all(sql`select mentions from comm_messages where id = ${m}`)).toEqual([{ mentions: [U.ben] }]);
    const claim = async (id: string) => [...(await withService(t.admin, (tx) => tx.execute<{ user_id: string; link: string }>(sql`select * from app.comm_push_claim(${id}::uuid)`)))];
    const rows = await claim(m);
    expect(sorted(rows.map((r) => r.user_id))).toEqual(sorted([U.ops, U.ben]));
    expect(rows.every((r) => r.link === `/s/${work}/team-chat?topic=${topic}`)).toBe(true);
    const talk = await main(await dm(U.asha, U.ben));
    expect(await claim(await post(U.asha, talk, "Hi"))).toMatchObject([{ user_id: U.ben, link: `/s/${work}/team-chat?dm=${U.asha}` }]);
  });

  it("messages: anyone on the team with anyone on it; the agency's owner can write to them, nobody can pick the owner", async () => {
    expect(sorted((await dms(U.asha)).map((p) => p.user_id))).toEqual(sorted([U.ops, U.ben, U.cara]));
    expect((await dms(U.asha)).every((p) => p.role)).toBe(true);
    const talk = await dm(U.asha, U.ben);
    expect(await dm(U.ben, U.asha)).toBe(talk);
    expect(await code(dm(U.asha, U.staff))).toBe("42501");
    expect(await code(dm(U.asha, U.owner))).toBe("42501");
    expect(await code(dm(U.asha, U.client))).toBe("42501");
    for (const outsider of [U.client, U.otherAgency, U.platform]) expect(await code(dm(outsider, U.asha))).toBe("42501");
    // The owner writes first: from then on it's in Asha's list, without a role on the workspace.
    await post(U.owner, await main(await dm(U.owner, U.asha)), "Hello");
    expect((await dms(U.asha)).find((p) => p.user_id === U.owner)).toMatchObject({ role: null });
    await dm(U.asha, U.owner);
    // Only the two read it.
    const read = (u: string) => as(u, async (tx) => (await tx.execute(sql`select id from comm_messages where conversation_id = ${talk}`)).length);
    await post(U.asha, await main(talk), "Just us");
    expect([await read(U.ben), await read(U.cara), await read(U.owner)]).toEqual([1, 0, 0]);
  });
});

describe("no Account Manager on a workspace", () => {
  it("client calls and callbacks are off there, and still on for a client account", async () => {
    await t.admin.execute(sql`insert into comm_call_settings (agency_id, user_id, enabled, days, from_time, to_time) values (${agency}, ${U.staff}, true, '{mon,tue,wed,thu,fri,sat,sun}', '00:00', '23:59') on conflict do nothing`);
    expect(await val(U.asha, sql`select app.comm_call_availability(${work}::uuid) as v`)).toBeNull();
    expect(await val<unknown[]>(U.asha, sql`select app.comm_call_people(${work}::uuid) as v`).catch(() => [])).toEqual([]);
    expect(await code(val(U.asha, sql`select app.comm_call_start(${work}::uuid, 'v=0', ${U.staff}::uuid) as v`))).toBe("42501");
    expect(await code(val(U.owner, sql`select app.comm_call_client(${work}::uuid, ${U.asha}::uuid, 'v=0') as v`))).toBe("42501");
    expect(await code(val(U.asha, sql`select app.comm_request_callback(${work}::uuid, now() + interval '1 day', '') as v`))).toBe("42501");
    expect(await val<{ people: { id: string }[] }>(U.client, sql`select app.comm_call_availability(${acme}::uuid) as v`)).toMatchObject({ people: [{ id: U.staff }] });
  });
});

describe("calls between the workspace's team", () => {
  it("1:1: rings, answers, and leaves its line in the two's direct messages", async () => {
    const { room, invites } = await ring(U.asha, [U.ben]);
    expect(await incoming(U.ben)).toMatchObject([{ id: invites[0], kind: "direct", side: "account", from: { id: U.asha } }]);
    expect((await sync(U.asha, room)).can_add).toBe(false);
    expect((await pg(add(U.asha, room, U.cara)))).toMatchObject({ code: "22023" });
    await accept(U.ben, invites[0]!);
    expect(await sync(U.ben, room)).toMatchObject({ kind: "direct", side: "account", can_add: true });
    expect((await team(U.cara))!.people.filter((p) => p.busy).map((p) => p.id).sort()).toEqual(sorted([U.asha, U.ben]));
    await leave(U.ben, room);
    expect((await sync(U.asha, room)).ended).toBe(true);
    const talk = await dm(U.asha, U.ben);
    expect(await all(sql`select conversation_id, system_event ->> 'status' as status from comm_messages where kind = 'system'`)).toEqual([{ conversation_id: talk, status: "ended" }]);
    expect(await log(U.ben)).toMatchObject([{ kind: "direct", started_by: U.asha, mine: "left", duration_s: expect.any(Number), people: [{ id: U.asha }, { id: U.ben, joined: true }] }]);
    expect(await log(U.cara)).toEqual([]);
    expect(await log(U.owner)).toEqual([]);
  });

  it("someone added with + turns a 1:1 call into a group call, and only the workspace's team can be added", async () => {
    const { room, invites } = await ring(U.asha, [U.ben]);
    await accept(U.ben, invites[0]!);
    expect(sorted(await invitees(U.ben, room))).toEqual(sorted([U.ops, U.cara]));
    for (const no of [U.staff, U.owner, U.client]) expect(await code(add(U.ben, room, no))).toBe("22023");
    expect(await code(add(U.cara, room, U.ops))).toBe("42501");
    // Either of the two adds, not just the one who called.
    const { invite } = await add(U.ben, room, U.cara);
    expect(await sync(U.asha, room)).toMatchObject({ kind: "group", can_add: true, people: [{ id: U.asha }, { id: U.ben }, { id: U.cara, state: "ringing" }] });
    expect(await incoming(U.cara)).toMatchObject([{ kind: "group", from: { id: U.ben } }]);
    await accept(U.cara, invite);
    // The one who started it leaves: the others stay on; the last one alone doesn't.
    await leave(U.asha, room);
    expect((await sync(U.ben, room)).people.map((p) => p.id)).toEqual([U.ben, U.cara]);
    await leave(U.cara, room);
    expect((await sync(U.ben, room)).ended).toBe(true);
    // A group call isn't a line in the two's direct messages; it's in everyone's Calls who was on it.
    expect(await all(sql`select 1 from comm_messages where kind = 'system'`)).toEqual([]);
    for (const u of [U.asha, U.ben, U.cara]) expect(await log(u)).toMatchObject([{ kind: "group" }]);
  });

  it("a group call rings everyone picked; a decline or someone busy doesn't end it", async () => {
    const first = await ring(U.asha, [U.ben, U.cara]);
    expect(first.invites).toHaveLength(2);
    const who = async (u: string) => (await incoming(u))[0]!.id;
    await decline(U.ben, await who(U.ben));
    await accept(U.cara, await who(U.cara));
    expect((await sync(U.asha, first.room)).people.map((p) => [p.id, p.state])).toEqual([[U.asha, "joined"], [U.cara, "joined"], [U.ben, "declined"]]);
    // Everyone they pick is on that call.
    expect(await pg(ring(U.ops, [U.asha, U.cara]))).toMatchObject({ code: "P0001", hint: "unavailable" });
    // Ben is free, Cara isn't: Ben rings, and Cara sees she was wanted.
    const second = await ring(U.ops, [U.ben, U.cara]);
    expect(second.invites).toHaveLength(1);
    expect((await log(U.cara)).map((e) => e.mine)).toEqual(["missed", "joined"]);
    // Nobody left ringing and one person on it: over.
    await decline(U.ben, await who(U.ben));
    expect((await sync(U.ops, second.room)).ended).toBe(true);
    expect((await log(U.ops))[0]).toMatchObject({ kind: "group", duration_s: null });
  });

  it("the push names the call and opens the workspace's Team Chat", async () => {
    await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (${U.cara}, ${`https://push.example.com/w-${U.cara}`}, repeat('p', 87), repeat('a', 22)) on conflict do nothing`);
    const claim = async (id: string) => [...(await withService(t.admin, (tx) => tx.execute<{ title: string; link: string }>(sql`select * from app.comm_call_alert_claim('room', ${id}::uuid)`)))][0];
    const one = await ring(U.asha, [U.cara]);
    expect(await claim(one.invites[0]!)).toMatchObject({ title: expect.stringMatching(/ is calling$/), link: `/s/${work}/team-chat?dm=${U.asha}&call=${one.invites[0]}` });
    await leave(U.asha, one.room);
    await later();
    const conv = await chat(U.asha);
    const room = await huddle(U.asha, conv);
    const { invite } = await add(U.asha, room, U.cara);
    expect(await claim(invite)).toMatchObject({ title: expect.stringMatching(/ is inviting you to a huddle$/), link: `/s/${work}/team-chat?call=${invite}` });
  });

  it("a huddle in the workspace's chat is open to its people; others can be rung into it", async () => {
    const conv = await chat(U.asha);
    const room = await huddle(U.asha, conv);
    expect(await huddle(U.ben, conv)).toBe(room);
    expect(await sync(U.ben, room)).toMatchObject({ kind: "huddle", side: "account", title: "Team Chat", can_add: true });
    expect(await val(U.cara, sql`select app.comm_room_huddle(${conv}::uuid) as v`)).toMatchObject({ id: room, mine: false });
    const { invite } = await add(U.ben, room, U.cara);
    await accept(U.cara, invite);
    expect((await sync(U.cara, room)).people).toHaveLength(3);
    for (const outsider of [U.client, U.otherAgency, U.platform]) {
      expect(await code(huddle(outsider, conv))).toBe("42501");
      expect(await val(outsider, sql`select app.comm_room_huddle(${conv}::uuid) as v`)).toBeNull();
    }
    // A client account's chat has no huddle.
    expect(await code(huddle(U.client, await chat(U.client, acme)))).toBe("42501");
  });

  it("nobody else can call, be called, see or join", async () => {
    for (const outsider of [U.client, U.otherAgency, U.platform]) expect(await code(ring(outsider, [U.asha]))).toBe("42501");
    expect(await code(ring(U.client, [U.asha], acme))).toBe("42501");
    for (const no of [U.staff, U.owner, U.client]) expect(await code(ring(U.asha, [no]))).toBe("42501");
    expect(await code(ring(U.asha, [U.asha]))).toBe("22023");
    expect(await code(ring(U.asha, []))).toBe("22023");
    expect(await code(ring(U.asha, Array.from({ length: 6 }, () => randomUUID())))).toBe("22023");
    const { room, invites } = await ring(U.asha, [U.ben]);
    const rows = (u: string) => as(u, async (tx) => (await tx.execute(sql`select id from comm_call_rooms where id = ${room}`)).length);
    expect([await rows(U.asha), await rows(U.ben), await rows(U.cara), await rows(U.owner), await rows(U.client)]).toEqual([1, 1, 0, 0, 0]);
    expect(await code(accept(U.cara, invites[0]!))).toBe("42501");
    expect(await code(as(U.asha, (tx) => tx.execute(sql`select app.comm_workspace_member(${work}::uuid, ${U.ben}::uuid)`)))).toBe("42501");
    expect(await code(log(U.client))).toBe("42501");
  });
});
