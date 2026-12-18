import { agencyMembers, projects, subAccountMembers, teamTasks, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  commTicketProjects,
  createAgency,
  createCommMeeting,
  createCommTicket,
  createSubAccount,
  ensureCommClientConversation,
  formatInZone,
  fromZonedInput,
  getCommConversation,
  getCommMeeting,
  getCommMeetingCard,
  getCommTicketCard,
  googleCalendarAddLink,
  listClientTickets,
  listCommCards,
  markCommMeetingInviteFailed,
  meetingIcs,
  meetingWhen,
  pickCommTopic,
  postCommMessage,
  saveMyCalendarConnection,
  sendCommMeetingInvite,
  setCommTicketStatus,
  safeZone,
  ticketLabel,
  ticketMessageHref,
  zonedInputValue,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.GOOGLE_OAUTH_CLIENT_ID = "gid";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "gsecret";

const MEET = "https://meet.google.com/abc-defg-hij";

describe("ticket and meeting helpers (no database)", () => {
  const m = { id: "m1", title: "Kick-off, call; review", notes: "Agenda:\nGoals", startsAt: "2030-03-04T10:00:00.000Z", endsAt: "2030-03-04T10:45:00.000Z", meetUrl: MEET, timeZone: "Asia/Kolkata" };

  it("labels tickets and links to their message", () => {
    expect(ticketLabel(1001)).toBe("#TK-1001");
    expect(ticketMessageHref("ag", "sub", { messageId: "msg", topicId: "top", parentId: null })).toBe("/agency/ag/chat?c=sub&topic=top&m=msg");
    expect(ticketMessageHref("ag", "sub", { messageId: "msg", topicId: "top", parentId: "par" })).toBe("/agency/ag/chat?c=sub&topic=top&thread=par&m=msg");
  });

  it("makes an .ics file with escaped text and folded lines", () => {
    const ics = meetingIcs({ ...m, notes: "x".repeat(200) }, new Date("2030-01-01T00:00:00Z"));
    expect(ics).toContain("DTSTART:20300304T100000Z\r\n");
    expect(ics).toContain("DTEND:20300304T104500Z\r\n");
    expect(ics).toContain("SUMMARY:Kick-off\\, call\\; review\r\n");
    expect(ics).toContain(`URL:${MEET}`);
    for (const line of ics.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });

  it("makes Google's add-to-calendar link and the card's time", () => {
    const url = new URL(googleCalendarAddLink(m));
    expect(url.origin).toBe("https://calendar.google.com");
    expect(url.searchParams.get("dates")).toBe("20300304T100000Z/20300304T104500Z");
    expect(url.searchParams.get("details")).toContain(`Join: ${MEET}`);
    expect(meetingWhen(m)).toMatch(/Mon.*4 Mar.*2030 · 3:30.*– 4:15 pm IST$/i);
  });

  it("shows and reads times on the account's clock, whatever the device's zone", () => {
    expect(formatInZone("2026-12-18T05:30:00Z", "Asia/Kolkata")).toMatch(/Fri.*18 Dec.*11:00 am IST$/);
    expect(zonedInputValue(new Date("2026-12-18T05:30:00Z"), "Asia/Kolkata")).toBe("2026-12-18T11:00");
    expect(fromZonedInput("2026-12-18T11:00", "Asia/Kolkata")!.toISOString()).toBe("2026-12-18T05:30:00.000Z");
    // Summer time: 9:00 in New York in July is 13:00 UTC.
    expect(fromZonedInput("2030-07-01T09:00", "America/New_York")!.toISOString()).toBe("2030-07-01T13:00:00.000Z");
    expect(fromZonedInput("", "Asia/Kolkata")).toBeNull();
    expect(safeZone("Asia/Calcutta")).toBe("Asia/Kolkata");
    expect(safeZone("Nowhere/Land")).toBe("Asia/Kolkata");
    expect(safeZone(null)).toBe("Asia/Kolkata");
  });
});

describe("tickets and meetings as people use them", () => {
  let t: TestDb;
  let owner: string;
  let staff: string;
  let client: string;
  let agencyId: string;
  let subAccountId: string;
  let conv: string;
  let topicId: string;
  const as = <T>(u: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: u }, fn);

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("cards-owner@example.com");
    staff = await t.createUser("asha@example.com");
    client = await t.createUser("dr.mehta@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-cards" }));
    subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dr Mehta" }));
    await t.admin.insert(agencyMembers).values({ agencyId, userId: staff, role: "staff" });
    await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: client, role: "user", modules: ["contacts"] });
    conv = await as(client, (tx) => ensureCommClientConversation(tx, subAccountId));
    topicId = pickCommTopic((await as(client, (tx) => getCommConversation(tx, conv)))!)!.id;
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it("turns a client's message into a ticket on a project; the client follows it on the message", async () => {
    const [project] = await t.admin.insert(projects).values({ agencyId, subAccountId, name: "Funnel launch" }).returning({ id: projects.id });
    expect((await as(owner, (tx) => commTicketProjects(tx, subAccountId))).map((p) => p.name)).toEqual(["Funnel launch"]);
    const msg = await as(client, (tx) => postCommMessage(tx, { topicId, body: "The checkout button is broken on mobile" }));
    const id = await as(owner, (tx) =>
      createCommTicket(tx, { messageId: msg, title: "Fix the checkout button", priority: "high", projectId: project!.id, assigneeId: staff, showToClient: true, includeContext: true }),
    );
    const [ticket] = await as(owner, (tx) => listClientTickets(tx, subAccountId));
    expect(ticket).toMatchObject({ id, number: 1001, status: "open", priority: "high", projectName: "Funnel launch", assigneeId: staff, messageId: msg, topicId });
    const phases = await t.admin.execute<{ name: string; task: string }>(sql`select ph.name, pt.name as task from project_tasks pt join project_phases ph on ph.id = pt.phase_id where pt.project_id = ${project!.id}`);
    expect([...phases]).toEqual([{ name: "Tickets", task: "#TK-1001 Fix the checkout button" }]);
    // The action hands the chat this card straight back (read as the person: RLS).
    expect(await as(owner, (tx) => getCommTicketCard(tx, id))).toMatchObject({ id, number: 1001, messageId: msg, status: "open" });
    expect((await as(client, (tx) => getCommConversation(tx, conv)))!.timeZone).toBe("Asia/Kolkata");
    const [card] = await t.admin.select().from(teamTasks).where(eq(teamTasks.boardUserId, staff));
    expect(card!.notes).toContain("The checkout button is broken on mobile");

    // The client sees the ticket on the message, and its status as the team moves it.
    expect((await as(client, (tx) => listCommCards(tx, conv))).tickets.map((k) => k.id)).toEqual([id]);
    await as(staff, (tx) => setCommTicketStatus(tx, id, "in_progress"));
    expect((await as(client, (tx) => listCommCards(tx, conv))).tickets[0]!.status).toBe("in_progress");
    await expect(as(client, (tx) => setCommTicketStatus(tx, id, "done"))).rejects.toThrow();
    await expect(as(owner, (tx) => createCommTicket(tx, { messageId: msg, title: "  ", priority: "low" }))).rejects.toThrow("Give the ticket a title.");
  });

  it("a ticket the client isn't shown stays with the team", async () => {
    const msg = await as(client, (tx) => postCommMessage(tx, { topicId, body: "Also, can we change the logo?" }));
    const id = await as(staff, (tx) => createCommTicket(tx, { messageId: msg, title: "Logo change", priority: "low", assigneeId: staff, showToClient: false, includeContext: false }));
    expect((await as(owner, (tx) => listCommCards(tx, conv))).tickets.map((k) => k.id)).toContain(id);
    expect((await as(owner, (tx) => listCommCards(tx, conv, { clientView: true }))).tickets.map((k) => k.id)).not.toContain(id);
    expect((await as(client, (tx) => listCommCards(tx, conv))).tickets.map((k) => k.id)).not.toContain(id);
    expect(await as(client, (tx) => getCommTicketCard(tx, id))).toBeNull();
  });

  it("schedules a meeting: without a calendar the card offers the .ics; with Google, guests get invites and a Meet link", async () => {
    const date = "2030-03-04";
    const noCal = await as(owner, (tx) =>
      createCommMeeting(tx, { topicId, title: "Kick-off call", date, time: "15:30", minutes: 45, agencyGuests: [staff], clientGuests: [client], timeZone: "Asia/Calcutta" }),
    );
    expect(await as(owner, (tx) => getCommMeetingCard(tx, noCal))).toMatchObject({ id: noCal, inviteStatus: "pending" });
    expect(await withService(t.admin, (tx) => sendCommMeetingInvite(tx, noCal))).toBe("no_calendar");
    expect(await withService(t.admin, (tx) => sendCommMeetingInvite(tx, noCal))).toBe("skipped");
    expect(await as(client, (tx) => getCommMeeting(tx, noCal))).toMatchObject({ startsAt: "2030-03-04T10:00:00.000Z", endsAt: "2030-03-04T10:45:00.000Z", timeZone: "Asia/Kolkata", inviteStatus: "no_calendar", meetUrl: null });

    await as(owner, (tx) => saveMyCalendarConnection(tx, owner, "google", { refreshToken: "r", accessToken: "a", expiresAt: new Date(0), email: "owner@gmail.com" }));
    const calls: { url: string; body: string }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: String(init?.body ?? "") });
      if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "fresh", expires_in: 3600 });
      if (url.includes("/events")) return Response.json({ id: "gevt_9", htmlLink: "https://calendar.google.com/event?eid=1", hangoutLink: MEET });
      return new Response("no", { status: 404 });
    }) as unknown as typeof fetch;
    const withCal = await as(owner, (tx) => createCommMeeting(tx, { topicId, title: "Review", date, time: "17:00", minutes: 30, agencyGuests: [staff], clientGuests: [client] }));
    expect(await withService(t.admin, (tx) => sendCommMeetingInvite(tx, withCal, f))).toBe("sent");
    const post = calls.find((c) => c.url.includes("/events"))!;
    expect(post.url).toContain("sendUpdates=all");
    expect(post.url).toContain("conferenceDataVersion=1");
    const body = JSON.parse(post.body) as { attendees: { email: string }[]; conferenceData: unknown };
    expect(body.attendees.map((a) => a.email).sort()).toEqual(["asha@example.com", "dr.mehta@example.com"]);
    expect(body.conferenceData).toBeTruthy();
    const cards = await as(client, (tx) => listCommCards(tx, conv));
    expect(cards.meetings.find((x) => x.id === withCal)).toMatchObject({ inviteStatus: "sent", meetUrl: MEET });

    // Sending broke before its result was saved: the card says the invites failed (a result already saved stays).
    const broken = await as(owner, (tx) => createCommMeeting(tx, { topicId, title: "Broken", date, time: "12:00", minutes: 30, clientGuests: [client] }));
    await withService(t.admin, (tx) => markCommMeetingInviteFailed(tx, broken, new Error("Google was down")));
    await withService(t.admin, (tx) => markCommMeetingInviteFailed(tx, withCal, new Error("late")));
    expect(await as(owner, (tx) => getCommMeetingCard(tx, broken))).toMatchObject({ inviteStatus: "failed" });
    expect(await as(owner, (tx) => getCommMeetingCard(tx, withCal))).toMatchObject({ inviteStatus: "sent" });

    await expect(as(client, (tx) => createCommMeeting(tx, { topicId, title: "Mine", date, time: "10:00", minutes: 30, clientGuests: [client] }))).rejects.toThrow();
    await expect(as(owner, (tx) => createCommMeeting(tx, { topicId, title: "Bad", date: "2030-03-04", time: "10:00", minutes: 2, clientGuests: [client] }))).rejects.toThrow("Meetings are at least 5 minutes.");
  });
});
