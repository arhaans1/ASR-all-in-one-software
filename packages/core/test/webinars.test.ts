import { webinarRegistrations, withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  answerQuestion,
  askQuestion,
  connectEmailChannel,
  isValidSession,
  listQuestions,
  momentsAt,
  myQuestions,
  parseChatScript,
  reminderEmail,
  sessionOptions,
  simulatedAttendees,
  spotsLeft,
  voteInPoll,
  webinarAnalytics,
  createAgency,
  createSubAccount,
  createWebinar,
  createWorkflow,
  getWebinar,
  listRegistrations,
  listWebinars,
  registerForWebinar,
  roomState,
  runDueWorkflows,
  runWebinarReminders,
  saveWorkflow,
  setWorkflowStatus,
  trackWebinar,
  upcomingSessions,
  updateWebinar,
  verifyRoomToken,
  webinarRoom,
  workflowProgress,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: "<x>" }) });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await as(owner, (tx) => connectEmailChannel(tx, { agencyId, subAccountId, userId: owner }, { address: "hi@lc.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("webinar schedule", () => {
  it("lists upcoming evergreen sessions in the webinar's time zone and works out the room phase", () => {
    const s = upcomingSessions({ kind: "evergreen", startsAt: null, dailyTimes: ["19:00", "11:00"], timezone: "Asia/Kolkata", durationMinutes: 60 }, new Date("2026-12-07T05:35:00Z"), 3); // 11:05 IST
    expect(s.map((d) => d.toISOString())).toEqual(["2026-12-07T05:30:00.000Z", "2026-12-07T13:30:00.000Z", "2026-12-08T05:30:00.000Z"]); // 11:00 still joinable (10 min late)
    const w = { kind: "evergreen", startsAt: null, dailyTimes: [], timezone: "Asia/Kolkata", durationMinutes: 60, replayHours: 24 };
    const at = new Date("2026-12-07T05:30:00Z");
    expect(roomState(w, at, new Date("2026-12-07T05:00:00Z"))).toEqual({ phase: "waiting", startsInMs: 1_800_000 });
    expect(roomState(w, at, new Date("2026-12-07T06:00:00Z"))).toEqual({ phase: "live", offsetSeconds: 1800 });
    expect(roomState(w, at, new Date("2026-12-07T08:00:00Z"))).toEqual({ phase: "replay" });
    expect(roomState(w, at, new Date("2026-12-09T08:00:00Z"))).toEqual({ phase: "ended" });
  });
});

describe("webinars", () => {
  it("registers, sends reminders, tracks attendance and offer clicks, and starts automations", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const id = await as(owner, (tx) => createWebinar(tx, scope, "Conceive Naturally Masterclass"));
    const base = { title: "Conceive Naturally Masterclass", description: "", kind: "live" as const, status: "published" as const, videoUrl: "https://youtu.be/dQw4w9WgXcQ", durationMinutes: 60, timezone: "Asia/Kolkata", dailyTimes: [], interactions: [{ id: "offer1", type: "offer" as const, at: 2700, title: "Join the program", buttonLabel: "Join now", url: "https://example.com/pay" }], replayHours: 24, tags: ["webinar-lead"] };
    await expect(as(owner, (tx) => updateWebinar(tx, subAccountId, id, { ...base, startsAt: null }))).rejects.toThrow("live session");
    const startsAt = new Date(Date.now() + 2 * 3_600_000);
    startsAt.setSeconds(0, 0);
    await as(owner, (tx) => updateWebinar(tx, subAccountId, id, { ...base, startsAt: startsAt.toISOString() }));
    expect((await as(owner, (tx) => getWebinar(tx, subAccountId, id)))!.interactions).toEqual([{ id: "offer1", type: "offer", at: 2700, title: "Join the program", buttonLabel: "Join now", url: "https://example.com/pay" }]);

    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "Attendee follow-up"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Attendee follow-up", trigger: { type: "webinar_attended", webinarId: id }, steps: [{ id: "a", type: "add_tag", tag: "attended" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    await expect(server((tx) => registerForWebinar(tx, id, { name: "Riya", email: "riya@example.com", phone: "", sessionAt: new Date(startsAt.getTime() + 60_000).toISOString() }, "https://app.test"))).rejects.toThrow("isn't available");
    const token = await server((tx) => registerForWebinar(tx, id, { name: "Riya Sen", email: "Riya@Example.com", phone: "", sessionAt: startsAt.toISOString() }, "https://app.test"));
    expect(verifyRoomToken(token)).not.toBeNull();
    expect(verifyRoomToken(token.replace(/.$/, "x"))).toBeNull();
    const room = (await server((tx) => webinarRoom(tx, token)))!;
    expect(room).toMatchObject({ first_name: "Riya", webinar: { title: "Conceive Naturally Masterclass", video_url: "https://youtu.be/dQw4w9WgXcQ" } });

    expect(await runWebinarReminders(server, { transport })).toMatchObject({ sent: 1 });
    expect(mails.at(-1)).toMatchObject({ to: "riya@example.com", subject: "You're registered: Conceive Naturally Masterclass" });
    expect(mails.at(-1)!.text).toContain(`https://app.test/w/room/${token}`);
    expect(await runWebinarReminders(server, { transport })).toMatchObject({ sent: 0 }); // not twice

    // Too early: visiting doesn't count as attending.
    await server((tx) => trackWebinar(tx, token, "seen"));
    expect((await as(owner, (tx) => listRegistrations(tx, id)))[0]!.attendedAt).toBeNull();
    // Session time: attendance recorded once, automation starts; offer click recorded.
    await t.admin.update(webinarRegistrations).set({ sessionAt: new Date(Date.now() - 60_000) });
    await server((tx) => trackWebinar(tx, token, "seen"));
    await server((tx) => trackWebinar(tx, token, "offer"));
    const [reg] = await as(owner, (tx) => listRegistrations(tx, id));
    expect(reg).toMatchObject({ name: "Riya Sen" });
    expect(reg!.attendedAt).not.toBeNull();
    expect(reg!.offerClickedAt).not.toBeNull();
    await runDueWorkflows(server);
    expect((await as(owner, (tx) => workflowProgress(tx, wf))).totals).toEqual({ completed: 1 });
    expect((await as(owner, (tx) => listWebinars(tx, subAccountId)))[0]).toMatchObject({ registered: 1, attended: 1, clicked: 1 });
  });
});

describe("evergreen scheduling", () => {
  const base = { kind: "evergreen", startsAt: null, dailyTimes: ["11:00", "19:00"], timezone: "Asia/Kolkata", durationMinutes: 60 };
  // Monday 7 Dec 2026, 11:05 IST
  const now = new Date("2026-12-07T05:35:00Z");
  it("runs on chosen weekdays, skips blackout dates and adds one-off dates", () => {
    const w = { ...base, schedule: { weekdays: [1, 3], blackoutDates: ["2026-12-09"], specificDates: ["2026-12-12T10:00"] } };
    const ist = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", dateStyle: "short", timeStyle: "short", hourCycle: "h23" }).format(d);
    expect(sessionOptions(w, now).slice(0, 4).map((o) => ist(o.at))).toEqual(["2026-12-07, 11:00", "2026-12-07, 19:00", "2026-12-12, 10:00", "2026-12-14, 11:00"]);
  });
  it("offers watch-now and just-in-time sessions and accepts them", () => {
    const w = { ...base, dailyTimes: [], schedule: { instantWatch: true, justInTime: { enabled: true, everyMinutes: 15 } } };
    const opts = sessionOptions(w, now);
    expect(opts.map((o) => o.kind)).toEqual(["instant", "jit"]);
    expect(opts[1]!.at.toISOString()).toBe("2026-12-07T05:45:00.000Z");
    expect(isValidSession(w, opts[0]!.at, now)).toBe(true);
    expect(isValidSession(w, opts[1]!.at, now)).toBe(true);
    expect(isValidSession(w, new Date("2026-12-07T05:47:00Z"), now)).toBe(false);
    expect(isValidSession(w, new Date("2026-12-07T09:00:00Z"), now)).toBe(false);
  });
});

describe("room moments", () => {
  it("imports a chat script, plays moments at the right second and simulates attendance", () => {
    const { lines, errors } = parseChatScript("time,name,message\n0:30, Priya, Hello from Pune!\n75\tRahul\tIs this live?\nbad line\n1:02:03,\"Dr, A\",\"Great, thanks\"");
    expect(lines.map((l) => [l.at, l.name, l.text])).toEqual([[30, "Priya", "Hello from Pune!"], [75, "Rahul", "Is this live?"], [3723, "Dr, A", "Great, thanks"]]);
    expect(errors).toEqual([4]);
    const items = [...lines, { id: "o1xx", type: "offer" as const, at: 60, until: 600, title: "Offer", buttonLabel: "Buy", url: "https://x.example", spots: 30 }, { id: "p1xx", type: "poll" as const, at: 40, question: "Where from?", options: ["North", "South"], duration: 60, showResults: true }];
    const m = momentsAt(items, 90);
    expect(m.chat).toHaveLength(2);
    expect(m.offer?.id).toBe("o1xx");
    expect(m.poll?.id).toBe("p1xx");
    expect(momentsAt(items, 700).offer).toBeNull();
    expect(spotsLeft(items[3] as never, 60)).toBe(30);
    expect(spotsLeft(items[3] as never, 60 + 900)).toBe(10);
    const att = { enabled: true, min: 40, max: 200 };
    const counts = [0, 300, 1800, 3500].map((s) => simulatedAttendees(att, s, 3600, 3));
    expect(counts[0]).toBe(40);
    expect(counts[2]).toBeGreaterThan(180);
    expect(counts[3]).toBeLessThan(counts[2]!);
    expect(counts.every((c) => c >= 40 && c <= 210)).toBe(true);
  });
  it("words reminders for the viewer's time zone and for attended vs missed", () => {
    const r = { kind: "24h" as const, first_name: "Riya", title: "Masterclass", session_at: "2026-12-08T13:30:00Z", timezone: "Asia/Kolkata", attended: false, viewer_timezone: "America/New_York" };
    expect(reminderEmail(r, "https://x/w/room/t").body).toContain("8:30");
    expect(reminderEmail({ ...r, kind: "replay" }, null).subject).toBe("Sorry we missed you: Masterclass");
    expect(reminderEmail({ ...r, kind: "replay", attended: true }, null).subject).toBe("The replay: Masterclass");
  });
});

describe("evergreen room features", () => {
  it("password, polls, questions and analytics", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const id = await as(owner, (tx) => createWebinar(tx, scope, "Evergreen class"));
    const input = {
      title: "Evergreen class", description: "", kind: "evergreen" as const, status: "published" as const, videoUrl: "https://youtu.be/dQw4w9WgXcQ", durationMinutes: 60, timezone: "Asia/Kolkata", startsAt: null, dailyTimes: [],
      schedule: { weekdays: [], specificDates: [], blackoutDates: [], justInTime: { enabled: false, everyMinutes: 15 }, instantWatch: true, sessionsShown: 6 },
      interactions: [{ id: "poll1", type: "poll" as const, at: 60, question: "Ready?", options: ["Yes", "No"], duration: 60, showResults: true }],
      passwordMode: "set" as const, password: "secret1", replayHours: 24, tags: [],
    };
    await as(owner, (tx) => updateWebinar(tx, subAccountId, id, input));
    const reg = (name: string, email: string, password: string) => server((tx) => registerForWebinar(tx, id, { name, email, phone: "", sessionAt: new Date(Math.floor(Date.now() / 1000) * 1000).toISOString(), password, timezone: "Asia/Kolkata" }, "https://app.test"));
    await expect(reg("A", "a@example.com", "")).rejects.toThrow("Enter the webinar password");
    await expect(reg("A", "a@example.com", "wrong")).rejects.toThrow("isn't right");
    const t1 = await reg("Asha", "asha@example.com", "secret1");
    const t2 = await reg("Bina", "bina@example.com", "secret1");
    expect(await server((tx) => voteInPoll(tx, t1, "poll1", 0))).toEqual({ "0": 1 });
    expect(await server((tx) => voteInPoll(tx, t1, "poll1", 1))).toEqual({ "0": 1 }); // once only
    expect(await server((tx) => voteInPoll(tx, t2, "poll1", 1))).toEqual({ "0": 1, "1": 1 });
    expect(await server((tx) => voteInPoll(tx, t2, "poll1", 5))).toBeNull();
    expect(await server((tx) => voteInPoll(tx, t2, "nope", 0))).toBeNull();
    const room = (await server((tx) => webinarRoom(tx, t1)))!;
    expect(room.votes).toEqual({ poll1: 0 });
    expect(room.webinar.interactions[0]).toMatchObject({ id: "poll1" });
    await server((tx) => askQuestion(tx, t1, "Is there a payment plan?", 120));
    const [q] = await as(owner, (tx) => listQuestions(tx, id));
    expect(q).toMatchObject({ body: "Is there a payment plan?", atSecond: 120, name: "Asha" });
    await as(owner, (tx) => answerQuestion(tx, subAccountId, q!.id, { answer: "Yes, 3 instalments." }, owner));
    expect((await server((tx) => myQuestions(tx, t1)))[0]).toMatchObject({ answer: "Yes, 3 instalments." });
    expect(await server((tx) => myQuestions(tx, t2))).toEqual([]);
    // Watch beats: attended, watch time and furthest point.
    for (const o of [30, 60, 900]) await server((tx) => trackWebinar(tx, t1, "seen", o));
    await server((tx) => trackWebinar(tx, t1, "handout"));
    const a = (await as(owner, (tx) => webinarAnalytics(tx, subAccountId, id)))!;
    expect(a).toMatchObject({ registrations: 2, attended: 1, handoutClicks: 1, questions: 1, openQuestions: 0 });
    expect(a.avgWatchMinutes).toBe(2); // 3 beats × 30 s, rounded
    expect(a.dropOff[0]).toEqual({ minute: 0, percent: 100 });
    expect(a.dropOff.find((d) => d.minute === 16)!.percent).toBe(0);
    expect(a.polls[0]!.options).toEqual([{ label: "Yes", votes: 1 }, { label: "No", votes: 1 }]);
  });
});
