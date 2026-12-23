import { contactNotes, contacts, webinarRegistrations, webinars, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSubAccount,
  createWebinar,
  createWorkflow,
  awaitsJoinLink,
  getFunnel,
  instantiateFunnelTemplate,
  publishFunnel,
  updateFunnelSettings,
  funnelMergeFields,
  getWebinar,
  joinWebinar,
  joinWebinarByEmail,
  parseFunnelSettings,
  registerForWebinar,
  roomToken,
  saveWorkflow,
  setWorkflowStatus,
  updateWebinar,
  verifyRoomToken,
  webinarJoinPath,
  webinarRoom,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const ZOOM = "https://us06web.zoom.us/j/85212345678?pwd=abc";

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
});

afterAll(async () => {
  await t?.cleanup();
});

/** A published live webinar on Zoom starting `minutes` from now. */
async function zoomWebinar(title: string, minutes: number) {
  const id = await as((tx) => createWebinar(tx, { agencyId, subAccountId, userId: owner }, title));
  const startsAt = new Date(Date.now() + minutes * 60_000);
  startsAt.setSeconds(0, 0);
  await as((tx) =>
    updateWebinar(tx, subAccountId, id, { title, description: "", kind: "live", status: "published", videoUrl: "", joinUrl: ZOOM, durationMinutes: 60, timezone: "Asia/Kolkata", startsAt: startsAt.toISOString(), dailyTimes: [], replayHours: 24, tags: ["webinar-lead"] }),
  );
  return { id, startsAt };
}

const registration = async (token: string) => (await t.admin.select().from(webinarRegistrations).where(eq(webinarRegistrations.id, verifyRoomToken(token)!)))[0]!;

describe("tracked webinar join link", () => {
  it("a registrant's link logs attendance once, starts 'Attended' automations and opens the Zoom link", async () => {
    const { id, startsAt } = await zoomWebinar("Live on Zoom", 5);
    expect((await as((tx) => getWebinar(tx, subAccountId, id)))!.joinUrl).toBe(ZOOM);
    const wf = await as((tx) => createWorkflow(tx, { agencyId, subAccountId, userId: owner }, "Came"));
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Came", trigger: { type: "webinar_attended", webinarId: id }, steps: [{ id: "a", type: "add_tag", tag: "came" }] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    const token = await server((tx) => registerForWebinar(tx, id, { name: "Riya Sen", email: "riya@example.com", phone: "", sessionAt: startsAt.toISOString() }, "https://app.test"));
    // The room link for a webinar held elsewhere says so (the room page redirects to the join link).
    expect((await server((tx) => webinarRoom(tx, token)))!.webinar.join_url).toBe(ZOOM);
    expect(webinarJoinPath(id, verifyRoomToken(token))).toBe(`/w/join/${id}?t=${token}`);

    // Another webinar's id with this token: nothing happens.
    const other = await zoomWebinar("Other", 5);
    expect(await server((tx) => joinWebinar(tx, other.id, token))).toBeNull();
    expect(await server((tx) => joinWebinar(tx, id, "not-a-token"))).toBeNull();

    const r = await server((tx) => joinWebinar(tx, id, token));
    expect(r).toMatchObject({ state: "open", url: ZOOM });
    await server((tx) => joinWebinar(tx, id, token));
    const reg = await registration(token);
    expect(reg.attendedAt).not.toBeNull();
    const notes = await t.admin.select().from(contactNotes).where(eq(contactNotes.contactId, reg.contactId));
    expect(notes.filter((n) => n.body.startsWith("Attended")).length).toBe(1);
    expect(await t.admin.select().from(workflowEnrollments).where(and(eq(workflowEnrollments.workflowId, wf), eq(workflowEnrollments.contactId, reg.contactId)))).toHaveLength(1);
  });

  it("too early: says when it starts and logs nothing; ended: logs nothing", async () => {
    const early = await zoomWebinar("Tonight", 120);
    const token = await server((tx) => registerForWebinar(tx, early.id, { name: "Kiran", email: "kiran@example.com", phone: "", sessionAt: early.startsAt.toISOString() }, "https://app.test"));
    expect(await server((tx) => joinWebinar(tx, early.id, token))).toMatchObject({ state: "early", url: ZOOM });
    expect((await registration(token)).attendedAt).toBeNull();

    await t.admin.update(webinars).set({ startsAt: new Date(Date.now() - 3 * 3_600_000) }).where(eq(webinars.id, early.id));
    await t.admin.update(webinarRegistrations).set({ sessionAt: new Date(Date.now() - 3 * 3_600_000) }).where(eq(webinarRegistrations.id, verifyRoomToken(token)!));
    expect(await server((tx) => joinWebinar(tx, early.id, token))).toMatchObject({ state: "ended" });
    expect((await registration(token)).attendedAt).toBeNull();
  });

  it("the email step: a registrant gets their own registration; an unknown email becomes a contact and an attendee", async () => {
    const { id, startsAt } = await zoomWebinar("Open house", 10);
    const token = await server((tx) => registerForWebinar(tx, id, { name: "Asha", email: "asha@example.com", phone: "", sessionAt: startsAt.toISOString() }, "https://app.test"));
    const known = await server((tx) => joinWebinarByEmail(tx, id, { email: "ASHA@example.com" }));
    expect(known).toMatchObject({ state: "open", url: ZOOM, token: roomToken(verifyRoomToken(token)!) });

    const fresh = await server((tx) => joinWebinarByEmail(tx, id, { email: "walkin@example.com", name: "Walk In" }));
    expect(fresh).toMatchObject({ state: "open", url: ZOOM });
    const [c] = await t.admin.select().from(contacts).where(eq(contacts.email, "walkin@example.com"));
    expect(c).toMatchObject({ firstName: "Walk", lastName: "In", source: "Webinar: Open house" });
    expect(c!.tags).toContain("webinar-lead");
    const regs = await t.admin.select().from(webinarRegistrations).where(eq(webinarRegistrations.contactId, c!.id));
    expect(regs).toHaveLength(1);
    expect(regs[0]).toMatchObject({ origin: "join link" });
    expect(regs[0]!.attendedAt).not.toBeNull();

    await expect(server((tx) => joinWebinarByEmail(tx, id, { email: "nope" }))).rejects.toThrow("valid email");
  });

  it("password webinars ask newcomers for the password; evergreen webinars send newcomers to registration", async () => {
    const { id } = await zoomWebinar("Members only", 10);
    await as(async (tx) => {
      const w = (await getWebinar(tx, subAccountId, id))!;
      await updateWebinar(tx, subAccountId, id, { title: w.title, description: "", kind: "live", status: "published", videoUrl: "", joinUrl: ZOOM, durationMinutes: 60, timezone: "Asia/Kolkata", startsAt: w.startsAt!.toISOString(), dailyTimes: [], replayHours: 24, tags: [], passwordMode: "set", password: "secret1" });
    });
    await expect(server((tx) => joinWebinarByEmail(tx, id, { email: "x@example.com" }))).rejects.toThrow("password");
    await expect(server((tx) => joinWebinarByEmail(tx, id, { email: "x@example.com", password: "wrong" }))).rejects.toThrow("isn't right");
    expect(await server((tx) => joinWebinarByEmail(tx, id, { email: "x@example.com", password: "secret1" }))).toMatchObject({ state: "open" });

    const ev = await as((tx) => createWebinar(tx, { agencyId, subAccountId, userId: owner }, "Evergreen"));
    await as((tx) => updateWebinar(tx, subAccountId, ev, { title: "Evergreen", description: "", kind: "evergreen", status: "published", videoUrl: "https://youtu.be/dQw4w9WgXcQ", joinUrl: ZOOM, durationMinutes: 60, timezone: "Asia/Kolkata", startsAt: null, dailyTimes: ["19:00"], replayHours: 24, tags: [] }));
    expect((await as((tx) => getWebinar(tx, subAccountId, ev)))!.joinUrl).toBeNull(); // outside links are for live webinars
    expect(await server((tx) => joinWebinarByEmail(tx, ev, { email: "new@example.com" }))).toEqual({ register: `/w/${ev}` });
  });

  it("a Zoom funnel publishes without its link: a warning, and registrants wait (nobody attended) until it's added", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const startsAt = new Date(Date.now() + 5 * 60_000);
    startsAt.setSeconds(0, 0);
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope, { type: "free_webinar", name: "Zoom class", settings: { room: "zoom", eventStart: startsAt.toISOString() } }));
    const webinarId = (await as((tx) => getFunnel(tx, subAccountId, id)))!.assets.webinarId!;
    // A webinar linked before `outside` was kept on it: publishing marks it.
    await t.admin.update(webinars).set({ room: {} }).where(eq(webinars.id, webinarId));

    const { warning } = await as((tx) => publishFunnel(tx, subAccountId, id, { allowPlaceholders: true }));
    expect(warning).toMatch(/^The Zoom link isn't added yet: add it in Funnel → Settings before the webinar starts\./);
    expect((await as((tx) => getFunnel(tx, subAccountId, id)))!.status).toBe("published");

    const token = await server((tx) => registerForWebinar(tx, webinarId, { name: "Early Bird", email: "early@example.com", phone: "", sessionAt: startsAt.toISOString() }, "https://app.test"));
    // The room page sends them to the join page (not our empty room), which says to wait.
    expect(awaitsJoinLink((await server((tx) => webinarRoom(tx, token)))!.webinar)).toBe(true);
    expect(await server((tx) => joinWebinar(tx, webinarId, token))).toMatchObject({ state: "waiting", url: `/w/join/${webinarId}?t=${token}` });
    expect(await server((tx) => joinWebinarByEmail(tx, webinarId, { email: "early@example.com" }))).toMatchObject({ state: "waiting" });
    expect((await registration(token)).attendedAt).toBeNull();
    const other = await zoomWebinar("Another", 5);
    expect(await server((tx) => joinWebinar(tx, other.id, token))).toBeNull();

    // Added while live: the same link opens Zoom and counts as attended; publishing again has nothing to warn about.
    await as((tx) => updateFunnelSettings(tx, scope, id, { joinLink: ZOOM }));
    expect(await server((tx) => joinWebinar(tx, webinarId, token))).toMatchObject({ state: "open", url: ZOOM });
    expect((await registration(token)).attendedAt).not.toBeNull();
    expect((await as((tx) => publishFunnel(tx, subAccountId, id, { allowPlaceholders: true }))).warning).toBeNull();

    // Taken out again and the session over: "ended", not a wait for a link that won't come.
    await as((tx) => updateFunnelSettings(tx, scope, id, { joinLink: "" }));
    await t.admin.update(webinarRegistrations).set({ sessionAt: new Date(Date.now() - 5 * 3_600_000) }).where(eq(webinarRegistrations.id, verifyRoomToken(token)!));
    expect(await server((tx) => joinWebinar(tx, webinarId, token))).toMatchObject({ state: "ended" });
  });

  it("our own room: the join link sends people to the room", async () => {
    const id = await as((tx) => createWebinar(tx, { agencyId, subAccountId, userId: owner }, "In our room"));
    const startsAt = new Date(Date.now() + 5 * 60_000);
    startsAt.setSeconds(0, 0);
    await as((tx) => updateWebinar(tx, subAccountId, id, { title: "In our room", description: "", kind: "live", status: "published", videoUrl: "https://youtu.be/dQw4w9WgXcQ", durationMinutes: 60, timezone: "Asia/Kolkata", startsAt: startsAt.toISOString(), dailyTimes: [], replayHours: 24, tags: [] }));
    const token = await server((tx) => registerForWebinar(tx, id, { name: "Dev", email: "dev@example.com", phone: "", sessionAt: startsAt.toISOString() }, "https://app.test"));
    expect(await server((tx) => joinWebinar(tx, id, token))).toMatchObject({ url: `/w/room/${token}` });
  });

  it("funnels with Zoom use the tracked link in {{funnel.join_link}}", () => {
    const s = parseFunnelSettings({ eventStart: "2030-03-16T13:30:00Z", room: "zoom", joinLink: ZOOM });
    expect(funnelMergeFields("X", s, null, "https://crm.test/w/join/w1?t=abc").join_link).toBe("https://crm.test/w/join/w1?t=abc");
    expect(funnelMergeFields("X", s).join_link).toBe(ZOOM);
    expect(funnelMergeFields("X", parseFunnelSettings({ room: "zoom" }), null, "https://crm.test/w/join/w1").join_link).toBe("https://crm.test/w/join/w1"); // no Zoom link yet: the tracked link asks people to wait
    expect(funnelMergeFields("X", parseFunnelSettings({ room: "zoom" })).join_link).toBe("");
  });
});
