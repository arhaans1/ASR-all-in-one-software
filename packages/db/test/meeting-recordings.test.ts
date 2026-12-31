import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * The meeting notetaker (1537, 1540, docs/NOTETAKER.md): recordings that follow bookings, what people may do, the bot's steps and
 * the transcriber's.
 */

let t: TestDb;
const U = {} as Record<"owner" | "client" | "viewer" | "other", string>;
let agency: string;
let sub: string;
let calendar: string;
let contact: string;

const MEET = "https://meet.google.com/abc-defg-hij";
const val = async <T>(userId: string, query: ReturnType<typeof sql>) => (await withUser(t.admin, { sub: userId }, (tx: UserTx) => tx.execute<{ v: T }>(query)))[0]!.v;
const service = async <T>(query: ReturnType<typeof sql>) => (await withService(t.admin, (tx) => tx.execute<{ v: T }>(query)))[0]!.v;
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))][0] as T;
const message = async (p: Promise<unknown>) => p.then(() => null, (e: { message?: string; cause?: { message?: string } }) => e.cause?.message ?? e.message ?? "error");
type Rec = { id: string; status: string; cancel_reason: string | null; error: string | null; meet_url: string; title: string; kind: string; contact_id: string | null; starts_at: string; claim: string | null; stop_requested: boolean; transcript_status: string; summary_status: string; transcript_error?: string | null; path: string | null; attempts: number; duration_ms: number; run_attempts: number; summary_error: string | null };
const recs = async (appointment: string) => [...(await t.admin.execute(sql`select * from meeting_recordings where appointment_id = ${appointment} order by created_at, id`))] as unknown as Rec[];
const rec = (id: string) => one<Rec>(sql`select * from meeting_recordings where id = ${id}`);

const book = async (o: { inMinutes?: number; url?: string | null; status?: string; contact?: string | null } = {}) =>
  (await one<{ id: string }>(sql`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, meeting_url, status)
    values (${agency}, ${sub}, ${calendar}, ${o.contact === undefined ? contact : o.contact}, now() + make_interval(mins => ${o.inMinutes ?? 60}::int), now() + make_interval(mins => ${(o.inMinutes ?? 60) + 30}::int),
      ${o.url === undefined ? MEET : o.url}, ${o.status ?? "booked"}) returning id`)).id;
type Job = { id: string; claim: string; url: string; botName: string };
const sync = (active: { id: string; claim: string; state: string }[] = [], free = 4, worker = "bot-1") =>
  service<{ jobs: Job[]; stop: string[]; waiting: number }>(sql`select app.meeting_bot_sync(${worker}, '1', 4, ${free}::int, ${JSON.stringify(active)}::jsonb) as v`);
const finish = (j: Job, o: { turns?: unknown[]; path?: string } = {}) =>
  service<boolean>(sql`select app.meeting_bot_finish(${j.id}::uuid, ${j.claim}::uuid, ${o.path ?? `${sub}/meetings/${j.id}/audio.webm`}, 'audio/webm', 5000::bigint, 60000, '["Asha"]'::jsonb, ${JSON.stringify(o.turns ?? [])}::jsonb, null) as v`);
const record = (user: string, o: { kind?: string; contact?: string | null; url?: string; at?: Date | null } = {}) =>
  val<string>(user, sql`select app.meeting_record(${sub}::uuid, ${o.kind ?? "client"}, ${o.contact ?? null}::uuid, ${o.url ?? MEET}, null, ${o.at?.toISOString() ?? null}::timestamptz, 30) as v`);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "client", "viewer", "other"] as const) U[k] = await t.createUser(`meet-${k}@example.com`);
  agency = await val<string>(U.owner, sql`select app.create_agency('Bright Agency', 'bright-meet') as v`);
  await val<string>(U.other, sql`select app.create_agency('Other Agency', 'other-meet') as v`);
  const [s] = await t.admin.insert(subAccounts).values({ agencyId: agency, name: "Client One" }).returning();
  sub = s!.id;
  await t.admin.insert(subAccountMembers).values([
    { subAccountId: sub, agencyId: agency, userId: U.client, role: "admin", modules: ["contacts", "calendars"] },
    { subAccountId: sub, agencyId: agency, userId: U.viewer, role: "user", modules: ["calendars"] },
  ]);
  await t.admin.execute(sql`insert into meeting_agency_access (agency_id, enabled) values (${agency}, true)`);
  await t.admin.execute(sql`insert into meeting_account_access (sub_account_id, agency_id, enabled) values (${sub}, ${agency}, true)`);
  calendar = (await one<{ id: string }>(sql`insert into calendars (agency_id, sub_account_id, name, auto_record_meetings) values (${agency}, ${sub}, 'CAM Call', true) returning id`)).id;
  contact = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agency}, ${sub}, 'Asha', 'Rao', 'asha@example.com') returning id`)).id;
});
beforeEach(async () => {
  await t.admin.execute(sql`delete from appointments`);
  await t.admin.execute(sql`delete from meeting_recordings`);
  await t.admin.execute(sql`delete from storage_trash`);
  await t.admin.execute(sql`delete from meeting_bot_workers`);
  await t.admin.execute(sql`update calendars set auto_record_meetings = true, location = null`);
});
afterAll(() => t?.cleanup());

describe("why a try failed, and the notetaker as a guest (1541)", () => {
  type Guest = { id: string; want: boolean; event_id: string | null; guest_email: string | null; guest_event_id: string | null; calendar_id: string | null; owner_user_id: string | null };
  const BOT = "bot@example.com";
  const claim = async (email: string | null = BOT) => [...(await withService(t.admin, (tx) => tx.execute<Guest>(sql`select * from app.meeting_guest_claim(${email}, null::uuid)`)))];
  const done = (id: string, email: string | null, event: string | null) => service(sql`select app.meeting_guest_done(${id}::uuid, ${email}, ${event}) as v`);
  const synced = async (event = "ev_1", inMinutes = 60) => {
    const a = await book({ inMinutes });
    await t.admin.execute(sql`update appointments set external_event_id = ${event}, external_owner_user_id = ${U.owner} where id = ${a}`);
    return { a, r: (await recs(a))[0]!.id };
  };

  it("keeps what the page said and only its own picture, which goes with the recording", async () => {
    const fail = (j: Job, shot: string) => service<string>(sql`select app.meeting_bot_failed(${j.id}::uuid, ${j.claim}::uuid, 'google_blocked', false, 'You can''t join this video call', ${shot}) as v`);
    const id = await record(U.owner);
    const [j] = (await sync()).jobs;
    expect(await fail({ ...j!, claim: randomUUID() }, "x")).toBeNull();
    expect(await fail(j!, `${sub}/meetings/${id}/join.jpg`)).toBe("failed");
    expect(await rec(id)).toMatchObject({ error: "google_blocked", join_detail: "You can't join this video call", join_shot: `${sub}/meetings/${id}/join.jpg` });
    await val(U.owner, sql`select app.meeting_delete(${id}::uuid) as v`);
    expect([...(await t.admin.execute(sql`select path from storage_trash`))]).toEqual([{ path: `${sub}/meetings/${id}/join.jpg` }]);
    const other = await record(U.owner);
    expect(await fail((await sync()).jobs[0]!, "someone/else.jpg")).toBe("failed");
    expect(await rec(other)).toMatchObject({ join_shot: null });
  });

  it("is asked for once per event, again after a while when it failed, and on a new event", async () => {
    await book(); // No event yet.
    expect(await claim()).toEqual([]);
    const { a, r } = await synced("ev_1", 180);
    expect(await claim(null)).toEqual([]);
    expect(await claim()).toMatchObject([{ id: r, want: true, event_id: "ev_1", calendar_id: calendar, owner_user_id: U.owner }]);
    expect(await claim()).toEqual([]);
    await t.admin.execute(sql`update meeting_recordings set guest_due_at = now() where id = ${r}`);
    expect(await claim()).toHaveLength(1);
    await done(r, BOT, "ev_1");
    expect(await claim()).toEqual([]);
    await t.admin.execute(sql`update appointments set external_event_id = 'ev_2' where id = ${a}`);
    expect(await claim()).toMatchObject([{ id: r, event_id: "ev_2", guest_event_id: "ev_1" }]);
    // Pasted links have no event here, and people can't ask for this.
    await record(U.owner, { url: "https://meet.google.com/zzz-zzzz-zzz" });
    expect(await claim()).toEqual([]);
    expect(await message(withUser(t.admin, { sub: U.owner }, (tx) => tx.execute(sql`select * from app.meeting_guest_claim(${BOT}, null::uuid)`)))).toMatch(/permission denied/);
  });

  it("is taken off when the recording is canceled, the calendar or the account is turned off, or nobody is to be invited", async () => {
    const { r } = await synced();
    await claim();
    await done(r, BOT, "ev_1");
    const off = { id: r, want: false, guest_event_id: "ev_1", guest_email: BOT };
    await t.admin.execute(sql`update calendars set auto_record_meetings = false`);
    expect(await claim()).toMatchObject([off]);
    // Turned on again before Google answered: it stays, without waiting for the next try.
    await t.admin.execute(sql`update calendars set auto_record_meetings = true`);
    expect(await claim()).toEqual([]);
    await val(U.owner, sql`select app.meeting_stop(${r}::uuid) as v`);
    expect(await claim()).toMatchObject([off]);
    expect(await message(val(U.owner, sql`select app.meeting_delete(${r}::uuid) as v`))).toMatch(/still being taken off/);
    await done(r, null, null);
    expect(await claim()).toEqual([]);
    await val(U.owner, sql`select app.meeting_delete(${r}::uuid) as v`);
    expect(await rec(r)).toBeUndefined();

    const next = await synced("ev_3", 300);
    await claim();
    await done(next.r, BOT, "ev_3");
    expect(await claim(null)).toMatchObject([{ id: next.r, want: false }]);
  });
});

describe("recordings follow bookings on an auto-record calendar", () => {
  it("plans one once the Meet link is there, moves and cancels it with the booking, and brings it back", async () => {
    const a = await book({ url: null });
    expect(await recs(a)).toEqual([]);
    await t.admin.execute(sql`update appointments set meeting_url = ${`${MEET.toUpperCase().replace("HTTPS://MEET.GOOGLE.COM", "https://meet.google.com")}?authuser=0`} where id = ${a}`);
    const [r] = await recs(a);
    expect(r).toMatchObject({ status: "scheduled", meet_url: MEET, title: "CAM Call: Asha Rao", kind: "contact", contact_id: contact });

    await t.admin.execute(sql`update appointments set starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day' where id = ${a}`);
    const [moved, ...rest] = await recs(a);
    expect(rest).toEqual([]);
    expect(new Date(moved!.starts_at).getTime() - new Date(r!.starts_at).getTime()).toBe(86_400_000);

    await t.admin.execute(sql`update appointments set status = 'cancelled' where id = ${a}`);
    expect(await recs(a)).toMatchObject([{ status: "canceled", cancel_reason: "appointment" }]);
    await t.admin.execute(sql`update appointments set status = 'booked' where id = ${a}`);
    expect(await recs(a)).toMatchObject([{ status: "scheduled", cancel_reason: null }]);

    await t.admin.execute(sql`delete from appointments where id = ${a}`);
    expect(await rec(r!.id)).toMatchObject({ status: "canceled", cancel_reason: "appointment", appointment_id: null });
  });

  it("only booked, future, Google Meet bookings; none on other calendars", async () => {
    expect(await recs(await book({ url: "https://zoom.us/j/123" }))).toEqual([]);
    expect(await recs(await book({ inMinutes: -120 }))).toEqual([]);
    const pending = await book({ status: "pending_payment", inMinutes: 200 });
    expect(await recs(pending)).toEqual([]);
    await t.admin.execute(sql`update appointments set status = 'booked' where id = ${pending}`);
    expect(await recs(pending)).toHaveLength(1);
    // No contact: the agency's team only.
    expect(await recs(await book({ contact: null, inMinutes: 300 }))).toMatchObject([{ kind: "internal", contact_id: null }]);
  });

  it("the calendar's switch covers bookings already made, and a link typed as its location counts", async () => {
    await t.admin.execute(sql`update calendars set auto_record_meetings = false`);
    const a = await book({ url: null });
    await t.admin.execute(sql`update calendars set location = ${MEET}`);
    expect(await recs(a)).toEqual([]);
    await t.admin.execute(sql`update calendars set auto_record_meetings = true`);
    expect(await recs(a)).toMatchObject([{ status: "scheduled", meet_url: MEET }]);
    await t.admin.execute(sql`update calendars set auto_record_meetings = false`);
    expect(await recs(a)).toMatchObject([{ status: "canceled", cancel_reason: "calendar_off" }]);
    await t.admin.execute(sql`update calendars set auto_record_meetings = true`);
    expect(await recs(a)).toMatchObject([{ status: "scheduled" }]);
  });

  it("one a person canceled stays canceled; a finished one gets a new recording when the booking moves", async () => {
    const a = await book();
    const [r] = await recs(a);
    await val(U.client, sql`select app.meeting_stop(${r!.id}::uuid) as v`);
    await t.admin.execute(sql`update appointments set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' where id = ${a}`);
    expect(await recs(a)).toMatchObject([{ status: "canceled", cancel_reason: "manual" }]);

    const b = await book({ inMinutes: 1 });
    const { jobs } = await sync();
    expect(jobs).toHaveLength(1);
    expect(await finish(jobs[0]!)).toBe(true);
    await t.admin.execute(sql`update appointments set status = 'completed' where id = ${b}`);
    expect(await recs(b)).toMatchObject([{ status: "ready" }]);
    await t.admin.execute(sql`update appointments set status = 'booked', starts_at = now() + interval '2 days', ends_at = now() + interval '49 hours' where id = ${b}`);
    expect((await recs(b)).map((x) => x.status)).toEqual(["ready", "scheduled"]);
  });

  it("a booking that moves while the bot is on its way sends the bot away; a recording is left alone", async () => {
    const a = await book({ inMinutes: 1 });
    const [j] = (await sync()).jobs;
    await t.admin.execute(sql`update appointments set starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day' where id = ${a}`);
    expect(await recs(a)).toMatchObject([{ status: "scheduled", claim: null, attempts: 0 }]);
    expect(await sync([{ id: j!.id, claim: j!.claim, state: "joining" }])).toMatchObject({ jobs: [], stop: [j!.id] });

    const b = await book({ inMinutes: 1 });
    const [k] = (await sync()).jobs;
    await sync([{ id: k!.id, claim: k!.claim, state: "recording" }]);
    await t.admin.execute(sql`update appointments set status = 'cancelled' where id = ${b}`);
    expect(await recs(b)).toMatchObject([{ status: "recording" }]);
  });

  it("merging contacts moves their recordings", async () => {
    const dup = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name) values (${agency}, ${sub}, 'Asha dup') returning id`)).id;
    const id = await record(U.owner, { kind: "contact", contact: dup });
    await val(U.owner, sql`select app.merge_contacts(${contact}::uuid, ${dup}::uuid) as v`);
    expect(await rec(id)).toMatchObject({ contact_id: contact });
  });
});

describe("what people can do", () => {
  it("records a pasted link: contacts' people for a contact, the agency's team for the client", async () => {
    const mine = await record(U.client, { kind: "contact", contact, url: `Join: ${MEET}?hs=1` });
    expect(await rec(mine)).toMatchObject({ kind: "contact", meet_url: MEET, title: "Google Meet call", status: "scheduled" });
    expect(await message(record(U.client))).toMatch(/not allowed/);
    expect(await message(record(U.viewer, { kind: "contact", contact }))).toMatch(/not allowed/);
    expect(await message(record(U.other))).toMatch(/not allowed/);
    expect(await message(record(U.owner))).toMatch(/already set to join/);
    expect(await message(record(U.owner, { url: "https://zoom.us/j/1" }))).toMatch(/Google Meet link/);
    const hub = await record(U.owner, { url: "https://meet.google.com/xyz-abcd-efg" });
    const seen = async (u: string) => (await withUser(t.admin, { sub: u }, (tx) => tx.execute<{ id: string }>(sql`select id from meeting_recordings`))).map((r) => r.id).sort();
    expect(await seen(U.owner)).toEqual([mine, hub].sort());
    expect(await seen(U.client)).toEqual([mine]);
    expect(await seen(U.viewer)).toEqual([]);
    expect(await seen(U.other)).toEqual([]);
    expect(await message(val(U.client, sql`select app.meeting_delete(${hub}::uuid) as v`))).toMatch(/not allowed/);
  });

  it("stop ends a recording and keeps it; delete waits for that and queues the sound for removal", async () => {
    const id = await record(U.owner);
    const [j] = (await sync()).jobs;
    await sync([{ id, claim: j!.claim, state: "recording" }]);
    expect(await message(val(U.owner, sql`select app.meeting_delete(${id}::uuid) as v`))).toMatch(/stop the recording/);
    await val(U.owner, sql`select app.meeting_stop(${id}::uuid) as v`);
    expect((await sync([{ id, claim: j!.claim, state: "recording" }])).stop).toEqual([id]);
    expect(await finish(j!)).toBe(true);
    await val(U.owner, sql`select app.meeting_delete(${id}::uuid) as v`);
    expect(await one(sql`select path from storage_trash`)).toEqual({ path: `${sub}/meetings/${id}/audio.webm` });
  });

  it("the notetaker's name: the agency's own, or one an owner picks", async () => {
    const setup = (u: string) => val<{ name: string; canRename: boolean; worker: string } | null>(u, sql`select app.meeting_setup(${sub}::uuid) as v`);
    expect(await setup(U.owner)).toEqual({ enabled: true, hub: false, name: "Bright Agency Notetaker", canRename: true, worker: "none" });
    await sync();
    expect(await setup(U.client)).toEqual({ enabled: true, hub: false, name: "Bright Agency Notetaker", canRename: false, worker: "online" });
    await t.admin.execute(sql`update meeting_bot_workers set last_seen_at = now() - interval '5 minutes'`);
    expect((await setup(U.owner))!.worker).toBe("offline");
    expect(await setup(U.other)).toBeNull();
    expect(await message(val(U.client, sql`select app.meeting_set_bot_name(${agency}::uuid, 'Mine') as v`))).toMatch(/owner or team managers/);
    await val(U.owner, sql`select app.meeting_set_bot_name(${agency}::uuid, ' Scribe ') as v`);
    await record(U.owner);
    expect((await sync()).jobs[0]!.botName).toBe("Scribe");
    await t.admin.execute(sql`delete from meeting_bot_settings`);
  });
});

describe("the bot", () => {
  it("gets meetings about to start, up to what it can take, each once", async () => {
    await book({ inMinutes: 10 });
    expect((await sync()).jobs).toEqual([]);
    const ids = [await record(U.owner, { url: "https://meet.google.com/aaa-aaaa-aaa" }), await record(U.owner, { url: "https://meet.google.com/bbb-bbbb-bbb" })];
    expect((await sync([], 0)).jobs).toEqual([]);
    const first = (await sync([], 1)).jobs;
    const second = (await sync([], 4, "bot-2")).jobs;
    expect([...first, ...second].map((x) => x.id).sort()).toEqual([...ids].sort());
    expect(first).toHaveLength(1);
  });

  it("tries again when it couldn't get in for a passing reason, three times at most", async () => {
    const id = await record(U.owner);
    const fail = (j: Job, retry: boolean) => service<string>(sql`select app.meeting_bot_failed(${j.id}::uuid, ${j.claim}::uuid, 'crash', ${retry}) as v`);
    for (const want of ["scheduled", "scheduled", "failed"]) expect(await fail((await sync()).jobs[0]!, true)).toBe(want);
    expect(await rec(id)).toMatchObject({ status: "failed", error: "crash", attempts: 3 });
  });

  it("a server that goes quiet: joining is tried again, a recording can still be handed in", async () => {
    const id = await record(U.owner);
    const [j] = (await sync()).jobs;
    await t.admin.execute(sql`update meeting_recordings set heartbeat_at = now() - interval '4 minutes'`);
    const [k] = (await sync()).jobs;
    expect(k).toMatchObject({ id });
    expect(k!.claim).not.toBe(j!.claim);
    expect(await finish(j!)).toBe(false);
    await sync([{ id, claim: k!.claim, state: "recording" }]);
    await t.admin.execute(sql`update meeting_recordings set heartbeat_at = now() - interval '11 minutes'`);
    await service(sql`select app.meetings_settle() as v`);
    expect(await rec(id)).toMatchObject({ status: "failed", error: "lost" });
    expect(await service(sql`select app.meeting_bot_place(${id}::uuid, ${k!.claim}::uuid) as v`)).toBe(sub);
    // Only into its own folder.
    expect(await finish(k!, { path: `${agency}/meetings/${id}/audio.webm` })).toBe(false);
    expect(await finish(k!)).toBe(true);
    expect(await rec(id)).toMatchObject({ status: "ready", error: null, transcript_status: "pending" });
  });

  it("a meeting no server came for is failed once it's over", async () => {
    const id = await record(U.owner);
    await t.admin.execute(sql`update meeting_recordings set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour'`);
    expect((await sync()).jobs).toEqual([]);
    expect(await rec(id)).toMatchObject({ status: "failed", error: "no_worker" });
  });
});

describe("the transcriber", () => {
  const claim = (speech = true, c = randomUUID()) => service<{ id: string; stage: string; turns: unknown[]; transcript: { text: string } | null; keys: { provider: string }[] | null } | null>(sql`select app.meeting_run_claim(${c}::uuid, ${speech}) as v`).then((r) => r && { ...r, claim: c });
  const ready = async (turns: unknown[] = []) => {
    const id = await record(U.owner);
    await finish((await sync()).jobs[0]!, { turns });
    return id;
  };
  const transcribed = (id: string, c: string, text: string) => service<boolean>(sql`select app.meeting_run_transcribed(${id}::uuid, ${c}::uuid, ${text}, '[]'::jsonb, 'en', 'groq', 'm') as v`);

  it("transcribes, then sums up; without a speech key a recording waits", async () => {
    const id = await ready([{ s: 0, e: 2, n: "Asha" }]);
    expect(await claim(false)).toBeNull();
    const a = (await claim())!;
    expect(a).toMatchObject({ id, stage: "transcript", turns: [{ s: 0, e: 2, n: "Asha" }], keys: null });
    expect(await claim()).toBeNull();
    expect(await transcribed(id, randomUUID(), "x")).toBe(false);
    expect(await transcribed(id, a.claim, "Hello")).toBe(true);
    const b = (await claim(false))!;
    expect(b).toMatchObject({ id, stage: "summary", transcript: { text: "Hello" } });
    expect(await service(sql`select app.meeting_run_summarized(${id}::uuid, ${b.claim}::uuid, 'Short', '[{"text":"Call back","owner":null}]'::jsonb, '["Go"]'::jsonb, 'groq', 'm') as v`)).toBe(true);
    expect(await rec(id)).toMatchObject({ transcript_status: "ready", summary_status: "ready" });
    expect(await claim()).toBeNull();
  });

  it("a failed summary leaves the transcript; retry sums up again; silence needs no summary", async () => {
    const id = await ready();
    const a = (await claim())!;
    await transcribed(id, a.claim, "Hello");
    const b = (await claim())!;
    await service(sql`select app.meeting_run_failed(${id}::uuid, ${b.claim}::uuid, 'No key', false) as v`);
    expect(await rec(id)).toMatchObject({ transcript_status: "ready", summary_status: "failed", summary_error: "No key" });
    await val(U.owner, sql`select app.meeting_retry(${id}::uuid) as v`);
    expect(await claim()).toMatchObject({ id, stage: "summary" });

    await t.admin.execute(sql`delete from meeting_recordings`);
    const silent = await ready();
    await transcribed(silent, (await claim())!.claim, " ");
    expect(await rec(silent)).toMatchObject({ transcript_status: "ready", summary_status: "waiting" });
    expect(await claim()).toBeNull();
  });

  it("tries a passing problem again later, five times; takes over a run that died", async () => {
    const id = await ready();
    for (let i = 1; i <= 5; i++) {
      const c = (await claim())!;
      await service(sql`select app.meeting_run_failed(${id}::uuid, ${c.claim}::uuid, 'busy', true) as v`);
      expect(await rec(id)).toMatchObject({ transcript_status: i < 5 ? "pending" : "failed", run_attempts: i });
      expect(await claim()).toBeNull();
      await t.admin.execute(sql`update meeting_recordings set next_run_at = now()`);
    }
    await val(U.owner, sql`select app.meeting_retry(${id}::uuid) as v`);
    const dead = (await claim())!;
    await t.admin.execute(sql`update meeting_recordings set run_claimed_at = now() - interval '11 minutes'`);
    expect(await service(sql`select app.meetings_settle() as v`)).toBe(1);
    expect(await claim()).toMatchObject({ id });
    expect(await transcribed(id, dead.claim, "late")).toBe(false);
  });
});

// docs/PUSH.md "Who gets an account's alerts": in-app, push and email all come from team_notifications.
describe("alerts", () => {
  it("nothing the notetaker does alerts anyone: not the agency's owner, not the account's people", async () => {
    await t.admin.execute(sql`delete from team_notifications`);
    // A booking recorded and written up, a client meeting that failed, one no server came for, and one stopped.
    await book({ inMinutes: 0 });
    const [done] = (await sync()).jobs;
    expect(await finish(done!)).toBe(true);
    const run = randomUUID();
    const claimed = await service<{ id: string }>(sql`select app.meeting_run_claim(${run}::uuid, true) as v`);
    expect(claimed.id).toBe(done!.id);
    await service(sql`select app.meeting_run_failed(${done!.id}::uuid, ${run}::uuid, 'Groq refused it', false) as v`);
    const failed = await record(U.owner);
    const job = (await sync()).jobs.find((j) => j.id === failed)!;
    expect(await service(sql`select app.meeting_bot_failed(${job.id}::uuid, ${job.claim}::uuid, 'not_admitted', false) as v`)).toBe("failed");
    const missed = await record(U.client, { kind: "contact", contact });
    await t.admin.execute(sql`update meeting_recordings set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour' where id = ${missed}`);
    await service(sql`select app.meetings_settle() as v`);
    expect((await rec(missed)).status).toBe("failed");
    const canceled = await record(U.client, { kind: "contact", contact });
    await withUser(t.admin, { sub: U.client }, (tx) => tx.execute(sql`select app.meeting_stop(${canceled}::uuid)`));
    expect((await rec(canceled)).status).toBe("canceled");
    expect([...(await t.admin.execute(sql`select user_id, kind, title from team_notifications`))]).toEqual([]);
  });
});

describe("who may use it (1540)", () => {
  let root: string;
  let own: string;
  const setAgency = (user: string, on: boolean, a = agency) => val(user, sql`select app.meeting_set_agency_access(${a}::uuid, ${on}) as v`);
  const setAccounts = (user: string, changes: { id: string; enabled: boolean }[]) => val(user, sql`select app.meeting_set_account_access(${agency}::uuid, ${JSON.stringify(changes)}::jsonb) as v`);
  const enabled = (s: string) => one<{ v: boolean }>(sql`select app.meeting_enabled(${s}::uuid) as v`).then((r) => r.v);
  beforeAll(async () => {
    root = await t.createUser("meet-root@example.com");
    await t.admin.execute(sql`insert into platform_admins (user_id, role) values (${root}, 'admin')`);
    own = (await t.admin.insert(subAccounts).values({ agencyId: agency, name: "Bright's own", kind: "internal" }).returning())[0]!.id;
  });
  beforeEach(async () => {
    await t.admin.execute(sql`delete from comm_meetings`);
    await setAgency(root, true);
    await setAccounts(U.owner, [{ id: sub, enabled: true }, { id: own, enabled: false }]);
  });

  it("is off for every new agency and account until both are turned on", async () => {
    const fresh = await val<string>(U.owner, sql`select app.create_agency('Fresh Agency', 'fresh-meet') as v`);
    const [s] = await t.admin.insert(subAccounts).values({ agencyId: fresh, name: "New" }).returning();
    expect(await enabled(s!.id)).toBe(false);
    const change = JSON.stringify([{ id: s!.id, enabled: true }]);
    expect(await message(val(U.owner, sql`select app.meeting_set_account_access(${fresh}::uuid, ${change}::jsonb) as v`))).toMatch(/isn't turned on for your agency/);
    await setAgency(root, true, fresh);
    expect(await enabled(s!.id)).toBe(false);
    await val(U.owner, sql`select app.meeting_set_account_access(${fresh}::uuid, ${change}::jsonb) as v`);
    expect(await enabled(s!.id)).toBe(true);
    // The agency's switch wins, and keeps what it picked.
    await setAgency(root, false, fresh);
    expect(await enabled(s!.id)).toBe(false);
    await setAgency(root, true, fresh);
    expect(await enabled(s!.id)).toBe(true);
  });

  it("only super admins switch an agency; only its owners and team managers its accounts", async () => {
    for (const u of [U.owner, U.client, U.other]) expect(await message(setAgency(u, true))).toMatch(/only super admins/);
    for (const u of [U.client, U.other, root]) expect(await message(setAccounts(u, [{ id: sub, enabled: false }]))).toMatch(/owner or team managers/);
    const theirs = (await one<{ id: string }>(sql`insert into sub_accounts (agency_id, name) select id, 'Theirs' from agencies where slug = 'other-meet' returning id`)).id;
    expect(await message(setAccounts(U.owner, [{ id: theirs, enabled: true }]))).toMatch(/not allowed/);
    const list = async (u: string) => (await withUser(t.admin, { sub: u }, (tx) => tx.execute<{ id: string }>(sql`select id from app.meeting_agencies_on() as x(id)`))).map((r) => r.id);
    expect(await list(root)).toContain(agency);
    expect(await list(U.owner)).toEqual([]);
  });

  it("an account that's off can't record: not by link, not by booking, and the bot never gets it", async () => {
    await setAccounts(U.owner, [{ id: sub, enabled: false }]);
    expect(await message(record(U.owner))).toMatch(/turned off for this account/);
    expect(await message(record(U.client, { kind: "contact", contact }))).toMatch(/turned off for this account/);
    expect(await recs(await book())).toEqual([]);
    // Even a row that got in some other way.
    await t.admin.execute(sql`insert into meeting_recordings (agency_id, sub_account_id, kind, title, meet_url, starts_at, ends_at) values (${agency}, ${sub}, 'client', 'Sneaky', ${MEET}, now(), now() + interval '1 hour')`);
    expect((await sync()).jobs).toEqual([]);
  });

  it("turning it off cancels what's planned, stops what's recording and keeps it untranscribed; turning it on plans bookings again", async () => {
    const a = await book({ inMinutes: 300 });
    const id = await record(U.owner);
    const [j] = (await sync()).jobs;
    await sync([{ id, claim: j!.claim, state: "recording" }]);
    await setAgency(root, false);
    expect(await recs(a)).toMatchObject([{ status: "canceled", cancel_reason: "access_off" }]);
    expect((await sync([{ id, claim: j!.claim, state: "recording" }])).stop).toEqual([id]);
    expect(await finish(j!)).toBe(true);
    expect(await service(sql`select app.meeting_run_claim(gen_random_uuid(), true) as v`)).toBeNull();
    expect(await rec(id)).toMatchObject({ status: "ready", transcript_status: "failed", transcript_error: "The notetaker is turned off for this account." });
    expect(await message(val(U.owner, sql`select app.meeting_retry(${id}::uuid) as v`))).toMatch(/turned off for this account/);
    await setAgency(root, true);
    expect(await recs(a)).toMatchObject([{ status: "scheduled", cancel_reason: null }]);
    await val(U.owner, sql`select app.meeting_retry(${id}::uuid) as v`);
    expect(await service(sql`select app.meeting_run_claim(gen_random_uuid(), true) as v`)).toMatchObject({ id });
  });

  describe("Client Hub meetings", () => {
    const schedule = async (guests: string[], on: boolean | null = null) => {
      const conv = await val<string>(U.owner, sql`select app.comm_ensure_client_conversation(${sub}::uuid) as v`);
      const { id: topic } = await one<{ id: string }>(sql`select id from comm_topics where conversation_id = ${conv} order by created_at limit 1`);
      const id = await val<string>(U.owner, sql`select app.comm_create_meeting(${topic}::uuid, 'Monthly review', now() + interval '1 day', 30, ${`{${U.owner}}`}::uuid[], ${`{${guests.join(",")}}`}::uuid[], true, '', 'Asia/Kolkata') as v`);
      const v = await val<boolean>(U.owner, sql`select app.comm_meeting_notetaker(${id}::uuid, ${on}::boolean, false) as v`);
      return { id, on: v };
    };
    const linked = (id: string) => service(sql`select app.comm_meeting_invite_result(${id}::uuid, 'sent', 'e', ${MEET}, null, null) as v`);
    const of = async (id: string) => [...(await t.admin.execute(sql`select * from meeting_recordings where comm_meeting_id = ${id}`))] as unknown as (Rec & { counts_for_agency: boolean; sub_account_id: string })[];

    it("with the client invited are recorded by themselves, under the agency's own account, while the client's is off", async () => {
      await setAccounts(U.owner, [{ id: sub, enabled: false }, { id: own, enabled: true }]);
      const m = await schedule([U.client]);
      expect(m.on).toBe(true);
      expect(await of(m.id)).toEqual([]);
      await linked(m.id);
      const [r, ...rest] = await of(m.id);
      expect(rest).toEqual([]);
      expect(r).toMatchObject({ status: "scheduled", kind: "client", meet_url: MEET, title: "Monthly review", counts_for_agency: true, sub_account_id: sub });
      await t.admin.execute(sql`update meeting_recordings set starts_at = now() where id = ${r!.id}`);
      expect((await sync()).jobs.map((x) => x.id)).toEqual([r!.id]);
      // Pasting a link for that client is still refused.
      expect(await message(record(U.owner, { url: "https://meet.google.com/zzz-zzzz-zzz" }))).toMatch(/turned off/);
      await setAccounts(U.owner, [{ id: own, enabled: false }]);
      expect(await of(m.id)).toMatchObject([{ status: "canceled", cancel_reason: "access_off" }]);
      await setAccounts(U.owner, [{ id: own, enabled: true }]);
      expect(await of(m.id)).toMatchObject([{ status: "scheduled" }]);
    });

    it("aren't when the box is unticked, nobody from the client is invited, or the agency's own account is off", async () => {
      expect((await schedule([U.client])).on).toBe(false);
      await setAccounts(U.owner, [{ id: own, enabled: true }]);
      expect((await schedule([])).on).toBe(false);
      const m = await schedule([U.client], false);
      await linked(m.id);
      expect(await of(m.id)).toEqual([]);
      // Clients can't send it; the team can later, also after it was canceled.
      expect(await val(U.client, sql`select app.comm_meeting_notetaker(${m.id}::uuid, true, true) as v`)).toBe(false);
      const again = () => val(U.owner, sql`select app.comm_meeting_notetaker(${m.id}::uuid, true, true) as v`);
      expect(await again()).toBe(true);
      const [r] = await of(m.id);
      await val(U.owner, sql`select app.meeting_stop(${r!.id}::uuid) as v`);
      expect(await of(m.id)).toMatchObject([{ status: "canceled", cancel_reason: "manual" }]);
      await again();
      expect(await of(m.id)).toMatchObject([{ id: r!.id, status: "scheduled" }]);
    });
  });

  it("the migration turns it on for ASR Media Pro and its two accounts only, and for its CAM calendar", async () => {
    const [A, OWN, DEMO, REST, CAM, OTHER] = ["fd0d9f97-02c7-4c59-9c75-62238ebedd3a", "49d4dca5-8a99-426f-9f57-5b77f3e5662b", "ac941944-0b1b-4f23-a0f2-73196937a76a", randomUUID(), "e94c0296-9ed6-40ab-a58e-410a6aa1fe31", randomUUID()];
    await t.admin.execute(sql`insert into agencies (id, name, slug) values (${A}, 'ASR Media Pro', 'asr-seed')`);
    await t.admin.execute(sql`insert into sub_accounts (id, agency_id, name, kind) values (${OWN}, ${A}, 'ASR Media Pro', 'internal'), (${DEMO}, ${A}, 'Demo', 'client'), (${REST}, ${A}, 'Marian', 'client')`);
    await t.admin.execute(sql`insert into calendars (id, agency_id, sub_account_id, name) values (${CAM}, ${A}, ${OWN}, 'CAM'), (${OTHER}, ${A}, ${OWN}, 'Other')`);
    const file = readFileSync(new URL("../migrations/1540_notetaker_access.sql", import.meta.url), "utf8");
    const seed = file.slice(file.indexOf("-- ── Who starts with it")).split("--> statement-breakpoint");
    expect(seed).toHaveLength(4);
    for (const q of seed) await t.admin.execute(sql.raw(q));
    expect(await Promise.all([OWN, DEMO, REST].map((x) => enabled(x!)))).toEqual([true, true, false]);
    expect([...(await t.admin.execute(sql`select id from calendars where agency_id = ${A} and auto_record_meetings`))]).toEqual([{ id: CAM }]);
  });
});
