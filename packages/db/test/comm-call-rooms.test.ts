import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withAnon, withService, withUser, type UserTx } from "../src/client";
import { agencyMembers, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Calls with more people (1512, docs/COMM-HUB.md "Group calls, huddles and team calls"): clients choosing whom to call,
 * 1:1 calls between teammates, huddles, and adding people to a live client call. What clients must never see or do is
 * checked on both the functions and the tables.
 */

let t: TestDb;
const U = {} as Record<"owner" | "am" | "buyer" | "s4" | "s5" | "s6" | "s7" | "clientA" | "clientA2" | "clientB" | "other", string>;
let agency: string;
let subA: string;
let subB: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const val = async <T>(userId: string, query: ReturnType<typeof sql>) => (await as(userId, (tx) => tx.execute<{ v: T }>(query)))[0]!.v;
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))][0] as T;
const count = (userId: string, table: string) => as(userId, async (tx) => (await tx.execute(sql.raw(`select 1 from public.${table}`))).length);
async function pg(p: Promise<unknown>): Promise<{ code?: string; hint?: string; message?: string } | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string; hint?: string; message?: string } };
    return { code: err.cause?.code ?? err.code, hint: err.cause?.hint, message: err.cause?.message };
  }
}
const code = async (p: Promise<unknown>) => (await pg(p))?.code;

type Person = { id: string; name: string; side: string; state: string; session: string | null; seq: number; muted: boolean; on_call: boolean };
type Sync = { ended?: boolean; moved?: boolean; answer?: string; id: string; kind: string; can_add: boolean; call_live: boolean; title: string | null; people: Person[]; signals: { id: number; from: string; session: string; payload: unknown }[] };
type Ring = { room: string; invite: string };
/** Each person's page (its session). */
const page = {} as Record<string, string>;
const S = (u: string) => (page[u] ??= randomUUID());

const settings = (user: string, enabled: boolean) =>
  val(U.owner, sql`select app.comm_call_save_settings(${agency}::uuid, ${user}::uuid, ${enabled}, '{mon,tue,wed,thu,fri,sat,sun}', '00:00', '23:59', 'Asia/Kolkata') as v`);
const startCall = (user: string, callee: string | null, sub = subA) => val<string>(user, sql`select app.comm_call_start(${sub}::uuid, 'v=0 offer', ${callee}::uuid) as v`);
const answer = (user: string, call: string) => val(user, sql`select app.comm_call_answer(${call}::uuid, 'v=0 answer') as v`);
const endCall = (user: string, call: string, reason: string | null = null, detail: string | null = null) => val<string>(user, sql`select app.comm_call_end(${call}::uuid, ${reason}, ${detail}) as v`);
const direct = (user: string, to: string) => val<Ring>(user, sql`select app.comm_room_start_direct(${agency}::uuid, ${to}::uuid, ${S(user)}::uuid) as v`);
const huddle = (user: string, conv: string) => val<string>(user, sql`select app.comm_room_huddle_join(${conv}::uuid, ${S(user)}::uuid) as v`);
const live = (user: string, conv: string) => val<{ id: string; people: { id: string }[]; mine: boolean } | null>(user, sql`select app.comm_room_huddle(${conv}::uuid) as v`);
const invite = (user: string, who: { call?: string; room?: string }, person: string) =>
  val<Ring>(user, sql`select app.comm_room_invite(${who.call ?? null}::uuid, ${who.room ?? null}::uuid, ${person}::uuid) as v`);
const invitees = (user: string, who: { call?: string; room?: string }) =>
  val<{ id: string; side: string; busy: boolean }[]>(user, sql`select app.comm_room_invitees(${who.call ?? null}::uuid, ${who.room ?? null}::uuid) as v`);
const incoming = (user: string) => val<{ id: string; kind: string; side: string; from: { id: string }; with: string | null }[]>(user, sql`select app.comm_room_incoming() as v`);
const accept = (user: string, ring: string) => val<string>(user, sql`select app.comm_room_accept(${ring}::uuid, ${S(user)}::uuid) as v`);
const decline = (user: string, ring: string) => val<string | null>(user, sql`select app.comm_room_decline(${ring}::uuid) as v`);
const join = (user: string, room: string) => val(user, sql`select app.comm_room_join(${room}::uuid, ${S(user)}::uuid) as v`);
const leave = (user: string, room: string) => val(user, sql`select app.comm_room_leave(${room}::uuid, ${S(user)}::uuid) as v`);
const sync = (user: string, room: string, ack: number[] = [], muted = false) =>
  val<Sync | null>(user, sql`select app.comm_room_sync(${room}::uuid, ${S(user)}::uuid, ${muted}, ${`{${ack.join(",")}}`}::bigint[]) as v`);
const signal = (user: string, room: string, to: string, payload: unknown) =>
  val<number>(user, sql`select app.comm_room_signal(${room}::uuid, ${S(user)}::uuid, ${JSON.stringify([{ to, session: S(to), payload }])}::jsonb) as v`);
const team = () => val<string>(U.owner, sql`select app.comm_ensure_internal_team(${agency}::uuid) as v`);
const states = async (room: string) => Object.fromEntries([...(await t.admin.execute<{ user_id: string; state: string }>(sql`select user_id, state from comm_call_room_members where room_id = ${room}`))].map((r) => [r.user_id, r.state]));
const ended = async (room: string) => !!(await one<{ ended_at: string | null }>(sql`select ended_at from comm_call_rooms where id = ${room}`)).ended_at;

/** A live call between the client's person and the Account Manager (the client called). */
async function liveCall() {
  const call = await startCall(U.clientA, U.am);
  await answer(U.am, call);
  return call;
}

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "am", "buyer", "s4", "s5", "s6", "s7", "clientA", "clientA2", "clientB", "other"] as const) U[k] = await t.createUser(`rooms-${k.toLowerCase()}@example.com`);
  agency = await val<string>(U.owner, sql`select app.create_agency('Room Agency', 'room-agency') as v`);
  await val<string>(U.other, sql`select app.create_agency('Other Agency', 'other-room-agency') as v`);
  const staff = [U.am, U.buyer, U.s4, U.s5, U.s6, U.s7];
  await t.admin.insert(agencyMembers).values(staff.map((userId) => ({ agencyId: agency, userId, role: "staff" as const })));
  await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null)
    where agency_id = ${agency} and sub_account_id is null and user_id <> ${U.owner}`);
  [subA, subB] = await as(U.owner, async (tx) =>
    (await tx.insert(subAccounts).values([{ agencyId: agency, name: "Acme" }, { agencyId: agency, name: "Bravo" }]).returning({ id: subAccounts.id })).map((r) => r.id) as [string, string]);
  await t.admin.insert(subAccountMembers).values([
    { agencyId: agency, subAccountId: subA, userId: U.clientA, role: "admin" },
    { agencyId: agency, subAccountId: subA, userId: U.clientA2, role: "user", modules: ["contacts"] },
    { agencyId: agency, subAccountId: subB, userId: U.clientB, role: "admin" },
  ]);
  await t.admin.execute(sql`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agency}, ${subA}, 'Launch', ${U.am})`);
  await settings(U.am, true);
});
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(async () => {
  await t.admin.execute(sql`delete from comm_call_rooms; delete from comm_calls`);
});

describe("a client picks whom to call", () => {
  const people = async (user: string, sub = subA) => (await val<{ people: { id: string; state: string; manager: boolean }[] } | null>(user, sql`select app.comm_call_availability(${sub}::uuid) as v`))?.people;

  it("lists only teammates with Client calls on, the Account Manager first, with their status", async () => {
    expect((await people(U.clientA))!.map((p) => [p.id, p.state, p.manager])).toEqual([[U.am, "online", true]]);
    await settings(U.owner, true);
    await val(U.owner, sql`select app.comm_call_set_status(${agency}::uuid, 'busy') as v`);
    expect((await people(U.clientA))!.map((p) => [p.id, p.state])).toEqual([[U.am, "online"], [U.owner, "busy"]]);
    // The agency's team sees the page but calls nobody from it; other clients can't look at this account.
    expect(await people(U.buyer)).toEqual([]);
    expect(await people(U.clientB)).toBeUndefined();
    await val(U.owner, sql`select app.comm_call_set_status(${agency}::uuid, 'online') as v`);
  });

  it("the database refuses a call to anyone else at the agency", async () => {
    expect(await code(startCall(U.clientA, U.buyer))).toBe("42501"); // on the team, never turned calls on
    await settings(U.buyer, true);
    await settings(U.buyer, false);
    expect(await code(startCall(U.clientA, U.buyer))).toBe("42501"); // turned them off again
    expect(await code(startCall(U.clientA, U.clientA2))).toBe("42501"); // not on the agency's team
    expect(await code(startCall(U.clientA, U.other))).toBe("42501"); // another agency
    expect(await code(startCall(U.clientB, U.am))).toBe("42501"); // another client's account
    expect(await count(U.owner, "comm_calls")).toBe(0);
    // Someone enabled who isn't the Account Manager rings; no one picked rings the Account Manager, as before.
    const call = await startCall(U.clientA, U.owner);
    expect((await one<{ callee_user_id: string }>(sql`select callee_user_id from comm_calls where id = ${call}`)).callee_user_id).toBe(U.owner);
    await t.admin.execute(sql`update comm_calls set created_at = now() - interval '6 seconds'`);
    const old = await val<string>(U.clientA, sql`select app.comm_call_start(${subA}::uuid, 'v=0 offer') as v`);
    expect((await one<{ callee_user_id: string }>(sql`select callee_user_id from comm_calls where id = ${old}`)).callee_user_id).toBe(U.am);
  });

  it("someone on a team call or huddle is busy for clients", async () => {
    await huddle(U.am, await team());
    expect((await people(U.clientA))!.find((p) => p.id === U.am)!.state).toBe("busy");
    expect((await pg(startCall(U.clientA, U.am)))?.hint).toBe("unavailable");
  });
});

describe("1:1 calls between teammates", () => {
  it("ring, connect, and leave a line in their direct messages", async () => {
    const { room, invite: ring } = await direct(U.buyer, U.am);
    expect(await incoming(U.am)).toMatchObject([{ id: ring, kind: "direct", from: { id: U.buyer }, with: null }]);
    expect(await code(accept(U.owner, ring))).toBe("42501");
    expect(await accept(U.am, ring)).toBe(room);
    const s = (await sync(U.buyer, room))!;
    expect(s.people.map((p) => [p.id, p.state])).toEqual([[U.buyer, "joined"], [U.am, "joined"]]);
    expect(s.can_add).toBe(false);
    await leave(U.am, room);
    expect(await ended(room)).toBe(true);
    expect(await sync(U.buyer, room)).toMatchObject({ ended: true });
    const line = await one<{ system_event: { status: string; direction: string; caller: string } }>(sql`select system_event from comm_messages where system_event->>'call_id' = ${room}`);
    expect(line.system_event).toMatchObject({ status: "ended", direction: "internal", caller: U.buyer });
  });

  it("decline, giving up and nobody answering end it", async () => {
    const a = await direct(U.buyer, U.am);
    expect(await decline(U.owner, a.invite)).toBeNull();
    expect(await decline(U.am, a.invite)).toBe("declined");
    expect(await sync(U.buyer, a.room)).toMatchObject({ ended: true, answer: "declined" });
    await t.admin.execute(sql`update comm_call_rooms set created_at = now() - interval '5 seconds'`);
    const b = await direct(U.buyer, U.am);
    await leave(U.buyer, b.room);
    expect((await states(b.room))[U.am]).toBe("cancelled");
    expect(await code(accept(U.am, b.invite))).toBe("22023");
    await t.admin.execute(sql`update comm_call_rooms set created_at = now() - interval '5 seconds'`);
    const c = await direct(U.buyer, U.am);
    await t.admin.execute(sql`update comm_call_room_members set invited_at = now() - interval '61 seconds' where id = ${c.invite}`);
    expect(await incoming(U.am)).toEqual([]);
    expect(await sync(U.buyer, c.room)).toMatchObject({ ended: true, answer: "missed" });
  });

  it("are for the agency's team only, and wait their turn", async () => {
    expect(await code(direct(U.clientA, U.am))).toBe("42501");
    expect(await code(direct(U.am, U.clientA))).toBe("42501");
    expect(await code(direct(U.other, U.am))).toBe("42501");
    const { room } = await direct(U.buyer, U.am);
    expect((await pg(direct(U.owner, U.am)))?.hint).toBe("unavailable");
    // A client who learns its id still gets nothing.
    expect(await sync(U.clientA, room)).toBeNull();
    expect(await code(join(U.clientA, room))).toBe("42501");
    expect(await count(U.clientA, "comm_call_rooms")).toBe(0);
    expect(await count(U.clientA, "comm_call_room_members")).toBe(0);
    // Nor does a teammate who isn't in that direct message.
    expect(await count(U.s4, "comm_call_rooms")).toBe(0);
  });
});

describe("huddles", () => {
  it("one per chat: start, join, see who's in, mute, leave", async () => {
    const conv = await team();
    const room = await huddle(U.am, conv);
    expect(await huddle(U.buyer, conv)).toBe(room);
    expect(await live(U.s4, conv)).toMatchObject({ id: room, mine: false, people: [{ id: U.am }, { id: U.buyer }] });
    await sync(U.am, room, [], true);
    expect((await sync(U.buyer, room))!.people.find((p) => p.id === U.am)!.muted).toBe(true);
    await leave(U.am, room);
    expect((await live(U.buyer, conv))!.people.map((p) => p.id)).toEqual([U.buyer]);
    await leave(U.buyer, room);
    expect(await live(U.buyer, conv)).toBeNull();
    // The next one is a new huddle.
    expect(await huddle(U.buyer, conv)).not.toBe(room);
  });

  it("takes 6 people, not 7, even at the same moment", async () => {
    const conv = await team();
    const all = [U.owner, U.am, U.buyer, U.s4, U.s5, U.s6, U.s7];
    const results = await Promise.all(all.map((u) => pg(huddle(u, conv))));
    expect(results.filter((r) => !r)).toHaveLength(6);
    expect(results.find((r) => r)).toMatchObject({ code: "22023", message: expect.stringContaining("full") });
    expect(await one(sql`select count(*)::int as n from comm_call_rooms`)).toEqual({ n: 1 });
  });

  it("clients never see, join or signal one; group huddles are for the group's members", async () => {
    const conv = await team();
    const room = await huddle(U.am, conv);
    for (const u of [U.clientA, U.clientB, U.other]) {
      expect(await live(u, conv)).toBeNull();
      expect(await code(huddle(u, conv))).toBe("42501");
      expect(await sync(u, room)).toBeNull();
      expect(await code(signal(u, room, U.am, { gen: 1 }))).toBe("42501");
      for (const table of ["comm_call_rooms", "comm_call_room_members", "comm_call_room_signals"]) expect(await count(u, table)).toBe(0);
    }
    // Nor in the client's own chat: huddles are for internal chats.
    const clientChat = await val<string>(U.clientA, sql`select app.comm_ensure_client_conversation(${subA}::uuid) as v`);
    expect(await code(huddle(U.clientA, clientChat))).toBe("42501");
    expect(await code(huddle(U.am, clientChat))).toBe("42501");
    const group = await val<string>(U.owner, sql`select app.comm_create_group(${agency}::uuid, 'Media', ${`{${U.buyer}}`}::uuid[]) as v`);
    const g = await huddle(U.buyer, group);
    expect(await live(U.s4, group)).toBeNull();
    expect(await code(huddle(U.s4, group))).toBe("42501");
    expect(await as(U.s4, async (tx) => (await tx.execute(sql`select 1 from comm_call_rooms where id = ${g}`)).length)).toBe(0);
  });

  it("someone whose page went quiet is taken off, and joining another call leaves this one", async () => {
    const conv = await team();
    const room = await huddle(U.am, conv);
    await huddle(U.buyer, conv);
    await t.admin.execute(sql`update comm_call_room_members set last_seen_at = now() - interval '2 minutes' where user_id = ${U.am}`);
    expect((await sync(U.buyer, room))!.people.map((p) => p.id)).toEqual([U.buyer]);
    await direct(U.buyer, U.s4);
    expect(await ended(room)).toBe(true);
  });

  it("messages reach only the page they're for, once, and a second page takes over", async () => {
    const conv = await team();
    const room = await huddle(U.am, conv);
    await huddle(U.buyer, conv);
    await huddle(U.s4, conv);
    expect(await signal(U.buyer, room, U.am, { gen: 1, sdp: "v=0" })).toBe(1);
    expect((await sync(U.s4, room))!.signals).toEqual([]);
    expect(await count(U.am, "comm_call_room_signals")).toBe(0);
    const got = (await sync(U.am, room))!.signals;
    expect(got).toMatchObject([{ from: U.buyer, session: S(U.buyer), payload: { gen: 1, sdp: "v=0" } }]);
    expect((await sync(U.am, room, [got[0]!.id]))!.signals).toEqual([]);
    const before = S(U.am);
    page[U.am] = randomUUID();
    await huddle(U.am, conv);
    expect(await val(U.am, sql`select app.comm_room_sync(${room}::uuid, ${before}::uuid, false) as v`)).toEqual({ moved: true });
    // The page that lost it closing changes nothing.
    await val(U.am, sql`select app.comm_room_leave(${room}::uuid, ${before}::uuid) as v`);
    expect((await states(room))[U.am]).toBe("joined");
  });
});

describe("adding people to a live client call", () => {
  it("only the agency's side can: the client gets nothing to add with", async () => {
    const ringing = await startCall(U.clientA, U.am);
    expect(await code(invite(U.am, { call: ringing }, U.buyer))).toBe("22023"); // not on yet
    await answer(U.am, ringing);
    for (const u of [U.clientA, U.clientA2, U.clientB, U.buyer, U.other]) {
      expect(await code(invite(u, { call: ringing }, U.buyer))).toBe("42501");
      expect(await code(invitees(u, { call: ringing }))).toBe("42501");
    }
    const list = await invitees(U.am, { call: ringing });
    // Client calls off (the buyer) is fine; the client's other people too; nobody from elsewhere.
    expect(list.filter((p) => p.side === "agency").map((p) => p.id).sort()).toEqual([U.owner, U.buyer, U.s4, U.s5, U.s6, U.s7].sort());
    expect(list.filter((p) => p.side === "client").map((p) => p.id)).toEqual([U.clientA2]);
    for (const u of [U.clientB, U.other, U.clientA, U.am]) expect(["22023"]).toContain(await code(invite(U.am, { call: ringing }, u)));
  });

  it("rings a teammate with calls off, who joins while the first two keep their call", async () => {
    const call = await liveCall();
    const { room, invite: ring } = await invite(U.am, { call }, U.buyer);
    expect(await incoming(U.buyer)).toMatchObject([{ id: ring, kind: "conference", side: "agency", from: { id: U.am }, with: "Acme" }]);
    expect((await val<{ room_id: string }>(U.clientA, sql`select app.comm_call_get(${call}::uuid) as v`)).room_id).toBe(room);
    await join(U.clientA, room);
    await join(U.am, room);
    // The client sees who is on the call, not who is being rung.
    const client = (await sync(U.clientA, room))!;
    expect(client.people.map((p) => p.id).sort()).toEqual([U.clientA, U.am].sort());
    expect(client).toMatchObject({ can_add: false, call_live: true });
    expect(await as(U.clientA, async (tx) => (await tx.execute(sql`select 1 from comm_call_room_members where user_id = ${U.buyer}`)).length)).toBe(0);
    expect(await code(invite(U.clientA, { room }, U.s4))).toBe("42501");
    expect((await sync(U.am, room))!.people.find((p) => p.id === U.buyer)!.state).toBe("ringing");
    await accept(U.buyer, ring);
    const mine = (await sync(U.am, room))!.people;
    expect(Object.fromEntries(mine.map((p) => [p.id, p.on_call]))).toEqual({ [U.am]: true, [U.clientA]: true, [U.buyer]: false });
    expect((await sync(U.buyer, room))!.people.every((p) => !p.on_call)).toBe(true);
    expect((await one<{ status: string }>(sql`select status from comm_calls where id = ${call}`)).status).toBe("accepted");
    // The teammate who joined can add the client's other person; and still can't be called by a client directly.
    const second = await invite(U.buyer, { room }, U.clientA2);
    expect(await incoming(U.clientA2)).toMatchObject([{ id: second.invite, side: "client", from: { id: U.buyer } }]);
    expect(await code(startCall(U.clientA2, U.buyer))).toBe("42501");
  });

  it("goes on when the Account Manager hangs up, and ends once nobody from the agency is left", async () => {
    const call = await liveCall();
    const { room, invite: ring } = await invite(U.am, { call }, U.buyer);
    await join(U.clientA, room);
    await join(U.am, room);
    await accept(U.buyer, ring);
    const add = await invite(U.am, { room }, U.clientA2);
    await accept(U.clientA2, add.invite);
    await leave(U.am, room);
    expect((await one<{ status: string; end_reason: string }>(sql`select status, end_reason from comm_calls where id = ${call}`))).toEqual({ status: "ended", end_reason: "hung_up" });
    expect(await ended(room)).toBe(false);
    expect((await sync(U.clientA, room))!.people).toHaveLength(3);
    await leave(U.buyer, room);
    expect(await ended(room)).toBe(true);
    expect((await states(room))[U.clientA]).toBe("left");
  });

  it("hanging up the 1:1 call (an older page) takes that person off; a dropped connection takes nobody off", async () => {
    const call = await liveCall();
    const { room, invite: ring } = await invite(U.am, { call }, U.buyer);
    await join(U.clientA, room);
    await join(U.am, room);
    await accept(U.buyer, ring);
    await endCall(U.am, call, "failed", "dropped");
    expect(await states(room)).toEqual({ [U.am]: "joined", [U.clientA]: "joined", [U.buyer]: "joined" });
    expect((await sync(U.am, room))!.people.some((p) => p.on_call)).toBe(false);
    await leave(U.buyer, room);
    expect(await ended(room)).toBe(false);

    await t.admin.execute(sql`delete from comm_call_rooms; delete from comm_calls`);
    const again = await liveCall();
    const r2 = await invite(U.am, { call: again }, U.buyer);
    await endCall(U.clientA, again);
    expect(await ended(r2.room)).toBe(true);
    expect((await states(r2.room))[U.buyer]).toBe("cancelled");
  });

  it("holds 6 people at most, counting those being rung", async () => {
    const call = await liveCall();
    const first = await invite(U.am, { call }, U.buyer);
    for (const u of [U.s4, U.s5, U.s6]) await invite(U.am, { room: first.room, call }, u);
    expect(await pg(invite(U.am, { call }, U.s7))).toMatchObject({ code: "22023", message: expect.stringContaining("6 people") });
    // Asking twice rings once.
    expect((await invite(U.am, { call }, U.buyer)).invite).toBe(first.invite);
    // A ring declined and rung again has a new id; the old one does nothing.
    await decline(U.buyer, first.invite);
    const next = await invite(U.am, { call }, U.buyer);
    expect(next.invite).not.toBe(first.invite);
    expect(await decline(U.buyer, first.invite)).toBeNull();
  });
});

describe("tables and push", () => {
  it("nobody writes the tables, signed-out visitors get nothing, and the inner steps are the database's own", async () => {
    for (const table of ["comm_call_rooms", "comm_call_room_members", "comm_call_room_signals"]) {
      expect(await code(withAnon(t.admin, (tx) => tx.execute(sql.raw(`select 1 from public.${table}`))))).toBe("42501");
      expect(await code(as(U.owner, (tx) => tx.execute(sql.raw(`delete from public.${table}`))))).toBe("42501");
    }
    const conv = await team();
    const room = await huddle(U.am, conv);
    expect(await code(val(U.clientA, sql`select app.comm_room_enter(${room}::uuid, ${U.clientA}::uuid, 'agency', gen_random_uuid()) as v`))).toBe("42501");
    expect(await code(val(U.clientA, sql`select app.comm_call_people(${subA}::uuid) as v`))).toBe("42501");
    expect(await code(withAnon(t.admin, (tx) => tx.execute(sql`select app.comm_room_huddle(${conv}::uuid)`)))).toBe("42501");
  });

  it("a ring's push says who is adding you to a call with whom, once, and what became of it", async () => {
    await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth)
      select u, 'https://fcm.googleapis.com/fcm/send/' || u, repeat('k', 87), repeat('a', 22) from unnest(${`{${U.buyer},${U.clientA2}}`}::uuid[]) u`);
    const claim = (id: string) => withService(t.admin, async (tx) => [...(await tx.execute<Record<string, string>>(sql`select user_id, title, link, tag from app.comm_call_alert_claim('room', ${id}::uuid)`))]);
    const state = (id: string) => withService(t.admin, async (tx) => [...(await tx.execute<Record<string, string>>(sql`select status, missed_title from app.comm_call_ring_state(${id}::uuid)`))][0]);
    const call = await liveCall();
    const a = await invite(U.am, { call }, U.buyer);
    expect(await claim(a.invite)).toEqual([{ user_id: U.buyer, title: "rooms-am is adding you to a call with Acme", link: `/agency/${agency}/chat?c=${subA}&call=${a.invite}`, tag: `call-${a.invite}` }]);
    expect(await claim(a.invite)).toEqual([]);
    expect(await state(a.invite)).toEqual({ status: "ringing", missed_title: "Missed call from rooms-am" });
    await accept(U.buyer, a.invite);
    expect((await state(a.invite))!.status).toBe("accepted");
    const c = await invite(U.am, { call }, U.clientA2);
    expect((await claim(c.invite))[0]).toMatchObject({ title: "rooms-am is adding you to a call with rooms-clienta", link: `/s/${subA}/team-chat?call=${c.invite}` });
    await decline(U.clientA2, c.invite);
    expect((await state(c.invite))!.status).toBe("declined");
    await t.admin.execute(sql`delete from comm_call_rooms; delete from comm_calls`);
    const d = await direct(U.am, U.buyer);
    expect((await claim(d.invite))[0]).toMatchObject({ title: "rooms-am is calling", link: `/agency/${agency}/chat?team=dm:${U.am}&call=${d.invite}` });
    expect(await code(as(U.owner, (tx) => tx.execute(sql`select * from app.comm_call_alert_claim('room', ${d.invite}::uuid)`)))).toBe("42501");
  });
});
