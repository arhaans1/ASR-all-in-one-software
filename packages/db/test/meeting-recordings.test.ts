import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * The meeting notetaker (1537, docs/NOTETAKER.md): recordings that follow bookings, what people may do, the bot's steps and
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
type Rec = { id: string; status: string; cancel_reason: string | null; error: string | null; meet_url: string; title: string; kind: string; contact_id: string | null; starts_at: string; claim: string | null; stop_requested: boolean; transcript_status: string; summary_status: string; path: string | null; attempts: number; duration_ms: number; run_attempts: number; summary_error: string | null };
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
    expect(await setup(U.owner)).toEqual({ name: "Bright Agency Notetaker", canRename: true, worker: "none" });
    await sync();
    expect(await setup(U.client)).toEqual({ name: "Bright Agency Notetaker", canRename: false, worker: "online" });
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
