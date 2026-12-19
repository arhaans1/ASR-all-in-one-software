import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser, type UserTx } from "../src/client";
import { agencyMembers, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Communication Hub Phase C (1460–1462, docs/COMM-HUB.md "Calls, callbacks and voice notes"): calling settings and
 * office hours, the Account Manager's availability, calls and their signalling, callbacks, voice notes and their pushes.
 */

let t: TestDb;
const U = {} as Record<"owner" | "am" | "staff2" | "clientA" | "clientA2" | "clientB", string>;
let agency: string;
let subA: string;
let subB: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const val = async <T>(userId: string, query: ReturnType<typeof sql>) => (await as(userId, (tx) => tx.execute<{ v: T }>(query)))[0]!.v;
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))][0] as T;

async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}
async function pgHint(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { hint?: string; cause?: { hint?: string } };
    return err.cause?.hint ?? err.hint;
  }
}

const ALL_DAYS = "{mon,tue,wed,thu,fri,sat,sun}";
const saveSettings = (by: string, user: string, enabled: boolean, days = ALL_DAYS, from = "00:00", to = "23:59", tz = "Asia/Kolkata") =>
  val(by, sql`select app.comm_call_save_settings(${agency}::uuid, ${user}::uuid, ${enabled}, ${days}::text[], ${from}, ${to}, ${tz}) as v`);
const availability = (user: string, sub = subA) => val<Record<string, unknown> | null>(user, sql`select app.comm_call_availability(${sub}::uuid) as v`);
const startCall = (user: string, sub = subA) => val<string>(user, sql`select app.comm_call_start(${sub}::uuid, 'v=0 offer') as v`);
const getCall = (user: string, call: string) => val<Record<string, unknown> | null>(user, sql`select app.comm_call_get(${call}::uuid) as v`);
const endCall = (user: string, call: string, reason: string | null = null) => val<string>(user, sql`select app.comm_call_end(${call}::uuid, ${reason}) as v`);
/** Lets the next call start at once (calls are at most one every 5 seconds per person). */
const ageCalls = () => t.admin.execute(sql`update comm_calls set created_at = created_at - interval '6 seconds'`);
const clientConv = async (sub: string) => (await one<{ id: string }>(sql`select id from comm_conversations where kind = 'client' and sub_account_id = ${sub}`)).id;

beforeAll(async () => {
  t = await createTestDb();
  for (const k of Object.keys({ owner: 1, am: 1, staff2: 1, clientA: 1, clientA2: 1, clientB: 1 }) as (keyof typeof U)[]) {
    U[k] = await t.createUser(`calls-${k.toLowerCase()}@example.com`);
  }
  agency = await val<string>(U.owner, sql`select app.create_agency('Call Agency', 'call-agency') as v`);
  await t.admin.insert(agencyMembers).values([
    { agencyId: agency, userId: U.am, role: "staff" },
    { agencyId: agency, userId: U.staff2, role: "staff" },
  ]);
  await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null)
    where agency_id = ${agency} and sub_account_id is null and user_id in (${U.am}, ${U.staff2})`);
  [subA, subB] = await as(U.owner, async (tx) =>
    (await tx.insert(subAccounts).values([{ agencyId: agency, name: "Acme" }, { agencyId: agency, name: "Bravo" }]).returning({ id: subAccounts.id })).map((r) => r.id) as [string, string],
  );
  await t.admin.insert(subAccountMembers).values([
    { agencyId: agency, subAccountId: subA, userId: U.clientA, role: "admin" },
    { agencyId: agency, subAccountId: subA, userId: U.clientA2, role: "user", modules: ["contacts"] },
    { agencyId: agency, subAccountId: subB, userId: U.clientB, role: "admin" },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("tables", () => {
  it("signed-out visitors get nothing, and nobody writes to the tables directly", async () => {
    for (const table of ["comm_call_settings", "comm_calls", "comm_call_signals", "comm_callbacks", "comm_voice_notes"]) {
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql.raw(`select * from public.${table}`))))).toBe("42501");
    }
    expect(await pgError(as(U.owner, (tx) => tx.execute(sql`insert into comm_call_settings (agency_id, user_id, enabled) values (${agency}, ${U.owner}, true)`)))).toBe("42501");
    expect(await pgError(as(U.owner, (tx) => tx.execute(sql`delete from comm_calls`)))).toBe("42501");
    expect(await pgError(as(U.owner, (tx) => tx.execute(sql`update comm_callbacks set status = 'done'`)))).toBe("42501");
  });

  it("the push hand-out is the server's only", async () => {
    expect(await pgError(val(U.owner, sql`select count(*) as v from app.comm_call_alert_claim('call', gen_random_uuid())`))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.comm_call_availability(${subA}::uuid)`)))).toBe("42501");
  });
});

describe("office hours", () => {
  // Monday 14 Dec 2026, 10:30 in India is 05:00 UTC.
  const at = (iso: string) => sql`${iso}::timestamptz`;
  const inHours = (days: string, from: string, to: string, tz: string, iso: string) =>
    val<boolean>(U.am, sql`select app.comm_call_in_hours(${days}::text[], ${from}, ${to}, ${tz}, ${at(iso)}) as v`);

  it("go by the day and time on the person's own clock", async () => {
    expect(await inHours("{mon,tue,wed,thu,fri}", "10:00", "19:00", "Asia/Kolkata", "2026-12-14T05:00:00Z")).toBe(true);
    expect(await inHours("{mon,tue,wed,thu,fri}", "10:00", "19:00", "Asia/Kolkata", "2026-12-14T04:29:00Z")).toBe(false);
    expect(await inHours("{mon,tue,wed,thu,fri}", "10:00", "19:00", "Asia/Kolkata", "2026-12-14T13:30:00Z")).toBe(false); // 19:00 sharp
    expect(await inHours("{mon,tue,wed,thu,fri}", "10:00", "19:00", "Asia/Kolkata", "2026-12-19T05:00:00Z")).toBe(false); // Saturday
    expect(await inHours("{mon,tue,wed,thu,fri}", "10:00", "19:00", "America/New_York", "2026-12-14T05:00:00Z")).toBe(false); // 00:00 there
    expect(await inHours("{mon,tue,wed,thu,fri}", "10:00", "19:00", "Not/AZone", "2026-12-14T05:00:00Z")).toBe(true); // falls back to India
  });
});

describe("settings", () => {
  it("people turn calls on for themselves; the owner can for anyone; other staff and clients can't", async () => {
    await saveSettings(U.am, U.am, true);
    expect(await pgError(saveSettings(U.staff2, U.am, false))).toBe("42501");
    expect(await pgError(saveSettings(U.clientA, U.clientA, true))).toBe("42501");
    await saveSettings(U.owner, U.staff2, true, "{mon,fri}", "09:30", "17:00", "Europe/London");
    const row = await one<{ enabled: boolean; days: string[]; from_time: string; to_time: string; timezone: string; status: string }>(
      sql`select enabled, days, from_time, to_time, timezone, status from comm_call_settings where user_id = ${U.staff2}`);
    expect(row).toEqual({ enabled: true, days: ["fri", "mon"], from_time: "09:30", to_time: "17:00", timezone: "Europe/London", status: "online" });
    // A client can't be given calling settings, and bad input is refused.
    expect(await pgError(saveSettings(U.owner, U.clientA, true))).toBe("22023");
    expect(await pgError(saveSettings(U.am, U.am, true, "{}"))).toBe("22023");
    expect(await pgError(saveSettings(U.am, U.am, true, "{mon,funday}"))).toBe("22023");
    expect(await pgError(saveSettings(U.am, U.am, true, ALL_DAYS, "19:00", "10:00"))).toBe("22023");
    expect(await pgError(saveSettings(U.am, U.am, true, ALL_DAYS, "9:00", "10:00"))).toBe("22023");
    expect(await pgError(saveSettings(U.am, U.am, true, ALL_DAYS, "00:00", "23:59", "Mars/Olympus"))).toBe("22023");
    // The team reads the settings; clients don't, and they hold no phone numbers.
    expect(await as(U.staff2, async (tx) => (await tx.execute(sql`select 1 from comm_call_settings`)).length)).toBe(2);
    expect(await as(U.clientA, async (tx) => (await tx.execute(sql`select 1 from comm_call_settings`)).length)).toBe(0);
    const cols = await t.admin.execute<{ c: string }>(sql`select column_name as c from information_schema.columns where table_name in ('comm_call_settings', 'comm_calls', 'comm_callbacks') and column_name ilike '%phone%'`);
    expect(cols.length).toBe(0);
  });

  it("only the person sets their own Online / Busy / Offline", async () => {
    await val(U.staff2, sql`select app.comm_call_set_status(${agency}::uuid, 'busy') as v`);
    expect((await one<{ status: string }>(sql`select status from comm_call_settings where user_id = ${U.staff2}`)).status).toBe("busy");
    expect(await pgError(val(U.staff2, sql`select app.comm_call_set_status(${agency}::uuid, 'away') as v`))).toBe("22023");
    expect(await pgError(val(U.clientA, sql`select app.comm_call_set_status(${agency}::uuid, 'online') as v`))).toBe("42501");
  });
});

describe("availability", () => {
  it("is off until the account has an Account Manager with calls on", async () => {
    expect(await availability(U.clientA)).toMatchObject({ enabled: false, manager: null, can_call: false });
    await t.admin.execute(sql`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agency}, ${subA}, 'Launch', ${U.am})`);
    await t.admin.execute(sql`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agency}, ${subB}, 'Launch', ${U.owner})`);
    const a = await availability(U.clientA);
    expect(a).toMatchObject({ enabled: true, state: "online", can_call: true, manager: { id: U.am } });
    expect(JSON.stringify(a)).not.toMatch(/phone|email|@/i);
    // The owner manages Bravo, without calls turned on.
    expect(await availability(U.clientB, subB)).toMatchObject({ enabled: false, state: "disabled", can_call: false });
    // Other accounts' people get nothing; the agency's own team sees the state but doesn't call.
    expect(await availability(U.clientB, subA)).toBeNull();
    expect(await availability(U.staff2)).toMatchObject({ enabled: true, can_call: false });
  });

  it("follows Busy, Offline and office hours", async () => {
    await val(U.am, sql`select app.comm_call_set_status(${agency}::uuid, 'busy') as v`);
    expect(await availability(U.clientA)).toMatchObject({ state: "busy" });
    expect(await pgHint(startCall(U.clientA))).toBe("unavailable");
    await val(U.am, sql`select app.comm_call_set_status(${agency}::uuid, 'offline') as v`);
    expect(await availability(U.clientA)).toMatchObject({ state: "offline" });
    await val(U.am, sql`select app.comm_call_set_status(${agency}::uuid, 'online') as v`);
    // Office hours on a day that isn't today (in India).
    const today = (await one<{ d: string }>(sql`select lower(to_char(now() at time zone 'Asia/Kolkata', 'Dy')) as d`)).d;
    const other = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].filter((d) => d !== today).join(",");
    await saveSettings(U.am, U.am, true, `{${other}}`);
    expect(await availability(U.clientA)).toMatchObject({ state: "after_hours", can_call: true });
    expect(await pgHint(startCall(U.clientA))).toBe("unavailable");
    await saveSettings(U.am, U.am, true);
    expect(await availability(U.clientA)).toMatchObject({ state: "online" });
  });
});

describe("calls", () => {
  it("ring the Account Manager, connect and end; each side reads only the other's description", async () => {
    const call = await startCall(U.clientA);
    const incoming = await val<{ id: string; offer: string; caller: { name: string }; client_name: string }[]>(U.am, sql`select app.comm_call_incoming() as v`);
    expect(incoming.map((c) => c.id)).toEqual([call]);
    expect(incoming[0]).toMatchObject({ offer: "v=0 offer", client_name: "Acme", role: "callee" });
    expect(await getCall(U.clientA, call)).toMatchObject({ status: "ringing", role: "caller", offer: null, answer: null });
    // Nobody else reads it or can pick it up.
    expect(await getCall(U.staff2, call)).toBeNull();
    expect(await getCall(U.clientA2, call)).toBeNull();
    expect(await as(U.staff2, async (tx) => (await tx.execute(sql`select 1 from comm_call_signals`)).length)).toBe(0);
    expect(await pgError(val(U.staff2, sql`select app.comm_call_answer(${call}::uuid, 'v=0 answer') as v`))).toBe("42501");
    expect(await pgError(val(U.clientA, sql`select app.comm_call_answer(${call}::uuid, 'v=0 answer') as v`))).toBe("42501");
    // The manager is busy while it rings.
    expect(await availability(U.clientA2)).toMatchObject({ state: "busy" });
    await val(U.am, sql`select app.comm_call_answer(${call}::uuid, 'v=0 answer') as v`);
    expect(await getCall(U.clientA, call)).toMatchObject({ status: "accepted", answer: "v=0 answer" });
    expect(await getCall(U.am, call)).toMatchObject({ status: "accepted", offer: null, answer: null });
    await ageCalls();
    expect(await pgHint(startCall(U.clientA2))).toBe("unavailable");
    expect(await endCall(U.clientA, call)).toBe("ended");
    expect(await endCall(U.am, call)).toBe("ended"); // already over: no change
    expect((await t.admin.execute(sql`select 1 from comm_call_signals where call_id = ${call}`)).length).toBe(0);
    const audit = await t.admin.execute<{ action: string }>(sql`select action from audit_log where entity_id = ${call} order by created_at`);
    expect(audit.length).toBeGreaterThanOrEqual(2);
  });

  it("can be declined, missed or cancelled; old rings expire", async () => {
    await ageCalls();
    const a = await startCall(U.clientA);
    expect(await endCall(U.am, a)).toBe("declined");
    await ageCalls();
    const b = await startCall(U.clientA);
    expect(await endCall(U.clientA, b, "missed")).toBe("missed");
    await ageCalls();
    const c = await startCall(U.clientA);
    // Starting again cancels your own earlier ring (after the 5-second wait).
    expect(await pgError(startCall(U.clientA))).toBe("22023");
    await ageCalls();
    const d = await startCall(U.clientA);
    expect(await getCall(U.clientA, c)).toMatchObject({ status: "cancelled" });
    await t.admin.execute(sql`update comm_calls set created_at = now() - interval '2 minutes' where id = ${d}`);
    expect(await getCall(U.clientA, d)).toMatchObject({ status: "missed" });
    expect(await pgError(val(U.am, sql`select app.comm_call_answer(${d}::uuid, 'v=0 answer') as v`))).toBe("22023");
    expect(await val(U.am, sql`select app.comm_call_incoming() as v`)).toEqual([]);
  });

  it("connect reliably: late ICE candidates, reconnecting (ICE restart), relayed, and why each call ended", async () => {
    await ageCalls();
    const call = await startCall(U.clientA);
    const cand = (user: string, list: unknown) =>
      val(user, sql`select app.comm_call_candidates(${call}::uuid, ${JSON.stringify(list)}::jsonb) as v`);
    const restart = (user: string, seq: number | null, sdp: string) =>
      val<number>(user, sql`select app.comm_call_restart(${call}::uuid, ${seq}::int, ${sdp}) as v`);
    // The caller's late candidates reach the callee while it rings (junk and extra fields are dropped).
    await cand(U.clientA, [
      { candidate: "candidate:1 1 udp 1 203.0.113.1 5000 typ relay", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "abc", extra: "x" },
      { candidate: "" },
      "not an object",
    ]);
    expect(await getCall(U.am, call)).toMatchObject({
      candidates: [{ candidate: "candidate:1 1 udp 1 203.0.113.1 5000 typ relay", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "abc" }],
    });
    expect(await getCall(U.clientA, call)).toMatchObject({ candidates: [], restart: null });
    expect(await pgError(cand(U.staff2, [{ candidate: "candidate:x" }]))).toBe("42501");
    expect(await pgError(cand(U.clientA, Array.from({ length: 51 }, () => ({ candidate: "candidate:x" }))))).toBe("22023");
    // Reconnecting needs a call that's on.
    expect(await pgError(restart(U.clientA, null, "v=0 restart"))).toBe("22023");
    await val(U.am, sql`select app.comm_call_answer(${call}::uuid, 'v=0 answer') as v`);
    await cand(U.am, [{ candidate: "candidate:2 1 udp 1 198.51.100.2 6000 typ srflx", sdpMid: "0", sdpMLineIndex: 0 }]);
    expect(await getCall(U.clientA, call)).toMatchObject({ candidates: [{ candidate: "candidate:2 1 udp 1 198.51.100.2 6000 typ srflx" }] });
    // Only the caller offers; the callee answers that offer's number.
    expect(await restart(U.clientA, null, "v=0 restart 1")).toBe(1);
    expect(await getCall(U.am, call)).toMatchObject({ restart: { seq: 1, offer: "v=0 restart 1", answer: null } });
    expect(await getCall(U.clientA, call)).toMatchObject({ restart: { seq: 1, offer: null, answer: null } });
    expect(await pgError(restart(U.am, 0, "v=0 restart answer"))).toBe("22023");
    expect(await pgError(restart(U.clientA, 1, "v=0 restart answer"))).toBe("42501");
    expect(await pgError(restart(U.staff2, null, "v=0 restart"))).toBe("42501");
    expect(await restart(U.am, 1, "v=0 restart answer 1")).toBe(1);
    expect(await getCall(U.clientA, call)).toMatchObject({ restart: { seq: 1, answer: "v=0 restart answer 1" } });
    expect(await pgError(restart(U.am, 1, "v=0 again"))).toBe("22023"); // answered once
    expect(await restart(U.clientA, null, "v=0 restart 2")).toBe(2);
    expect(await getCall(U.clientA, call)).toMatchObject({ restart: { seq: 2, answer: null } });
    // Relayed through TURN.
    await val(U.am, sql`select app.comm_call_connected(${call}::uuid, true) as v`);
    await val(U.clientA, sql`select app.comm_call_connected(${call}::uuid, false) as v`);
    expect(await getCall(U.clientA, call)).toMatchObject({ relayed: true });
    expect(await pgError(val(U.staff2, sql`select app.comm_call_connected(${call}::uuid, true) as v`))).toBe("42501");
    // The connection dropped and didn't come back.
    expect(await val(U.clientA, sql`select app.comm_call_end(${call}::uuid, 'failed', 'dropped') as v`)).toBe("failed");
    expect(await getCall(U.am, call)).toMatchObject({ status: "failed", end_reason: "dropped", candidates: [], restart: null });
    expect(await pgError(restart(U.clientA, null, "v=0 late"))).toBe("22023");
    await cand(U.clientA, [{ candidate: "candidate:late" }]); // ended: nothing to add to, no error

    const reason = async (id: string) => (await getCall(U.clientA, id))!.end_reason;
    await ageCalls();
    const a = await startCall(U.clientA);
    await endCall(U.am, a);
    expect(await reason(a)).toBe("declined");
    await ageCalls();
    const b = await startCall(U.clientA);
    await endCall(U.clientA, b, "missed");
    expect(await reason(b)).toBe("no_answer");
    await ageCalls();
    const c = await startCall(U.clientA);
    await val(U.clientA, sql`select app.comm_call_end(${c}::uuid, null, 'page_closed') as v`);
    expect(await reason(c)).toBe("page_closed");
    await ageCalls();
    const d = await startCall(U.clientA);
    expect(await val(U.clientA, sql`select app.comm_call_end(${d}::uuid, 'failed', null) as v`)).toBe("failed");
    expect(await reason(d)).toBe("no_route");
    await ageCalls();
    const e = await startCall(U.clientA);
    await val(U.am, sql`select app.comm_call_answer(${e}::uuid, 'v=0 answer') as v`);
    await endCall(U.am, e);
    expect(await reason(e)).toBe("hung_up");
    await ageCalls();
    const f = await startCall(U.clientA);
    await t.admin.execute(sql`update comm_calls set created_at = now() - interval '2 minutes' where id = ${f}`);
    expect(await reason(f)).toBe("no_answer");
  });

  it("are for the client's people: the team doesn't call itself through a client chat", async () => {
    await ageCalls();
    expect(await pgError(startCall(U.staff2))).toBe("42501");
    expect(await pgError(startCall(U.am))).toBe("42501");
    expect(await pgError(startCall(U.clientB))).toBe("42501");
    expect(await pgError(val(U.clientA, sql`select app.comm_call_start(${subA}::uuid, '') as v`))).toBe("22023");
  });

  it("push once to the person being called, with a link that answers", async () => {
    await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values
      (${U.am}, 'https://push.example/am', ${"p".repeat(87)}, ${"a".repeat(22)}), (${U.clientA}, 'https://push.example/client-a', ${"q".repeat(87)}, ${"b".repeat(22)})`);
    await ageCalls();
    const call = await startCall(U.clientA);
    const claim = () => withService(t.admin, (tx) => tx.execute<{ user_id: string; title: string; body: string; link: string; tag: string; subs: { endpoint: string }[] }>(
      sql`select * from app.comm_call_alert_claim('call', ${call}::uuid)`));
    const rows = [...(await claim())];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ user_id: U.am, title: "Acme is calling", link: `/agency/${agency}/chat?c=${subA}&call=${call}`, tag: `call-${call}` });
    expect(rows[0]!.subs.map((s) => s.endpoint)).toEqual(["https://push.example/am"]);
    expect([...(await claim())]).toHaveLength(0);
    // While it rings, the sender reads its state to push again; afterwards to say it was missed.
    type Ring = { status: string; end_reason: string | null; age_ms: number; user_id: string; tag: string; missed_title: string; missed_link: string; subs: { endpoint: string }[] };
    const ring = async (id: string) => [...(await withService(t.admin, (tx) => tx.execute<Ring>(sql`select * from app.comm_call_ring_state(${id}::uuid)`)))];
    expect(await ring(call)).toMatchObject([{ status: "ringing", user_id: U.am, tag: `call-${call}`, missed_title: "Missed call from Acme", missed_link: `/agency/${agency}/chat?c=${subA}` }]);
    expect((await ring(call))[0]!.subs.map((s) => s.endpoint)).toEqual(["https://push.example/am"]);
    expect(await pgError(val(U.am, sql`select count(*) as v from app.comm_call_ring_state(${call}::uuid)`))).toBe("42501");
    await endCall(U.clientA, call, "missed");
    expect(await ring(call)).toMatchObject([{ status: "missed", end_reason: "no_answer" }]);
    // A call whose first push never went out, or an old one, gives nothing.
    await ageCalls();
    const quiet = await startCall(U.clientA);
    expect(await ring(quiet)).toEqual([]);
    await endCall(U.clientA, quiet);
    await t.admin.execute(sql`update comm_calls set created_at = now() - interval '3 minutes' where id = ${call}`);
    expect(await ring(call)).toEqual([]);
  });
});

describe("callbacks", () => {
  let callback: string;

  it("a client asks; it's a message in # General with a card for the Account Manager", async () => {
    const soon = new Date(Date.now() + 2 * 3600_000).toISOString();
    callback = await val<string>(U.clientA, sql`select app.comm_request_callback(${subA}::uuid, ${soon}::timestamptz, ${"About the launch\u0007"}) as v`);
    const row = await one<{ status: string; assignee_user_id: string; requested_by: string; note: string; body: string; is_default: boolean }>(sql`
      select cb.status, cb.assignee_user_id, cb.requested_by, cb.note, m.body, tp.is_default
      from comm_callbacks cb join comm_messages m on m.id = cb.message_id join comm_topics tp on tp.id = m.topic_id where cb.id = ${callback}`);
    expect(row).toMatchObject({ status: "pending", assignee_user_id: U.am, requested_by: U.clientA, note: "About the launch", is_default: true });
    expect(row.body).toMatch(/^Requested a callback for \w{3} \d{2} \w{3}, \d{1,2}:\d{2} [ap]m\nAbout the launch$/);
    // Readable by whoever reads the chat; not by another account.
    expect(await as(U.am, async (tx) => (await tx.execute(sql`select 1 from comm_callbacks where id = ${callback}`)).length)).toBe(1);
    expect(await as(U.clientA2, async (tx) => (await tx.execute(sql`select 1 from comm_callbacks where id = ${callback}`)).length)).toBe(1);
    expect(await as(U.clientB, async (tx) => (await tx.execute(sql`select 1 from comm_callbacks where id = ${callback}`)).length)).toBe(0);
    const conv = await clientConv(subA);
    expect(await val(U.clientB, sql`select app.comm_callback_cards(${conv}::uuid) as v`)).toEqual([]);
    expect(await val(U.clientA2, sql`select app.comm_callback_cards(${conv}::uuid) as v`)).toMatchObject([{ id: callback, requester: "calls-clienta", assignee: "calls-am", status: "pending" }]);
    // It pushes to the Account Manager once.
    const claim = () => withService(t.admin, (tx) => tx.execute<{ user_id: string; title: string; link: string }>(sql`select * from app.comm_call_alert_claim('callback', ${callback}::uuid)`));
    const rows = [...(await claim())];
    expect(rows).toMatchObject([{ user_id: U.am, title: "Acme asked for a callback" }]);
    expect(rows[0]!.link).toMatch(new RegExp(`^/agency/${agency}/chat\\?c=${subA}&topic=`));
    expect([...(await claim())]).toHaveLength(0);
  });

  it("refuses bad times, long notes, the team and other accounts", async () => {
    const past = new Date(Date.now() - 3600_000).toISOString();
    const far = new Date(Date.now() + 90 * 86400_000).toISOString();
    const soon = new Date(Date.now() + 3600_000).toISOString();
    expect(await pgError(val(U.clientA, sql`select app.comm_request_callback(${subA}::uuid, ${past}::timestamptz, '') as v`))).toBe("22023");
    expect(await pgError(val(U.clientA, sql`select app.comm_request_callback(${subA}::uuid, ${far}::timestamptz, '') as v`))).toBe("22023");
    expect(await pgError(val(U.clientA, sql`select app.comm_request_callback(${subA}::uuid, ${soon}::timestamptz, ${"x".repeat(501)}) as v`))).toBe("22023");
    expect(await pgError(val(U.am, sql`select app.comm_request_callback(${subA}::uuid, ${soon}::timestamptz, '') as v`))).toBe("42501");
    expect(await pgError(val(U.clientB, sql`select app.comm_request_callback(${subA}::uuid, ${soon}::timestamptz, '') as v`))).toBe("42501");
  });

  it("the team schedules or closes it; the person who asked can only cancel", async () => {
    const update = (user: string, status: string, at: string | null = null) =>
      val(user, sql`select app.comm_callback_update(${callback}::uuid, ${status}, ${at}::timestamptz) as v`);
    expect(await pgError(update(U.clientA, "done"))).toBe("42501");
    expect(await pgError(update(U.clientA2, "cancelled"))).toBe("42501");
    expect(await pgError(update(U.clientB, "cancelled"))).toBe("42501");
    expect(await pgError(update(U.am, "scheduled"))).toBe("22023");
    const tomorrow = new Date(Date.now() + 86400_000).toISOString();
    await update(U.am, "scheduled", tomorrow);
    expect(await one(sql`select status, scheduled_for is not null as s from comm_callbacks where id = ${callback}`)).toEqual({ status: "scheduled", s: true });
    await update(U.am, "pending");
    expect(await one(sql`select status, scheduled_for is null as s from comm_callbacks where id = ${callback}`)).toEqual({ status: "pending", s: true });
  });

  it("\"Call back now\" rings the person who asked, and answering closes the card", async () => {
    await ageCalls();
    expect(await pgError(val(U.clientA, sql`select app.comm_call_back(${callback}::uuid, 'v=0 offer') as v`))).toBe("42501");
    const call = await val<string>(U.staff2, sql`select app.comm_call_back(${callback}::uuid, 'v=0 offer') as v`);
    expect(await getCall(U.clientA, call)).toMatchObject({ role: "callee", direction: "to_client", callback_id: callback, offer: "v=0 offer" });
    const push = [...(await withService(t.admin, (tx) => tx.execute<{ user_id: string; title: string; link: string }>(sql`select * from app.comm_call_alert_claim('call', ${call}::uuid)`)))];
    expect(push[0]).toMatchObject({ user_id: U.clientA, link: `/s/${subA}/team-chat?call=${call}` });
    expect(push[0]!.title).toMatch(/is calling you back$/);
    await val(U.clientA, sql`select app.comm_call_answer(${call}::uuid, 'v=0 answer') as v`);
    expect(await one(sql`select status, done_by from comm_callbacks where id = ${callback}`)).toEqual({ status: "done", done_by: U.staff2 });
    await endCall(U.staff2, call);
    await ageCalls();
    expect(await pgError(val(U.staff2, sql`select app.comm_call_back(${callback}::uuid, 'v=0 offer') as v`))).toBe("22023");
  });

  it("the person who asked can cancel their own open callback", async () => {
    const soon = new Date(Date.now() + 3600_000).toISOString();
    const id = await val<string>(U.clientA2, sql`select app.comm_request_callback(${subA}::uuid, ${soon}::timestamptz, '') as v`);
    await val(U.clientA2, sql`select app.comm_callback_update(${id}::uuid, 'cancelled', null) as v`);
    expect((await one<{ status: string }>(sql`select status from comm_callbacks where id = ${id}`)).status).toBe("cancelled");
    expect(await pgError(val(U.clientA2, sql`select app.comm_callback_update(${id}::uuid, 'pending', null) as v`))).toBe("42501");
  });
});

describe("voice notes", () => {
  const audioFile = (sub: string, mime = "audio/webm", ext = "webm") => ({
    bucket: "library", storage: "supabase", path: `${sub}/chat/${crypto.randomUUID()}.${ext}`, name: "Voice note.webm", mime, size: 2048,
  });
  const postWith = async (user: string, files: unknown[]) => {
    const conv = await clientConv(subA);
    const topic = (await one<{ id: string }>(sql`select id from comm_topics where conversation_id = ${conv} and is_default`)).id;
    return val<string>(user, sql`select app.comm_post_message(${topic}::uuid, '', null::uuid, false, '{}'::uuid[], ${JSON.stringify(files)}::jsonb) as v`);
  };

  it("a recording in the chat is kept in the Library and marked for the Account Manager", async () => {
    const msg = await postWith(U.clientA, [audioFile(subA)]);
    expect(await one(sql`select ma.mime, ma.bucket, f.name as folder from comm_attachments a join media_assets ma on ma.id = a.media_asset_id
      left join media_folders f on f.id = ma.folder_id where a.message_id = ${msg}`)).toMatchObject({ mime: "audio/webm", bucket: "library" });
    const note = await val<string>(U.clientA, sql`select app.comm_voice_note_record(${msg}::uuid, 75000) as v`);
    expect(await one(sql`select for_user_id, duration_ms from comm_voice_notes where id = ${note}`)).toEqual({ for_user_id: U.am, duration_ms: 75000 });
    // Again is a no-op; someone else's message isn't theirs to mark.
    expect(await val(U.clientA, sql`select app.comm_voice_note_record(${msg}::uuid, 75000) as v`)).toBeNull();
    expect(await pgError(val(U.clientA2, sql`select app.comm_voice_note_record(${msg}::uuid, 1000) as v`))).toBe("42501");
    expect(await as(U.clientB, async (tx) => (await tx.execute(sql`select 1 from comm_voice_notes`)).length)).toBe(0);
    const push = [...(await withService(t.admin, (tx) => tx.execute<{ user_id: string; title: string; body: string }>(sql`select * from app.comm_call_alert_claim('voice_note', ${note}::uuid)`)))];
    expect(push).toMatchObject([{ user_id: U.am, title: "Acme sent a voice note" }]);
    expect(push[0]!.body).toMatch(/ · 1:15$/);
  });

  it("must be exactly one audio file", async () => {
    const pdf = await postWith(U.clientA, [{ ...audioFile(subA, "application/pdf", "pdf"), name: "a.pdf" }]);
    expect(await pgError(val(U.clientA, sql`select app.comm_voice_note_record(${pdf}::uuid, 1000) as v`))).toBe("22023");
    const two = await postWith(U.clientA, [audioFile(subA), audioFile(subA)]);
    expect(await pgError(val(U.clientA, sql`select app.comm_voice_note_record(${two}::uuid, 1000) as v`))).toBe("22023");
  });
});

describe("calls both ways (1467)", () => {
  const callClient = (by: string, callee: string, sub = subA) =>
    val<string>(by, sql`select app.comm_call_client(${sub}::uuid, ${callee}::uuid, 'v=0 offer') as v`);
  type Logged = { id: string; direction: string; status: string; duration_s: number | null; caller: { id: string; name: string }; callee: { id: string } };
  const log = (user: string, sub = subA) => val<Logged[]>(user, sql`select app.comm_call_log(${sub}::uuid) as v`);
  const lines = async (call: string) =>
    [...(await t.admin.execute<{ topic_default: boolean; e: Record<string, unknown> }>(sql`select t.is_default as topic_default, m.system_event as e
      from comm_messages m join comm_topics t on t.id = m.topic_id where m.kind = 'system' and m.system_event->>'call_id' = ${call}`))];

  it("the team calls one of the client's people; the callee must be on the account, not the team", async () => {
    await ageCalls();
    const call = await callClient(U.am, U.clientA);
    expect(await getCall(U.clientA, call)).toMatchObject({ direction: "to_client", role: "callee", status: "ringing", offer: "v=0 offer" });
    // The push says "is calling" (not "calling you back": no callback request behind it), and so does the repeat.
    await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (${U.clientA}, 'https://push.example/both-ways', ${"r".repeat(87)}, ${"c".repeat(22)}) on conflict do nothing`);
    const [push] = [...(await withService(t.admin, (tx) => tx.execute<{ user_id: string; title: string }>(sql`select * from app.comm_call_alert_claim('call', ${call}::uuid)`)))];
    expect(push).toMatchObject({ user_id: U.clientA });
    expect(push!.title).toMatch(/ is calling$/);
    const [ring] = [...(await withService(t.admin, (tx) => tx.execute<{ title: string }>(sql`select * from app.comm_call_ring_state(${call}::uuid)`)))];
    expect(ring!.title).toMatch(/ is calling$/);
    await t.admin.execute(sql`delete from push_subscriptions where endpoint = 'https://push.example/both-ways'`);
    // Busy: someone else on the team can't ring them at the same time.
    expect(await pgHint(callClient(U.owner, U.clientA))).toBe("unavailable");
    expect(await endCall(U.clientA, call)).toBe("declined");
    await ageCalls();
    expect(await pgError(callClient(U.am, U.clientB))).toBe("22023");
    expect(await pgError(callClient(U.am, U.staff2))).toBe("22023");
    expect(await pgError(callClient(U.am, U.am))).toBe("22023");
    expect(await pgError(callClient(U.clientA, U.clientA2))).toBe("42501");
    expect(await pgError(callClient(U.clientB, U.clientA))).toBe("42501");
    expect(await pgError(val(U.am, sql`select app.comm_call_client(${subA}::uuid, ${U.clientA}::uuid, '') as v`))).toBe("22023");
  });

  it("every finished call leaves one line in # General, with how long it lasted", async () => {
    await ageCalls();
    const call = await callClient(U.am, U.clientA);
    await val(U.clientA, sql`select app.comm_call_answer(${call}::uuid, 'v=0 answer') as v`);
    expect(await lines(call)).toEqual([]);
    await t.admin.execute(sql`update comm_calls set answered_at = now() - interval '95 seconds' where id = ${call}`);
    expect(await endCall(U.am, call)).toBe("ended");
    const [line, ...more] = await lines(call);
    expect(more).toEqual([]);
    expect(line).toMatchObject({ topic_default: true, e: { type: "call", status: "ended", end_reason: "hung_up", direction: "to_client", caller: U.am, callee: U.clientA } });
    expect(line!.e.duration_s).toBeGreaterThanOrEqual(95);
    // Everyone in the chat reads it (unlike move notes); other accounts don't.
    const seen = (u: string) => val<number>(u, sql`select count(*)::int as v from comm_messages where system_event->>'call_id' = ${call}`);
    expect(await seen(U.clientA2)).toBe(1);
    expect(await seen(U.clientB)).toBe(0);
    // Ending it again changes nothing and adds no line.
    await endCall(U.clientA, call);
    expect(await lines(call)).toHaveLength(1);
    // A missed call from the client: a line without a duration. Lines don't count as unread or push.
    await ageCalls();
    const missed = await startCall(U.clientA);
    await endCall(U.clientA, missed, "missed");
    expect(await lines(missed)).toMatchObject([{ e: { status: "missed", end_reason: "no_answer", direction: "to_agency", duration_s: null } }]);
    expect((await one<{ n: number }>(sql`select count(*)::int as n from comm_push_queue q join comm_messages m on m.id = q.message_id where m.kind = 'system'`)).n).toBe(0);
  });

  it("the Calls tab: the team sees all of a client's calls, the client's people only their own", async () => {
    const team = await log(U.owner);
    expect(team.length).toBeGreaterThanOrEqual(3);
    expect(team.map((c) => c.direction)).toContain("to_client");
    expect(team.find((c) => c.status === "ended")!.duration_s).toBeGreaterThanOrEqual(95);
    const mine = await log(U.clientA);
    expect(mine.map((c) => c.id)).toEqual(team.filter((c) => c.caller.id === U.clientA || c.callee.id === U.clientA).map((c) => c.id));
    expect(await log(U.clientA2)).toEqual([]);
    expect(await pgError(log(U.clientB))).toBe("42501");
  });
});
