import { webinarRegistrations, withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectEmailChannel,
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
    const base = { title: "Conceive Naturally Masterclass", description: "", kind: "live" as const, status: "published" as const, videoUrl: "https://youtu.be/dQw4w9WgXcQ", durationMinutes: 60, timezone: "Asia/Kolkata", dailyTimes: [], offerLabel: "Join the program", offerUrl: "https://example.com/pay", offerAtMinute: 45, replayHours: 24, tags: ["webinar-lead"] };
    await expect(as(owner, (tx) => updateWebinar(tx, subAccountId, id, { ...base, startsAt: null }))).rejects.toThrow("live session");
    const startsAt = new Date(Date.now() + 2 * 3_600_000);
    startsAt.setSeconds(0, 0);
    await as(owner, (tx) => updateWebinar(tx, subAccountId, id, { ...base, startsAt: startsAt.toISOString() }));
    expect((await as(owner, (tx) => getWebinar(tx, subAccountId, id)))!.offer).toEqual({ label: "Join the program", url: "https://example.com/pay", atMinute: 45 });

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
