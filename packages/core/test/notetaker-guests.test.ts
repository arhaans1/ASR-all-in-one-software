import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createCalendar, createCommMeeting, createSubAccount, ensureCommClientConversation, getCommConversation, pickCommTopic, saveMyCalendarConnection, sendCommMeetingInvite, syncNotetakerGuests } from "../src";

/** The notetaker's Google account on the guest list of events it records (docs/NOTETAKER.md "As a guest of the event"), with Google faked. */

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.GOOGLE_OAUTH_CLIENT_ID = "gid";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "gsecret";
const MEET = "https://meet.google.com/abc-defg-hij";
const BOT = "bot@example.com";
const env = { NOTETAKER_GOOGLE_EMAIL: BOT };

let t: TestDb;
let owner: string;
let client: string;
let agencyId: string;
let sub: string;
let calendarId: string;
const run = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const as = <T,>(id: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: id }, fn);

type Event = { id: string; status: string; etag: string; hangoutLink?: string; attendees?: { email: string; responseStatus?: string }[] };
const events = new Map<string, Event>();
const calls: { method: string; url: string; body: { attendees?: unknown } | null; ifMatch: string | null }[] = [];
let breakPatch: number | null = null;
const google = (async (url: string, init?: RequestInit) => {
  if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "a", expires_in: 3600 });
  const method = init?.method ?? "GET";
  const body = init?.body ? (JSON.parse(String(init.body)) as Partial<Event>) : null;
  calls.push({ method, url, body, ifMatch: new Headers(init?.headers).get("if-match") });
  if (method === "POST") {
    const e: Event = { id: "hub_1", status: "confirmed", etag: '"1"', hangoutLink: MEET, attendees: body!.attendees };
    events.set(e.id, e);
    return Response.json(e);
  }
  const e = events.get(/events\/([^?]+)/.exec(url)![1]!);
  if (!e) return Response.json({}, { status: 404 });
  if (method === "PATCH") {
    if (breakPatch) return Response.json({}, { status: breakPatch });
    Object.assign(e, body);
  }
  return Response.json(e);
}) as unknown as typeof fetch;
const guests = (id: string) => events.get(id)!.attendees?.map((a) => a.email) ?? [];
const go = () => syncNotetakerGuests(run, { env, fetch: google });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("ng-owner@example.com");
  client = await t.createUser("ng-client@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Guests", slug: "guests" }));
  sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Acme" }));
  await t.admin.execute(sql`insert into sub_account_members (agency_id, sub_account_id, user_id, role) values (${agencyId}, ${sub}, ${client}, 'admin')`);
  await t.admin.execute(sql`insert into meeting_agency_access (agency_id, enabled) values (${agencyId}, true)`);
  const own = (await t.admin.execute<{ id: string }>(sql`insert into sub_accounts (agency_id, name, kind) values (${agencyId}, 'Own', 'internal') returning id`))[0]!.id;
  for (const s of [sub, own]) await t.admin.execute(sql`insert into meeting_account_access (sub_account_id, agency_id, enabled) values (${s}, ${agencyId}, true)`);
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId: sub, userId: owner }, "CAM call"));
  await t.admin.execute(sql`update calendars set auto_record_meetings = true where id = ${calendarId}`);
  await as(owner, (tx) => saveMyCalendarConnection(tx, owner, "google", { refreshToken: "r", accessToken: "a", expiresAt: new Date(0), email: "o@gmail.com" }));
});
beforeEach(async () => {
  await t.admin.execute(sql`delete from appointments`);
  await t.admin.execute(sql`delete from meeting_recordings`);
  events.clear();
  calls.length = 0;
  breakPatch = null;
});
afterAll(() => t?.cleanup());

const booked = async (e: Partial<Event> = {}) => {
  events.set("ev_1", { id: "ev_1", status: "confirmed", etag: '"7"', hangoutLink: MEET, ...e });
  return (await t.admin.execute<{ id: string }>(sql`insert into appointments (agency_id, sub_account_id, calendar_id, starts_at, ends_at, meeting_url, external_event_id, external_owner_user_id)
    values (${agencyId}, ${sub}, ${calendarId}, now() + interval '1 day', now() + interval '25 hours', ${MEET}, 'ev_1', ${owner}) returning id`))[0]!.id;
};

describe("the notetaker as a guest of the event", () => {
  it("is added to a booking's event without emails, next to the guests already there, and taken off when the calendar is turned off", async () => {
    const asha = { email: "asha@example.com", responseStatus: "accepted" };
    await booked({ attendees: [asha] });
    expect(await go()).toEqual({ added: 1, removed: 0, failed: 0 });
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toMatch(/\/events\/ev_1\?sendUpdates=none$/);
    expect(patch).toMatchObject({ ifMatch: '"7"', body: { attendees: [asha, { email: BOT }] } });
    calls.length = 0;
    expect(await go()).toEqual({ added: 0, removed: 0, failed: 0 });
    expect(calls).toEqual([]);

    await t.admin.execute(sql`update calendars set auto_record_meetings = false where id = ${calendarId}`);
    expect(await go()).toMatchObject({ removed: 1 });
    expect(events.get("ev_1")!.attendees).toEqual([asha]);
    expect(calls.filter((c) => c.method === "PATCH").every((c) => c.url.endsWith("sendUpdates=none"))).toBe(true);
    await t.admin.execute(sql`update calendars set auto_record_meetings = true where id = ${calendarId}`);
    expect(await go()).toMatchObject({ added: 1 });
  });

  it("isn't added to an event with another link or where the notetaker is off, and tries again after an error", async () => {
    await booked({ hangoutLink: "https://meet.google.com/zzz-zzzz-zzz" });
    expect(await go()).toEqual({ added: 0, removed: 0, failed: 0 });
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
    await t.admin.execute(sql`delete from appointments`);
    await t.admin.execute(sql`delete from meeting_recordings`);

    await booked();
    breakPatch = 412;
    expect(await go()).toEqual({ added: 0, removed: 0, failed: 1 });
    breakPatch = null;
    expect(await go()).toMatchObject({ added: 0 }); // Not at once.
    await t.admin.execute(sql`update meeting_recordings set guest_due_at = now()`);
    expect(await go()).toMatchObject({ added: 1 });
    // The event is deleted over there: taking it off has nothing left to do.
    events.clear();
    await t.admin.execute(sql`update meeting_account_access set enabled = false where sub_account_id = ${sub}`);
    await t.admin.execute(sql`update meeting_recordings set status = 'canceled', cancel_reason = 'access_off'`);
    expect(await go()).toEqual({ added: 0, removed: 1, failed: 0 });
    await t.admin.execute(sql`delete from appointments`);
    await booked();
    expect(await go()).toEqual({ added: 0, removed: 0, failed: 0 });
    await t.admin.execute(sql`update meeting_account_access set enabled = true where sub_account_id = ${sub}`);
  });

  it("is added to a Client Hub meeting once its invites went out, and not when the box was unticked", async () => {
    const conv = await as(client, (tx) => ensureCommClientConversation(tx, sub));
    const topicId = pickCommTopic((await as(client, (tx) => getCommConversation(tx, conv)))!)!.id;
    const meeting = async (notetaker?: boolean) => {
      const id = await as(owner, (tx) => createCommMeeting(tx, { topicId, title: "Review", date: "2030-03-04", time: "17:00", minutes: 30, clientGuests: [client], notetaker }));
      expect(await run((tx) => sendCommMeetingInvite(tx, id, google))).toBe("sent");
      return id;
    };
    const id = await meeting();
    expect(guests("hub_1")).toEqual(["ng-client@example.com"]);
    expect(await syncNotetakerGuests(run, { commMeetingId: id, limit: 1, env, fetch: google })).toMatchObject({ added: 1 });
    expect(guests("hub_1")).toEqual(["ng-client@example.com", BOT]);
    expect(await syncNotetakerGuests(run, { env: { NOTETAKER_GOOGLE_EMAIL: "off" }, fetch: google })).toMatchObject({ removed: 1 });
    expect(guests("hub_1")).toEqual(["ng-client@example.com"]);
    await t.admin.execute(sql`delete from meeting_recordings`);
    await meeting(false);
    expect(await go()).toEqual({ added: 0, removed: 0, failed: 0 });
  });
});
