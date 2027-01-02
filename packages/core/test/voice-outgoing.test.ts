import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  acceptVoiceCall, callClientByVoice, connectVoiceCall, createSubAccount, endVoiceCall, incomingVoiceCall, listAgentActions, listVoiceCalls, listVoiceClientPeople, listVoiceSchedules, myVoiceCall, runVoiceSchedules, runVoiceTool,
  saveBrain, saveCallSettings, saveVoiceKey, saveVoiceMeetingType, saveVoiceSchedule, setVoiceScheduleOn, startVoiceCall, ymdInZone, zonedTimeToUtc, addDays, type AgentActions,
} from "../src";

/** Calls the voice Account Manager makes, and what it does on a call (docs/VOICE-AGENT.md). */
let t: TestDb;
let owner: string, media: string, client: string, other: string, stranger: string, agencyId: string, sub: string, sub2: string;
const as = (id: string) => <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: id }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const openai = (async () => new Response("v=0 answer", { status: 201, headers: { location: "/v1/realtime/calls/rtc_1" } })) as unknown as typeof fetch;
const q = async <T extends Record<string, unknown>>(s: ReturnType<typeof sql>) => (await t.admin.execute<T>(s)) as unknown as T[];
const ring = (userId: string | null = client, purpose = "Ask how the leads are") => as(owner)((tx) => callClientByVoice(tx, { subAccountId: sub, userId, purpose }));
const live = async () => {
  await t.admin.execute(sql`update voice_agent_calls set created_at = created_at - interval '1 minute'`);
  const callId = await as(client)((tx) => startVoiceCall(tx, { agencyId: null, subAccountId: sub }));
  await connectVoiceCall({ asPerson: as(client), service, userId: client, fetch: openai }, { callId, sdp: "v=0" });
  return callId;
};
const tool = (callId: string, name: string, args: Record<string, unknown> = {}, extra: { actions?: () => AgentActions; now?: Date; user?: string } = {}) =>
  runVoiceTool({ asPerson: as(extra.user ?? client), service, userId: extra.user ?? client, fetch: openai, now: extra.now, actions: extra.actions }, { callId, name, args });

beforeAll(async () => {
  process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  t = await createTestDb();
  [owner, media, client, other, stranger] = [await t.createUser("o-owner@example.com"), await t.createUser("o-media@example.com"), await t.createUser("o-client@example.com"), await t.createUser("o-other@example.com"), await t.createUser("o-stranger@example.com")];
  await t.admin.execute(sql`update profiles set full_name = case id when ${owner} then 'Omar Owner' when ${media} then 'Meera Media' when ${client} then 'Ravi Kumar' else full_name end`);
  agencyId = (await as(owner)((tx) => tx.execute<{ v: string }>(sql`select app.create_agency('Out Agency', 'out-agency') as v`)))[0]!.v;
  await t.admin.execute(sql`insert into agency_members (agency_id, user_id, role) values (${agencyId}, ${media}, 'staff')`);
  sub = await as(owner)((tx) => createSubAccount(tx, { agencyId, name: "Ravi Dental", timezone: "Asia/Kolkata" }));
  sub2 = await as(owner)((tx) => createSubAccount(tx, { agencyId, name: "Second", timezone: "Asia/Kolkata" }));
  for (const [s, u] of [[sub, client], [sub, other], [sub2, stranger]]) await t.admin.execute(sql`insert into sub_account_members (agency_id, sub_account_id, user_id, role) values (${agencyId}, ${s}, ${u}, 'admin')`);
  await t.admin.execute(sql`insert into ai_agent_agency_access (agency_id, voice) values (${agencyId}, true)`);
  await t.admin.execute(sql`insert into ai_agent_account_access (agency_id, sub_account_id, voice) values (${agencyId}, ${sub}, true)`);
  await as(owner)((tx) => saveBrain(tx, { agencyId, subAccountId: null }, owner, { displayName: "Asha" }));
  await as(owner)((tx) => saveVoiceKey(tx, { agencyId, subAccountId: null }, { provider: "openai", apiKey: "key-openai-0123456789abcdef", voice: "" }));
  await as(owner)((tx) => tx.execute(sql`select app.ai_voice_key_use(${agencyId}::uuid, null, 'openai')`));
});
afterAll(() => t?.cleanup());
beforeEach(async () => {
  await t.admin.execute(sql`delete from voice_call_schedules`);
  await t.admin.execute(sql`delete from voice_agent_calls`);
  await t.admin.execute(sql`delete from comm_meetings`);
  await t.admin.execute(sql`delete from voice_meeting_types`);
});

describe("calling a client", () => {
  it("rings the person, who answers on one device and gets the brief's call", async () => {
    const id = await ring();
    expect(await as(client)((tx) => incomingVoiceCall(tx))).toMatchObject({ id, subAccountId: sub, name: "Asha" });
    for (const u of [other, owner, stranger]) expect(await as(u)((tx) => incomingVoiceCall(tx))).toBeNull();
    expect(await as(other)((tx) => acceptVoiceCall(tx, id))).toBe(false);
    expect(await as(client)((tx) => acceptVoiceCall(tx, id))).toBe(true);
    expect(await as(client)((tx) => acceptVoiceCall(tx, id))).toBe(false);
    expect(await as(client)((tx) => incomingVoiceCall(tx))).toBeNull();
    let sent = "";
    await connectVoiceCall({ asPerson: as(client), service, userId: client, fetch: (async (_u: string, i: RequestInit) => ((sent = await new Response((i.body as FormData).get("session") as Blob).text()), openai(_u))) as unknown as typeof fetch }, { callId: id, sdp: "v=0" });
    expect(sent).toContain("Ask how the leads are");
    expect(await as(client)((tx) => myVoiceCall(tx, id))).toMatchObject({ status: "active", direction: "outbound" });
    await as(client)((tx) => endVoiceCall(tx, id, "hung_up"));
    expect((await as(owner)((tx) => listVoiceCalls(tx, { agencyId, subAccountId: sub, limit: 5 })))[0]).toMatchObject({ id, direction: "outbound", status: "ended", purpose: "Ask how the leads are" });
  });

  it("is for the agency's team, to the client's own people, one call at a time, while it's on", async () => {
    for (const u of [client, stranger]) await expect(as(u)((tx) => callClientByVoice(tx, { subAccountId: sub, userId: client, purpose: "x" }))).rejects.toThrow(/can't do that/);
    for (const u of [owner, stranger]) await expect(ring(u)).rejects.toThrow(/Nobody from this client/i);
    await expect(ring(client, " ")).rejects.toThrow(/Say what the call is about/);
    await expect(as(owner)((tx) => callClientByVoice(tx, { subAccountId: sub2, userId: stranger, purpose: "x" }))).rejects.toThrow(/can't call this client/);
    await ring();
    await expect(ring()).rejects.toThrow(/another call/);
    await ring(other);
    expect((await as(owner)((tx) => listVoiceClientPeople(tx, sub))).map((p) => p.id).sort()).toEqual([client, other].sort());
    expect(await as(client)((tx) => listVoiceClientPeople(tx, sub))).toEqual([]);
  });

  it("declining and not answering leave a line in the chat; calling it back while it rings picks it up", async () => {
    const no = await ring();
    await as(client)((tx) => endVoiceCall(tx, no, "hung_up"));
    const missed = await ring();
    await t.admin.execute(sql`update voice_agent_calls set created_at = now() - interval '61 seconds' where id = ${missed}`);
    await runVoiceSchedules(service, async () => ({ sent: 0 }));
    await service((tx) => tx.execute(sql`select app.voice_calls_settle()`));
    expect(Object.fromEntries((await q<{ id: string; status: string }>(sql`select id, status from voice_agent_calls`)).map((r) => [r.id, r.status]))).toEqual({ [no]: "declined", [missed]: "missed" });
    const lines = await q<{ e: Record<string, string> }>(sql`select system_event as e from comm_messages where system_event ->> 'call_id' in (${no}, ${missed}) order by created_at`);
    expect(lines.map((l) => [l.e.status, l.e.caller_name])).toEqual([["declined", "Asha"], ["missed", "Asha"]]);
    const id = await ring();
    expect(await as(client)((tx) => startVoiceCall(tx, { agencyId: null, subAccountId: sub }))).toBe(id);
  });

  it("pushes to the person's devices, and the ring ends when it's answered", async () => {
    await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (${client}, 'https://fcm.googleapis.com/fcm/send/v', ${Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url")}, ${Buffer.alloc(16, 2).toString("base64url")})`);
    const id = await ring();
    const [claim] = await service((tx) => tx.execute<{ title: string; link: string }>(sql`select * from app.comm_call_alert_claim('voice', ${id}::uuid)`));
    expect(claim).toMatchObject({ title: "Asha is calling", link: `/s/${sub}/team-chat?call=${id}` });
    expect(await service((tx) => tx.execute(sql`select * from app.comm_call_alert_claim('voice', ${id}::uuid)`))).toHaveLength(0);
    const state = async () => (await service((tx) => tx.execute<{ status: string }>(sql`select * from app.comm_call_ring_state(${id}::uuid)`)))[0]!.status;
    expect(await state()).toBe("ringing");
    await as(client)((tx) => acceptVoiceCall(tx, id));
    expect(await state()).toBe("accepted");
  });
});

describe("schedules", () => {
  const save = (input: Record<string, unknown>, id: string | null = null, u = owner) => as(u)((tx) => saveVoiceSchedule(tx, { agencyId, subAccountId: sub, userId: u }, { purpose: "Weekly check-in", userId: client, ...input } as never, id));
  const due = () => t.admin.execute(sql`update voice_call_schedules set next_run_at = now() - interval '1 minute'`);

  it("weekly: knows its next time, rings once and moves on, and says why it couldn't", async () => {
    const id = await save({ kind: "weekly", days: ["mon", "thu"], atTime: "11:00" });
    const [s] = await as(owner)((tx) => listVoiceSchedules(tx, sub));
    const next = new Date(s!.nextRunAt!);
    expect(next.getTime()).toBeGreaterThan(Date.now());
    expect(["Mon 11:00", "Thu 11:00"]).toContain(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "short", hour: "2-digit", minute: "2-digit" }).format(next).replace(",", ""));
    const rang: string[] = [];
    const alert = (async (_r: unknown, _k: string, c: string) => (rang.push(c), { sent: 1 })) as never;
    expect(await runVoiceSchedules(service, alert)).toBe(0);
    await due();
    expect(await service((tx) => tx.execute<{ n: number }>(sql`select app.voice_calls_settle() as n`))).toEqual([{ n: 1 }]);
    expect(await runVoiceSchedules(service, alert)).toBe(1);
    expect(await runVoiceSchedules(service, alert)).toBe(0);
    expect(await as(client)((tx) => incomingVoiceCall(tx))).toMatchObject({ id: rang[0] });
    await due();
    expect(await runVoiceSchedules(service, alert)).toBe(0);
    expect((await as(owner)((tx) => listVoiceSchedules(tx, sub)))[0]).toMatchObject({ id, enabled: true, lastError: expect.stringMatching(/another call/) });
    await as(owner)((tx) => setVoiceScheduleOn(tx, sub, id, false));
    await due();
    await t.admin.execute(sql`delete from voice_agent_calls`);
    expect(await runVoiceSchedules(service, alert)).toBe(0);
  });

  it("once: rings and is done; too late isn't called", async () => {
    await save({ kind: "once", at: new Date(Date.now() + 3_600_000).toISOString() });
    await t.admin.execute(sql`update voice_call_schedules set next_run_at = now() - interval '3 hours'`);
    expect(await runVoiceSchedules(service, async () => ({ sent: 0 }))).toBe(0);
    expect((await as(owner)((tx) => listVoiceSchedules(tx, sub)))[0]).toMatchObject({ enabled: false, lastError: "It was too late to call." });
    await expect(save({ kind: "once", at: new Date(Date.now() - 3_600_000).toISOString() })).rejects.toThrow(/hasn't passed/);
  });

  it("before a meeting: the client's guest, once, with the meeting in the brief", async () => {
    await save({ kind: "before_meeting", minutesBefore: 60, userId: null, purpose: "Remind them" });
    await t.admin.execute(sql`insert into comm_meetings (conversation_id, topic_id, agency_id, sub_account_id, title, starts_at, ends_at, time_zone, client_guest_ids, created_at)
      select t.conversation_id, t.id, ${agencyId}, ${sub}, 'Ads review', now() + interval '58 minutes', now() + interval '88 minutes', 'Asia/Kolkata', array[${other}]::uuid[], now() - interval '1 day' from comm_topics t where t.conversation_id = app.comm_client_conversation(${sub}) and t.is_default`);
    expect(await runVoiceSchedules(service, async () => ({ sent: 0 }))).toBe(1);
    expect(await runVoiceSchedules(service, async () => ({ sent: 0 }))).toBe(0);
    const [c] = await q<{ user_id: string; purpose: string }>(sql`select user_id, purpose from voice_agent_calls`);
    expect(c!.user_id).toBe(other);
    expect(c!.purpose).toMatch(/^Remind them\nThe meeting: Ads review, /);
  });

  it("are the team's only, to the client's own people", async () => {
    await expect(save({ kind: "weekly", days: ["mon"], atTime: "11:00" }, null, client)).rejects.toThrow(/Only the agency's team/);
    await expect(save({ kind: "weekly", days: ["mon"], atTime: "11:00", userId: stranger })).rejects.toThrow(/own people/);
    await expect(save({ kind: "weekly", days: [], atTime: "11:00" })).rejects.toThrow(/at least one day/);
    await save({ kind: "weekly", days: ["mon"], atTime: "11:00" });
    expect(await as(client)((tx) => listVoiceSchedules(tx, sub))).toEqual([]);
  });
});

describe("what it does on a call", () => {
  const zone = "Asia/Kolkata";
  /** The next weekday at least two days off. */
  const day = () => {
    let d = addDays(ymdInZone(new Date(), zone), 2);
    while ([0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay())) d = addDays(d, 1);
    return d;
  };
  const review = () => as(owner)((tx) => saveVoiceMeetingType(tx, { agencyId, userId: owner }, { name: "Ads review", whenToUse: "Ad results", minutes: 30, memberIds: [media], days: ["mon", "tue", "wed", "thu", "fri"], fromTime: "10:00", toTime: "18:00" }));

  it("books the right person when they're free, posts it in the chat and tells them", async () => {
    await review();
    const callId = await live();
    const found = await tool(callId, "find_meeting_times", { meeting: "ads review", from_date: day() });
    expect(found.text).toContain(`date ${day()}, time 10:00`);
    const booked = await tool(callId, "book_meeting", { meeting: "Ads review", date: day(), time: "11:00", about: "Cost per lead" });
    expect(booked).toMatchObject({ ok: true, text: expect.stringContaining("Meera Media") });
    const [m] = await q<Record<string, unknown>>(sql`select m.created_by, m.agency_guest_ids, m.client_guest_ids, m.starts_at, m.notes, x.body, x.author_user_id from comm_meetings m join comm_messages x on x.id = m.message_id`);
    expect(m).toMatchObject({ created_by: media, agency_guest_ids: [media], client_guest_ids: [client], notes: "Cost per lead", author_user_id: media });
    expect(new Date(m!.starts_at as string).toISOString()).toBe(zonedTimeToUtc(day(), "11:00", zone).toISOString());
    expect(await q(sql`select user_id, kind from team_notifications where kind = 'voice_agent'`)).toEqual([{ user_id: media, kind: "voice_agent" }]);
    const again = await tool(callId, "book_meeting", { meeting: "Ads review", date: day(), time: "11:00" });
    expect(again).toMatchObject({ ok: false, text: expect.stringMatching(/isn't free.*nearest/) });
    expect((await tool(callId, "book_meeting", { meeting: "Ads review", date: day(), time: "20:00" })).ok).toBe(false);
    const actions = await as(owner)((tx) => listAgentActions(tx, { subAccountId: sub, product: "voice" }, 10));
    expect(actions.find((a) => a.ok && a.tool === "book_meeting")).toMatchObject({ summary: expect.stringContaining('Booked "Ads review with Ravi Dental" with Meera Media'), person: "Ravi Kumar" });
  });

  it("keeps out of blocked time and other meetings", async () => {
    await review();
    const d = day();
    await t.admin.execute(sql`insert into calendar_blocks (agency_id, sub_account_id, user_id, title, starts_at, ends_at) values (${agencyId}, ${sub}, ${media}, 'Away', ${zonedTimeToUtc(d, "09:00", zone).toISOString()}::timestamptz, ${zonedTimeToUtc(d, "14:00", zone).toISOString()}::timestamptz)`);
    const r = await tool(await live(), "find_meeting_times", { from_date: d });
    expect(r.text).toContain(`date ${d}, time 14:00`);
    expect(r.text).not.toContain(`date ${d}, time 10:00`);
  });

  it("tasks, notes and callbacks reach the team; calendars are the client's own", async () => {
    const callId = await live();
    expect(await tool(callId, "create_task", { title: "Change the logo", due_date: day() })).toMatchObject({ ok: true });
    const [task] = await q<Record<string, unknown>>(sql`select board_user_id, sub_account_id, title, due_on::text as due, created_by from team_tasks`);
    expect(task).toMatchObject({ sub_account_id: sub, title: "Change the logo", due: day(), created_by: null });
    expect(await tool(callId, "add_note", { text: "Opening a second clinic" })).toMatchObject({ ok: true });
    expect((await as(owner)((tx) => listVoiceCalls(tx, { agencyId, subAccountId: sub, limit: 1 })))[0]!.notes).toEqual(["Opening a second clinic"]);
    expect(await tool(callId, "request_callback", { date: day(), time: "15:00", about: "Budget" })).toMatchObject({ ok: true });
    expect(await q(sql`select requested_by, note from comm_callbacks`)).toEqual([{ requested_by: client, note: "Budget" }]);

    await t.admin.execute(sql`insert into calendars (agency_id, sub_account_id, name, status) values (${agencyId}, ${sub}, 'Consultation', 'active')`);
    const off = await tool(callId, "block_calendar", { from_date: day(), to_date: addDays(day(), 2), reason: "Holiday" });
    expect(off).toMatchObject({ ok: true, text: expect.stringContaining("Consultation") });
    const [b] = await q<{ s: string; e: string; title: string }>(sql`select starts_at as s, ends_at as e, title from calendar_blocks where calendar_id is not null`);
    expect([new Date(b!.s).toISOString(), new Date(b!.e).toISOString(), b!.title]).toEqual([zonedTimeToUtc(day(), "00:00", zone).toISOString(), zonedTimeToUtc(addDays(day(), 3), "00:00", zone).toISOString(), "Holiday"]);
    expect(await tool(callId, "unblock_calendar", { from_date: day(), to_date: addDays(day(), 2) })).toMatchObject({ ok: true });
    expect(await q(sql`select 1 from calendar_blocks where calendar_id is not null`)).toHaveLength(0);
  });

  it("nobody else's call, no call that's over, and a practice call changes nothing", async () => {
    const callId = await live();
    expect(await tool(callId, "create_task", { title: "x" }, { user: other })).toMatchObject({ ok: false, text: "The call is over." });
    await as(client)((tx) => endVoiceCall(tx, callId, "hung_up"));
    expect(await tool(callId, "create_task", { title: "x" })).toMatchObject({ ok: false, end: true });
    await expect(service((tx) => tx.execute(sql`select app.voice_add_task(${callId}::uuid, ${client}::uuid, 'x', '', null)`))).rejects.toThrow();
    const test = await as(owner)((tx) => startVoiceCall(tx, { agencyId, subAccountId: null }));
    await connectVoiceCall({ asPerson: as(owner), service, userId: owner, fetch: openai }, { callId: test, sdp: "v=0" });
    const before = await q<{ n: number }>(sql`select count(*)::int as n from team_tasks`);
    expect(await tool(test, "create_task", { title: "Practice" }, { user: owner })).toMatchObject({ ok: true, text: expect.stringContaining("Practice call") });
    expect(await q(sql`select count(*)::int as n from team_tasks`)).toEqual(before);
  });

  it("hands over to someone who can pick up, and runs the app's own actions with a log of what changed", async () => {
    const callId = await live();
    expect(await tool(callId, "hand_off", {})).toMatchObject({ ok: false, text: expect.stringMatching(/Nobody on the team/) });
    await as(owner)((tx) => saveCallSettings(tx, { agencyId, userId: owner, enabled: true, days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], from: "00:00", to: "23:59", timezone: "Asia/Kolkata" }));
    expect(await tool(callId, "hand_off", { about: "Wants a discount" })).toMatchObject({ ok: true, end: true, handOff: { id: owner, name: "Omar Owner" } });
    const actions = (): AgentActions => ({ search: async () => [{ name: "update_contact", description: "", parameters: {} }], run: async (name, args) => ({ ok: true, text: JSON.stringify({ name, args }), changes: name === "update_contact" }) });
    expect((await tool(callId, "find_actions", { query: "contact" }, { actions })).text).toContain("update_contact");
    expect((await tool(callId, "run_action", { action: "update_contact", arguments_json: '{"id":"1"}' }, { actions })).ok).toBe(true);
    await tool(callId, "run_action", { action: "list_tags", arguments_json: "{}" }, { actions });
    expect((await tool(callId, "run_action", { action: "update_contact", arguments_json: "nope" }, { actions })).ok).toBe(false);
    const log = (await as(owner)((tx) => listAgentActions(tx, { subAccountId: sub, product: "voice" }, 50))).filter((a) => a.tool === "run_action" && a.ok);
    expect(log.map((a) => a.summary)).toEqual(["Ran update contact"]);
  });
});
