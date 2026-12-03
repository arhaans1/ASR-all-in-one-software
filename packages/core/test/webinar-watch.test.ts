import { contactNotes, contacts, customFieldDefinitions, webinarRegistrations, webinarWatchSessions, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSubAccount,
  createWebinar,
  createWorkflow,
  finalizeWebinarWatching,
  formatWatchTime,
  joinWebinarByEmail,
  pitchSecondsFor,
  registerForWebinar,
  runDueWorkflows,
  saveWorkflow,
  setWorkflowStatus,
  updateWebinar,
  verifyRoomToken,
  watchBucket,
  watchWebinar,
  webinarWatchReport,
  type WorkflowStep,
  type WorkflowTrigger,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let webinarId: string;
let startsAt: Date;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const base = {
  title: "Conceive Naturally Masterclass",
  description: "",
  kind: "live" as const,
  status: "published" as const,
  videoUrl: "https://youtu.be/dQw4w9WgXcQ",
  durationMinutes: 60,
  timezone: "Asia/Kolkata",
  dailyTimes: [],
  interactions: [{ id: "offer1", type: "offer" as const, at: 2700, title: "Join the program", buttonLabel: "Join now", url: "https://example.com/pay" }],
  replayHours: 24,
  tags: [],
};

/** Register someone and move their session to have started a minute ago (so they're "live"). */
async function attendee(name: string, email: string) {
  const token = await server((tx) => registerForWebinar(tx, webinarId, { name, email, phone: "", sessionAt: startsAt.toISOString() }, "https://app.test"));
  const id = verifyRoomToken(token)!;
  await t.admin.update(webinarRegistrations).set({ sessionAt: new Date(Date.now() - 60_000) }).where(eq(webinarRegistrations.id, id));
  return { token, id };
}
const beat = (token: string, sid: string, event: "play" | "beat" | "pause" | "end" | "leave", watched: number, position: number, skips = 0) =>
  server((tx) => watchWebinar(tx, { token, sid, event, watched, position, skips }));
/** Pretend the viewer's last beat was `seconds` ago (beats in a test arrive instantly). */
const later = (registrationId: string, seconds: number) =>
  t.admin.execute(sql`update webinar_watch_sessions set last_seen_at = last_seen_at - make_interval(secs => ${seconds}) where registration_id = ${registrationId}`);
const reg = async (id: string) => (await t.admin.select().from(webinarRegistrations).where(eq(webinarRegistrations.id, id)))[0]!;
const contactOf = async (id: string) => (await t.admin.select().from(contacts).where(eq(contacts.id, (await reg(id)).contactId)))[0]!;

async function automation(name: string, trigger: WorkflowTrigger, steps: WorkflowStep[]) {
  const wf = await as((tx) => createWorkflow(tx, { agencyId, subAccountId, userId: owner }, name));
  await as((tx) => saveWorkflow(tx, subAccountId, wf, { name, trigger, steps }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  return wf;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  webinarId = await as((tx) => createWebinar(tx, { agencyId, subAccountId, userId: owner }, base.title));
  startsAt = new Date(Date.now() + 2 * 3_600_000);
  startsAt.setSeconds(0, 0);
  await expect(as((tx) => updateWebinar(tx, subAccountId, webinarId, { ...base, startsAt: startsAt.toISOString(), pitchAtSeconds: 4000 }))).rejects.toThrow("after the end");
  await as((tx) => updateWebinar(tx, subAccountId, webinarId, { ...base, startsAt: startsAt.toISOString(), pitchAtSeconds: 1800 }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("watch-time helpers", () => {
  it("puts attendees in groups by watch time, pitch and end", () => {
    const hour = 3600;
    expect(watchBucket({ watchSeconds: 90, maxPositionSeconds: 90 }, hour, 1800)).toBe("under2");
    expect(watchBucket({ watchSeconds: 120, maxPositionSeconds: 200 }, hour, 1800)).toBe("2to15");
    expect(watchBucket({ watchSeconds: 15 * 60, maxPositionSeconds: 900 }, hour, 1800)).toBe("15to45");
    expect(watchBucket({ watchSeconds: 50 * 60, maxPositionSeconds: 3000 }, hour, null)).toBe("45plus");
    expect(watchBucket({ watchSeconds: 400, maxPositionSeconds: 1800 }, hour, 1800)).toBe("pitch"); // skipped ahead to the pitch
    expect(watchBucket({ watchSeconds: 3500, maxPositionSeconds: 3420 }, hour, 1800)).toBe("end"); // 95% of the session
  });

  it("finds the pitch moment: the set time, else the first offer, else an old offer minute", () => {
    expect(pitchSecondsFor({ pitchAtSeconds: 600, interactions: [{ type: "offer", at: 300 }], offer: null })).toBe(600);
    expect(pitchSecondsFor({ pitchAtSeconds: null, interactions: [{ type: "poll", at: 10 }, { type: "offer", at: 2700 }, { type: "offer", at: 2400 }], offer: null })).toBe(2400);
    expect(pitchSecondsFor({ pitchAtSeconds: null, interactions: [], offer: { atMinute: 45 } })).toBe(2700);
    expect(pitchSecondsFor({ pitchAtSeconds: null, interactions: [], offer: null })).toBeNull();
    expect(formatWatchTime(3909)).toBe("1:05:09");
    expect(formatWatchTime(750)).toBe("12:30");
  });
});

describe("webinar watch time", () => {
  it("adds up beats per viewing session, caps impossible ones, counts rejoins and skips", async () => {
    const riya = await attendee("Riya Sen", "riya@example.com");
    const s1 = crypto.randomUUID();
    expect(await beat(riya.token, s1, "play", 0, 60)).toBe(true);
    const r1 = await reg(riya.id);
    expect(r1.attendedAt).not.toBeNull(); // playing during the session is attending

    await beat(riya.token, s1, "beat", 30, 90); // straight after "play": can't have watched 30 seconds
    expect((await reg(riya.id)).watchSeconds).toBeLessThanOrEqual(6);
    const before = (await reg(riya.id)).watchSeconds;
    await later(riya.id, 40);
    await beat(riya.token, s1, "beat", 30, 120, 2);
    await later(riya.id, 100);
    await beat(riya.token, s1, "pause", 600, 180); // a minute at most per beat
    expect((await reg(riya.id)).watchSeconds).toBe(before + 30 + 60);

    // Rejoins (a new page load) are a new session.
    const s2 = crypto.randomUUID();
    await beat(riya.token, s2, "play", 20, 200);
    const sessions = await t.admin.select().from(webinarWatchSessions).where(eq(webinarWatchSessions.registrationId, riya.id));
    expect(sessions).toHaveLength(2);
    expect(sessions.reduce((n, s) => n + s.watchedSeconds, 0)).toBe((await reg(riya.id)).watchSeconds);
    expect(sessions.find((s) => s.clientId === s1)).toMatchObject({ skips: 2, maxPositionSeconds: 180 });
    expect((await reg(riya.id)).maxOffsetSeconds).toBe(200);

    // Forged links and unknown events are ignored or rejected.
    expect(await beat(riya.token.slice(0, -1) + (riya.token.endsWith("x") ? "y" : "x"), s1, "beat", 30, 0)).toBe(false);
    await expect(server((tx) => watchWebinar(tx, { token: riya.token, sid: s1, event: "rewind" as "beat" }))).rejects.toThrow();
    await expect(server((tx) => watchWebinar(tx, { token: riya.token, sid: "not-a-uuid", event: "beat" }))).rejects.toThrow();
  });

  it("reaching the pitch and watch minutes update the contact and start automations once", async () => {
    const pitchWf = await automation("Stayed to pitch", { type: "webinar_reached_pitch", webinarId, webinarIds: [webinarId] }, [{ id: "a", type: "add_tag", tag: "saw-pitch" }]);
    const minuteWf = await automation("Watched a minute", { type: "webinar_watch_minutes", webinarId: null, minutes: 1 }, [
      { id: "b", type: "if_else", condition: "field_at_least", tag: "", field: "webinar_watch_minutes", value: "1", yes: [{ id: "c", type: "add_tag", tag: "watched-1" }], no: [{ id: "d", type: "add_tag", tag: "under-1" }] },
    ]);
    const bina = await attendee("Bina Rao", "bina@example.com");
    const sid = crypto.randomUUID();
    await beat(bina.token, sid, "play", 0, 60);
    await later(bina.id, 40);
    await beat(bina.token, sid, "beat", 30, 90);
    expect(await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, minuteWf))).toHaveLength(0);
    await later(bina.id, 40);
    await beat(bina.token, sid, "beat", 30, 1810); // passes a whole minute and the pitch (30:00)
    expect((await reg(bina.id)).reachedPitchAt).not.toBeNull();

    await runDueWorkflows(server);
    const c = await contactOf(bina.id);
    expect(c.tags).toEqual(expect.arrayContaining(["saw-pitch", "watched-1"]));
    expect(c.tags).not.toContain("under-1");
    expect(c.customFields).toMatchObject({ webinar_watch_minutes: 1, webinar_reached_pitch: true });
    const defs = await t.admin.select().from(customFieldDefinitions).where(and(eq(customFieldDefinitions.subAccountId, subAccountId), eq(customFieldDefinitions.folder, "Webinars")));
    expect(defs.map((d) => [d.key, d.type]).sort()).toEqual([["webinar_reached_pitch", "checkbox"], ["webinar_watch_minutes", "number"]]);
    const notes = await t.admin.select().from(contactNotes).where(eq(contactNotes.contactId, c.id));
    expect(notes.map((n) => n.body)).toContain('Stayed to the pitch in the webinar "Conceive Naturally Masterclass"');

    // More watching: minute 2 isn't minute 1, and the pitch only counts once.
    await later(bina.id, 70);
    await beat(bina.token, sid, "beat", 60, 1900);
    await runDueWorkflows(server);
    expect(await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, minuteWf))).toHaveLength(1);
    expect(await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, pitchWf))).toHaveLength(1);
  });

  it("the jobs tick marks people who left before the pitch and fills their watch fields", async () => {
    const leftWf = await automation("Left early", { type: "webinar_left_before_pitch", webinarId, webinarIds: [webinarId] }, [{ id: "a", type: "add_tag", tag: "left-early" }]);
    const chen = await attendee("Chen Li", "chen@example.com");
    const dana = await attendee("Dana Roy", "dana@example.com");
    for (const p of [chen, dana]) {
      const sid = crypto.randomUUID();
      await beat(p.token, sid, "play", 0, 60);
      await later(p.id, 40);
      await beat(p.token, sid, "leave", 30, 95);
    }
    // Nothing yet: they only just stopped.
    expect(await finalizeWebinarWatching(server)).toBe(0);

    // Chen stopped 15 minutes ago and the pitch (30 min in, +10 min) has passed in his session. Dana's
    // session started 20 minutes ago, so her pitch moment is still to come: fields only.
    await t.admin.update(webinarRegistrations).set({ lastSeenAt: new Date(Date.now() - 15 * 60_000), sessionAt: new Date(Date.now() - 45 * 60_000) }).where(eq(webinarRegistrations.id, chen.id));
    await t.admin.update(webinarRegistrations).set({ lastSeenAt: new Date(Date.now() - 15 * 60_000), sessionAt: new Date(Date.now() - 20 * 60_000) }).where(eq(webinarRegistrations.id, dana.id));
    expect(await finalizeWebinarWatching(server)).toBe(2);
    expect((await reg(chen.id)).leftEarlyAt).not.toBeNull();
    expect((await reg(dana.id)).leftEarlyAt).toBeNull();
    expect((await contactOf(dana.id)).customFields).toMatchObject({ webinar_watch_minutes: 0, webinar_reached_pitch: false });
    expect(await finalizeWebinarWatching(server)).toBe(0); // not twice

    await runDueWorkflows(server);
    expect((await contactOf(chen.id)).tags).toContain("left-early");
    expect((await contactOf(dana.id)).tags).not.toContain("left-early");
    expect(await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, leftWf))).toHaveLength(1);
  });

  it("reports watch time per attendee, groups and reached-pitch rate for the team", async () => {
    const report = (await as((tx) => webinarWatchReport(tx, subAccountId, webinarId)))!;
    expect(report.pitchSeconds).toBe(1800);
    expect(report.watchers).toBe(4);
    const byName = Object.fromEntries(report.attendees.map((a) => [a.name, a]));
    expect(byName["Bina Rao"]).toMatchObject({ reachedPitch: true, bucket: "pitch", sessions: 1 });
    expect(byName["Riya Sen"]).toMatchObject({ reachedPitch: false, sessions: 2, skips: 2, bucket: "under2" });
    expect(byName["Chen Li"]).toMatchObject({ leftEarly: true, bucket: "under2" });
    expect(report.reachedPitchRate).toBe(25);
    expect(report.rejoins).toBe(1);
    expect(report.buckets.find((b) => b.key === "pitch")!.count).toBe(1);
    expect(report.buckets.reduce((n, b) => n + b.count, 0)).toBe(4);
  });

  it("the bare join link's email step finds or creates the contact before the room opens", async () => {
    const id = await as((tx) => createWebinar(tx, { agencyId, subAccountId, userId: owner }, "Room class"));
    const at = new Date(Date.now() + 5 * 60_000);
    at.setSeconds(0, 0);
    await as((tx) => updateWebinar(tx, subAccountId, id, { ...base, title: "Room class", interactions: [], startsAt: at.toISOString() }));
    const joined = await server((tx) => joinWebinarByEmail(tx, id, { email: "walkin@example.com", name: "Walk In" }));
    expect(joined).toMatchObject({ url: expect.stringMatching(/^\/w\/room\//) });
    const token = (joined as { url: string }).url.replace("/w/room/", "");
    const [c] = await t.admin.select().from(contacts).where(eq(contacts.email, "walkin@example.com"));
    expect(c).toMatchObject({ firstName: "Walk", lastName: "In" });
    // Their beats are theirs.
    await beat(token, crypto.randomUUID(), "play", 0, 0);
    const [s] = await t.admin.select().from(webinarWatchSessions).where(eq(webinarWatchSessions.webinarId, id));
    expect(s).toMatchObject({ contactId: c!.id });
    // The same email again is the same contact and registration.
    const again = await server((tx) => joinWebinarByEmail(tx, id, { email: "WALKIN@example.com" }));
    expect(again).toMatchObject({ url: `/w/room/${token}` });
  });

  it("beats and the tick are for the server only", async () => {
    for (const call of [sql`select app.webinar_watch(gen_random_uuid(), gen_random_uuid(), 'beat', 30, 0, 0)`, sql`select app.webinar_watch_finalize(10)`]) {
      const error = await as((tx) => tx.execute(call)).catch((e: unknown) => e);
      expect((error as { cause?: { code?: string } }).cause?.code).toBe("42501");
    }
  });
});
