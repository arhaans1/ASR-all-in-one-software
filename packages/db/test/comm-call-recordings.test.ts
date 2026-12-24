import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withAnon, withService, withUser, type UserTx } from "../src/client";
import { agencyMembers, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Recordings of client calls (1514, docs/COMM-HUB.md "Call recordings"): who can record and stop, one page at a time, what
 * a client may know, that no client or other agency ever reads a recording or transcript, and the transcriber's steps.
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

type State = { on: boolean; can: boolean; id?: string | null; by?: string | null; auto?: boolean; stopped?: boolean } | null;
const page = {} as Record<string, string>;
const S = (u: string) => (page[u] ??= randomUUID());
const settings = (user: string, enabled: boolean) =>
  val(U.owner, sql`select app.comm_call_save_settings(${agency}::uuid, ${user}::uuid, ${enabled}, '{mon,tue,wed,thu,fri,sat,sun}', '00:00', '23:59', 'Asia/Kolkata') as v`);
const state = (user: string, call: string) => val<State>(user, sql`select app.comm_recording_state(${call}::uuid) as v`);
const start = (user: string, call: string, auto = false) => val<string | null>(user, sql`select app.comm_recording_start(${call}::uuid, ${S(user)}::uuid, 'audio/webm', ${auto}) as v`);
const part = (user: string, id: string, n: number, ms = (n + 1) * 1000) => val<{ on: boolean; stop: boolean }>(user, sql`select app.comm_recording_part(${id}::uuid, ${S(user)}::uuid, ${n}::int, 100, ${ms}::int) as v`);
const open = (user: string, id: string) => val<{ parts: number; stop: boolean } | null>(user, sql`select app.comm_recording_open(${id}::uuid, ${S(user)}::uuid) as v`);
const finish = (user: string, id: string, manual = false) => val(user, sql`select app.comm_recording_finish(${id}::uuid, ${S(user)}::uuid, ${manual}) as v`);
const stop = (user: string, call: string) => val(user, sql`select app.comm_recording_stop(${call}::uuid) as v`);
const setAuto = (user: string, on: boolean) => val(user, sql`select app.comm_recording_set_auto(${agency}::uuid, ${on}) as v`);
const service = async <T>(query: ReturnType<typeof sql>) => (await withService(t.admin, (tx) => tx.execute<{ v: T }>(query)))[0]!.v;
const row = (id: string) => one<{ status: string; stop_reason: string | null; transcript_status: string; participants: { id: string; side: string }[]; parts: number; path: string | null; attempts: number }>(sql`select * from comm_call_recordings where id = ${id}`);
type Claim = { id: string; parts: number; attempt: number; keys: Record<string, string> } | null;
const claim = (c: string) => service<Claim>(sql`select app.comm_recording_claim(${c}::uuid) as v`);

/** A live call between the client's person and the Account Manager (the client called). */
async function liveCall() {
  const call = await val<string>(U.clientA, sql`select app.comm_call_start(${subA}::uuid, 'v=0 offer', ${U.am}::uuid) as v`);
  await val(U.am, sql`select app.comm_call_answer(${call}::uuid, 'v=0 answer') as v`);
  return call;
}
/** Someone from the team is added to it and picks up. */
async function addTo(call: string, person: string) {
  const ring = await val<{ room: string; invite: string }>(U.am, sql`select app.comm_room_invite(${call}::uuid, null, ${person}::uuid) as v`);
  await val(person, sql`select app.comm_room_accept(${ring.invite}::uuid, ${S(person)}::uuid) as v`);
  return ring.room;
}

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "am", "buyer", "s4", "s5", "s6", "s7", "clientA", "clientA2", "clientB", "other"] as const) U[k] = await t.createUser(`rec-${k.toLowerCase()}@example.com`);
  agency = await val<string>(U.owner, sql`select app.create_agency('Room Agency', 'rec-agency') as v`);
  await val<string>(U.other, sql`select app.create_agency('Other Agency', 'other-rec-agency') as v`);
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
  await t.admin.execute(sql`delete from comm_call_recordings; delete from comm_call_rooms; delete from comm_calls`);
});


describe("recording a client call", () => {
  it("only the agency's side of a live call can; the client only learns that it's on", async () => {
    const call = await val<string>(U.clientA, sql`select app.comm_call_start(${subA}::uuid, 'v=0 offer', ${U.am}::uuid) as v`);
    expect(await state(U.am, call)).toBeNull(); // still ringing
    expect(await code(start(U.am, call))).toBe("42501");
    await val(U.am, sql`select app.comm_call_answer(${call}::uuid, 'v=0 answer') as v`);
    expect(await state(U.am, call)).toMatchObject({ on: false, can: true, auto: true, stopped: false });
    for (const u of [U.clientA, U.clientA2, U.clientB, U.other, U.buyer, U.owner]) expect(await code(start(u, call))).toBe("42501");
    const id = (await start(U.am, call, true))!;
    expect(await state(U.am, call)).toMatchObject({ on: true, id, by: expect.any(String) });
    expect(await state(U.clientA, call)).toEqual({ on: true, can: false });
    for (const u of [U.clientA2, U.clientB, U.other, U.buyer]) expect(await state(u, call)).toBeNull(); // not on the call
    expect(await code(stop(U.clientA, call))).toBe("42501");
    expect(await start(U.am, call)).toBeNull(); // already recorded
  });

  it("parts come in order from the page that records, and nobody else's", async () => {
    const call = await liveCall();
    const id = (await start(U.am, call))!;
    expect(await open(U.am, id)).toMatchObject({ parts: 0, stop: false });
    expect(await open(U.owner, id)).toBeNull();
    expect(await val(U.am, sql`select app.comm_recording_open(${id}::uuid, ${randomUUID()}::uuid) as v`)).toBeNull(); // another page of theirs
    expect(await code(part(U.am, id, 1))).toBe("22023"); // 0 is missing
    expect(await part(U.am, id, 0)).toEqual({ on: true, stop: false });
    await part(U.am, id, 0);
    await part(U.am, id, 1);
    expect(await one(sql`select parts, bytes::int as bytes from comm_call_recordings where id = ${id}`)).toEqual({ parts: 2, bytes: 200 });
    for (const u of [U.clientA, U.owner, U.other]) expect(await code(part(u, id, 2))).toBe("42501");
    expect(await code(finish(U.owner, id))).toBe("42501");
    await finish(U.am, id);
    expect(await row(id)).toMatchObject({ status: "uploaded", stop_reason: "ended", transcript_status: "pending" });
    expect((await row(id)).participants.map((p) => [p.id, p.side])).toEqual([[U.am, "agency"], [U.clientA, "client"]]);
    expect(await part(U.am, id, 2)).toEqual({ on: false, stop: true });
  });

  it("Stop, by anyone on the agency's side, keeps it off until someone starts it again", async () => {
    const call = await liveCall();
    const id = (await start(U.am, call, true))!;
    await part(U.am, id, 0);
    await addTo(call, U.buyer);
    await stop(U.buyer, call);
    expect(await state(U.am, call)).toMatchObject({ on: false, auto: false, stopped: true });
    expect(await state(U.clientA, call)).toEqual({ on: false, can: false });
    expect(await part(U.am, id, 1)).toEqual({ on: true, stop: true }); // the last sound still arrives
    await finish(U.am, id);
    expect(await row(id)).toMatchObject({ status: "uploaded", stop_reason: "manual", parts: 2 });
    expect((await row(id)).participants.map((p) => p.id).sort()).toEqual([U.am, U.buyer, U.clientA].sort());
    expect(await start(U.am, call, true)).toBeNull();
    expect(await start(U.buyer, call, false)).toBeTruthy();
    expect(await state(U.am, call)).toMatchObject({ on: true, stopped: false });
  });

  it("a page that went quiet is taken over, and what it sent is kept", async () => {
    const call = await liveCall();
    await addTo(call, U.buyer);
    const first = (await start(U.am, call, true))!;
    await part(U.am, first, 0);
    expect(await start(U.buyer, call, true)).toBeNull();
    await t.admin.execute(sql`update comm_call_recordings set last_part_at = now() - interval '61 seconds' where id = ${first}`);
    const second = (await start(U.buyer, call, true))!;
    expect(second).toBeTruthy();
    expect(await row(first)).toMatchObject({ status: "uploaded", stop_reason: "lost", transcript_status: "pending" });
  });

  it("the agency's setting turns recording on its own off and on; owners and team managers only", async () => {
    expect(await val(U.am, sql`select app.comm_recording_settings(${agency}::uuid) as v`)).toEqual({ auto: true, can_change: false });
    for (const u of [U.am, U.clientA, U.other]) expect(await code(setAuto(u, false))).toBe("42501");
    for (const u of [U.clientA, U.other]) expect(await val(u, sql`select app.comm_recording_settings(${agency}::uuid) as v`)).toBeNull();
    await setAuto(U.owner, false);
    const call = await liveCall();
    expect(await state(U.am, call)).toMatchObject({ on: false, auto: false });
    expect(await start(U.am, call, true)).toBeNull();
    expect(await start(U.am, call, false)).toBeTruthy(); // the Record button still works
    await setAuto(U.owner, true);
  });

  it("team calls and huddles can't be recorded", async () => {
    const conv = await val<string>(U.owner, sql`select app.comm_ensure_internal_team(${agency}::uuid) as v`);
    const huddle = await val<string>(U.owner, sql`select app.comm_room_huddle_join(${conv}::uuid, ${S(U.owner)}::uuid) as v`);
    const direct = await val<{ room: string }>(U.am, sql`select app.comm_room_start_direct(${agency}::uuid, ${U.buyer}::uuid, ${S(U.am)}::uuid) as v`);
    expect(await code(start(U.owner, huddle))).toBe("42501");
    expect(await code(start(U.am, direct.room))).toBe("42501");
  });
});

describe("who can read recordings and transcripts", () => {
  it("the agency's team on that client; never the client's people or another agency", async () => {
    const call = await liveCall();
    const id = (await start(U.am, call))!;
    await part(U.am, id, 0);
    const upload = `${subA}/${id}/p00001`;
    const can = (user: string, fn: string, name: string) => val<boolean>(user, sql`select ${sql.raw(`app.${fn}`)}(${name}) as v`);
    expect(await can(U.am, "comm_recording_can_upload", upload)).toBe(true);
    for (const u of [U.owner, U.clientA, U.other]) expect(await can(u, "comm_recording_can_upload", upload)).toBe(false);
    expect(await can(U.am, "comm_recording_can_upload", `${subB}/${id}/p00001`)).toBe(false);
    expect(await can(U.am, "comm_recording_can_upload", `${subA}/${id}/call.webm`)).toBe(false);
    await finish(U.am, id);
    expect(await can(U.am, "comm_recording_can_upload", upload)).toBe(false); // over
    const c = randomUUID();
    await claim(c);
    await service(sql`select app.comm_recording_transcribed(${id}::uuid, ${c}::uuid, 'Hello there', '[]'::jsonb, 'en', 'xai', 'm') as v`);
    for (const table of ["comm_call_recordings", "comm_call_transcripts"]) {
      for (const u of [U.owner, U.am]) expect(await count(u, table)).toBe(1);
      for (const u of [U.clientA, U.clientA2, U.clientB, U.other]) expect(await count(u, table)).toBe(0);
      expect(await code(withAnon(t.admin, (tx) => tx.execute(sql.raw(`select 1 from public.${table}`))))).toBe("42501");
      expect(await code(as(U.owner, (tx) => tx.execute(sql.raw(`delete from public.${table}`))))).toBe("42501");
    }
    expect(await can(U.owner, "comm_recording_can_read", `${subA}/${id}/call.webm`)).toBe(true);
    for (const u of [U.clientA, U.clientB, U.other]) {
      expect(await can(u, "comm_recording_can_read", `${subA}/${id}/call.webm`)).toBe(false);
      expect(await code(val(u, sql`select app.comm_recording_retry(${id}::uuid) as v`))).toBe("42501");
    }
  });

  it("the transcriber's steps are the server's only", async () => {
    for (const fn of ["comm_recordings_settle()", `comm_recording_claim('${randomUUID()}')`]) expect(await code(val(U.owner, sql.raw(`select app.${fn} as v`)))).toBe("42501");
  });
});

describe("the transcriber", () => {
  const recorded = async () => {
    const call = await liveCall();
    const id = (await start(U.am, call))!;
    await part(U.am, id, 0);
    await finish(U.am, id);
    return id;
  };

  it("closes what a lost page left, dropping one that never got any sound", async () => {
    const call = await liveCall();
    const id = (await start(U.am, call))!;
    await part(U.am, id, 0);
    expect(await service(sql`select app.comm_recordings_settle() as v`)).toBe(0);
    await t.admin.execute(sql`update comm_call_recordings set last_part_at = now() - interval '4 minutes' where id = ${id}`);
    expect(await service(sql`select app.comm_recordings_settle() as v`)).toBe(1);
    expect(await row(id)).toMatchObject({ status: "uploaded", stop_reason: "lost" });
    const empty = (await start(U.am, call))!;
    await finish(U.am, empty);
    expect(await row(empty)).toBeUndefined();
  });

  it("hands a recording to one run at a time, with the agency's sealed keys, and keeps the text", async () => {
    await t.admin.execute(sql`insert into agency_ai_keys (agency_id, provider, encrypted_key, key_hint) values (${agency}, 'xai', 'v1.sealed', '…abcd') on conflict do nothing`);
    const id = await recorded();
    const c = randomUUID();
    expect(await claim(c)).toMatchObject({ id, parts: 1, attempt: 1, keys: { xai: "v1.sealed" } });
    expect(await claim(randomUUID())).toBeNull();
    const stored = (cl: string, path: string) => service<boolean>(sql`select app.comm_recording_stored(${id}::uuid, ${cl}::uuid, ${path}, 100) as v`);
    expect(await stored(randomUUID(), `${subA}/${id}/call.webm`)).toBe(false);
    expect(await stored(c, `${subB}/${id}/call.webm`)).toBe(false);
    expect(await stored(c, `${subA}/${id}/call.webm`)).toBe(true);
    const done = (cl: string) => service<boolean>(sql`select app.comm_recording_transcribed(${id}::uuid, ${cl}::uuid, 'Hello', '[{"start":0,"end":1,"speaker":"Speaker 1","text":"Hello"}]'::jsonb, 'en', 'xai', 'm') as v`);
    expect(await done(randomUUID())).toBe(false);
    expect(await done(c)).toBe(true);
    expect(await row(id)).toMatchObject({ status: "ready", transcript_status: "ready" });
    expect(await one(sql`select text, sub_account_id from comm_call_transcripts where recording_id = ${id}`)).toEqual({ text: "Hello", sub_account_id: subA });
  });

  it("tries again later, then fails until someone presses Retry", async () => {
    const id = await recorded();
    const failed = async (retry: boolean) => {
      const c = randomUUID();
      await t.admin.execute(sql`update comm_call_recordings set next_attempt_at = now() where id = ${id}`);
      await claim(c);
      return service<string>(sql`select app.comm_recording_failed(${id}::uuid, ${c}::uuid, 'Busy.', ${retry}) as v`);
    };
    expect(await failed(true)).toBe("pending");
    expect(await claim(randomUUID())).toBeNull(); // not before its time
    for (let i = 0; i < 3; i++) await failed(true);
    expect(await failed(true)).toBe("failed");
    await val(U.am, sql`select app.comm_recording_retry(${id}::uuid) as v`);
    expect(await row(id)).toMatchObject({ transcript_status: "pending", attempts: 0 });
    expect(await failed(false)).toBe("failed");
  });
});
