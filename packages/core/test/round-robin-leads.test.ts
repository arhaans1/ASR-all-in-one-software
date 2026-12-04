import { appointments, contactAssignees, contactNotes, contacts, conversations, memberships, opportunities, pipelineStages, profiles, subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { and, asc, desc, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  bookAppointment,
  createAgency,
  createCalendar,
  createPipeline,
  createSubAccount,
  getBoard,
  getCalendar,
  getManagedAppointment,
  getPublicCalendar,
  getTeamBusy,
  listAppointments,
  listContacts,
  listConversations,
  manageToken,
  rescheduleManagedAppointment,
  saveCalendarTeam,
  teamMembers,
  updateCalendar,
  type WeeklyHours,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let asha: string;
let ravi: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
let sales: string;
let other: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const allDay = { start: "00:00", end: "23:45" };
const everyDay: WeeklyHours = { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] };
const day = (offset: number, hhmm: string) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return new Date(`${d.toISOString().slice(0, 10)}T${hhmm}:00+05:30`);
};

/** The team: Asha first (high priority), then Ravi, with the given lead setting. */
const team = (assignLead: "always" | "if_unowned" | "off", leadPipelineId: string | null = null) =>
  as(owner, (tx) =>
    saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, {
      kind: "round_robin",
      assignLead,
      leadPipelineId,
      members: [{ userId: asha, priority: 1 }, { userId: ravi, priority: 2 }],
    }),
  );
const book = (at: Date, email: string) =>
  visitor((tx) => bookAppointment(tx, calendarId, { startsAt: at.toISOString(), name: email.split("@")[0]!, email, phone: "", notes: "" }));
const stageOf = async (pipelineId: string) =>
  (await t.admin.select({ id: pipelineStages.id }).from(pipelineStages).where(eq(pipelineStages.pipelineId, pipelineId)).orderBy(asc(pipelineStages.position)))[0]!.id;
/** A lead the team already has: a contact (with an owner or not) and deals on both pipelines. */
const lead = async (email: string, ownerUserId: string | null, deals: { pipelineId: string; ownerUserId: string | null }[] = []) => {
  const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: email.split("@")[0]!, email, ownerUserId }).returning({ id: contacts.id });
  const ids: string[] = [];
  for (const d of deals) {
    const [o] = await t.admin
      .insert(opportunities)
      .values({ agencyId, subAccountId, pipelineId: d.pipelineId, stageId: await stageOf(d.pipelineId), contactId: c!.id, title: `${email} deal`, ownerUserId: d.ownerUserId })
      .returning({ id: opportunities.id });
    ids.push(o!.id);
  }
  return { contactId: c!.id, deals: ids };
};
const contactOwner = async (id: string) => (await t.admin.select({ o: contacts.ownerUserId }).from(contacts).where(eq(contacts.id, id)))[0]!.o;
const dealOwner = async (id: string) => (await t.admin.select({ o: opportunities.ownerUserId }).from(opportunities).where(eq(opportunities.id, id)))[0]!.o;
const assignees = async (id: string) =>
  (await t.admin.select({ u: contactAssignees.userId, role: contactAssignees.assignmentRole }).from(contactAssignees).where(eq(contactAssignees.contactId, id))).map((r) => `${r.u}:${r.role}`).sort();
const lastNote = async (id: string) =>
  (await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, id)).orderBy(desc(contactNotes.createdAt)))
    .map((r) => r.body)
    .find((b) => b.startsWith("Round robin:"));
const sees = async (userId: string, contactId: string) => {
  const list = await as(userId, (tx) => listContacts(tx, subAccountId, { limit: 500 }));
  return list.rows.some((c) => c.id === contactId);
};
const seesDeal = async (userId: string, pipelineId: string, dealId: string) =>
  (await as(userId, (tx) => getBoard(tx, subAccountId, pipelineId))).some((s) => s.opportunities.some((d) => d.id === dealId));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  asha = await t.createUser("asha@example.com");
  ravi = await t.createUser("ravi@example.com");
  await t.admin.update(profiles).set({ fullName: "Asha Rao" }).where(eq(profiles.id, asha));
  await t.admin.update(profiles).set({ fullName: "Ravi Kumar" }).where(eq(profiles.id, ravi));
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  const modules = ["calendars", "contacts", "opportunities", "conversations"];
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: asha, role: "user", modules },
    { subAccountId, agencyId, userId: ravi, role: "user", modules },
  ]);
  // Both reps see only what's assigned to them.
  for (const u of [asha, ravi]) {
    await t.admin.update(memberships).set({ dataScope: "assigned" }).where(and(eq(memberships.userId, u), eq(memberships.subAccountId, subAccountId)));
  }
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Free consultation"));
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
  await as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, minNoticeMinutes: 0, bufferMinutes: 0, slotIntervalMinutes: 30, weeklyHours: everyDay }));
  sales = await as(owner, (tx) => createPipeline(tx, { agencyId, subAccountId }, { name: "Sales" }));
  other = await as(owner, (tx) => createPipeline(tx, { agencyId, subAccountId }, { name: "Renewals" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("round robin lead assignment", () => {
  it("defaults to 'only if the contact has no owner yet' and checks the pipeline", async () => {
    await team("if_unowned");
    expect((await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!).toMatchObject({ assignLead: "if_unowned", leadPipelineId: null });
    await expect(team("if_unowned", "00000000-0000-4000-8000-000000000000")).rejects.toThrow("Choose one of this client's pipelines.");
  });

  it("a booking makes the member the new lead's owner and its open deal's owner, and they then see the lead, deal and conversations", async () => {
    await team("if_unowned", sales);
    const { contactId, deals } = await lead("priya@example.com", null, [
      { pipelineId: sales, ownerUserId: null },
      { pipelineId: other, ownerUserId: null },
    ]);
    const [conv] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId }).returning({ id: conversations.id });
    // Before the booking Asha sees none of it.
    expect(await sees(asha, contactId)).toBe(false);

    const { appointmentId } = await book(day(2, "10:00"), "priya@example.com");
    expect((await t.admin.select({ u: appointments.assignedUserId }).from(appointments).where(eq(appointments.id, appointmentId)))[0]!.u).toBe(asha);
    expect(await contactOwner(contactId)).toBe(asha);
    expect(await assignees(contactId)).toEqual([`${asha}:round_robin`]);
    expect(await dealOwner(deals[0]!)).toBe(asha); // the calendar's pipeline
    expect(await dealOwner(deals[1]!)).toBeNull(); // another pipeline is left alone
    expect(await lastNote(contactId)).toBe('Round robin: Asha Rao is now the contact\'s owner and the owner of 1 open deal (booked on "Free consultation").');

    // Asha (scope "assigned") now sees the contact, its deal in the pipeline, its conversation and the booking.
    expect(await sees(asha, contactId)).toBe(true);
    expect(await seesDeal(asha, sales, deals[0]!)).toBe(true);
    expect((await as(asha, (tx) => listConversations(tx, subAccountId))).some((c: { id: string }) => c.id === conv!.id)).toBe(true);
    expect((await as(asha, (tx) => listAppointments(tx, subAccountId, { calendarId, from: new Date(), to: new Date(Date.now() + 30 * 86_400_000) }))).some((a) => a.id === appointmentId)).toBe(true);
    // Ravi doesn't.
    expect(await sees(ravi, contactId)).toBe(false);
    expect(await seesDeal(ravi, sales, deals[0]!)).toBe(false);
    expect((await as(ravi, (tx) => listConversations(tx, subAccountId))).some((c: { id: string }) => c.id === conv!.id)).toBe(false);
  });

  it("keeps an existing owner (the member is added to the contact) unless set to always", async () => {
    await team("if_unowned");
    const kept = await lead("meena@example.com", ravi, [{ pipelineId: sales, ownerUserId: ravi }]);
    await book(day(2, "11:00"), "meena@example.com");
    expect(await contactOwner(kept.contactId)).toBe(ravi);
    expect(await dealOwner(kept.deals[0]!)).toBe(ravi);
    expect(await assignees(kept.contactId)).toEqual([`${asha}:round_robin`]);
    expect(await sees(asha, kept.contactId)).toBe(true);
    expect(await lastNote(kept.contactId)).toBe('Round robin: Asha Rao is now assigned to this contact (booked on "Free consultation"). The owner stays Ravi Kumar.');

    await team("always");
    const taken = await lead("arjun@example.com", ravi, [{ pipelineId: sales, ownerUserId: ravi }, { pipelineId: other, ownerUserId: null }]);
    await book(day(2, "12:00"), "arjun@example.com");
    expect(await contactOwner(taken.contactId)).toBe(asha);
    expect(await dealOwner(taken.deals[0]!)).toBe(asha); // no pipeline chosen: open deals on any pipeline
    expect(await dealOwner(taken.deals[1]!)).toBe(asha);
  });

  it("off: only the booking is the member's, so a rep with scope 'assigned' doesn't see the lead", async () => {
    await team("off");
    const { contactId, deals } = await lead("kiran@example.com", null, [{ pipelineId: sales, ownerUserId: null }]);
    const { appointmentId } = await book(day(2, "13:00"), "kiran@example.com");
    expect(await contactOwner(contactId)).toBeNull();
    expect(await dealOwner(deals[0]!)).toBeNull();
    expect(await assignees(contactId)).toEqual([]);
    expect(await lastNote(contactId)).toBeUndefined();
    expect((await as(asha, (tx) => listAppointments(tx, subAccountId, { calendarId, from: new Date(), to: new Date(Date.now() + 30 * 86_400_000) }))).some((a) => a.id === appointmentId)).toBe(true);
    expect(await sees(asha, contactId)).toBe(false);
  });

  it("a paid booking is assigned once its payment confirms", async () => {
    await team("if_unowned");
    const { contactId } = await lead("divya@example.com", null);
    const [appt] = await t.admin
      .insert(appointments)
      .values({ agencyId, subAccountId, calendarId, contactId, startsAt: day(3, "10:00"), endsAt: day(3, "10:30"), assignedUserId: ravi, status: "pending_payment", source: "booking page" })
      .returning({ id: appointments.id });
    expect(await contactOwner(contactId)).toBeNull();
    expect(await assignees(contactId)).toEqual([]);
    // What app.on_order_paid_booking does when the order is paid.
    await t.admin.update(appointments).set({ status: "booked" }).where(eq(appointments.id, appt!.id));
    expect(await contactOwner(contactId)).toBe(ravi);
    expect(await assignees(contactId)).toEqual([`${ravi}:round_robin`]);
  });

  it("a move to another member passes the lead on; a deal added after the booking gets the member", async () => {
    await team("if_unowned", sales);
    const { contactId, deals } = await lead("sana@example.com", null, [{ pipelineId: sales, ownerUserId: null }]);
    const { appointmentId } = await book(day(5, "12:00"), "sana@example.com");
    expect(await contactOwner(contactId)).toBe(asha);

    // Asha is busy at the new time, so Ravi takes the booking.
    await book(day(5, "16:00"), "blocker@example.com");
    const token = manageToken(appointmentId);
    const appt = (await server((tx) => getManagedAppointment(tx, token)))!;
    const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const members = teamMembers(cal, await visitor((tx) => getTeamBusy(tx, calendarId, new Date(), new Date(Date.now() + 10 * 86_400_000))));
    await server((tx) => rescheduleManagedAppointment(tx, token, day(5, "16:00").toISOString(), cal, [], appt, members));
    expect((await t.admin.select({ u: appointments.assignedUserId }).from(appointments).where(eq(appointments.id, appointmentId)))[0]!.u).toBe(ravi);
    expect(await contactOwner(contactId)).toBe(ravi);
    expect(await dealOwner(deals[0]!)).toBe(ravi);
    expect(await assignees(contactId)).toEqual([`${ravi}:round_robin`]);
    expect(await sees(asha, contactId)).toBe(false);
    expect(await sees(ravi, contactId)).toBe(true);

    // An automation's "Create deal" after the booking: on the calendar's pipeline it goes to Ravi, elsewhere it's left.
    const [onSales] = await t.admin
      .insert(opportunities)
      .values({ agencyId, subAccountId, pipelineId: sales, stageId: await stageOf(sales), contactId, title: "New deal" })
      .returning({ id: opportunities.id, owner: opportunities.ownerUserId });
    const [onOther] = await t.admin
      .insert(opportunities)
      .values({ agencyId, subAccountId, pipelineId: other, stageId: await stageOf(other), contactId, title: "Renewal" })
      .returning({ id: opportunities.id, owner: opportunities.ownerUserId });
    expect(onSales!.owner).toBe(ravi);
    expect(onOther!.owner).toBeNull();
    expect(await seesDeal(ravi, sales, onSales!.id)).toBe(true);
  });
});
