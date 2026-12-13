import { conversations, memberships, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCalendar,
  createContact,
  createOpportunity,
  createPipeline,
  createSubAccount,
  createTask,
  dashboardAppointments,
  dashboardConversations,
  dashboardDeals,
  dashboardLeads,
  dashboardSlots,
  dashboardTasks,
  getPreferences,
  layoutFromSlots,
  listStages,
  savePreferences,
  setOpportunityStatus,
} from "../src";

let t: TestDb;
let owner: string;
let sam: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let asha: string;
let bala: string;
let calendarId: string;
const HOUR = 3_600_000;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });

async function appt(hoursFromNow: number, status: string, contactId: string | null) {
  const starts = new Date(Date.now() + hoursFromNow * HOUR);
  await t.admin.execute(sql`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, status, source)
    values (${agencyId}, ${subAccountId}, ${calendarId}, ${contactId}, ${starts.toISOString()}, ${new Date(starts.getTime() + 30 * 60_000).toISOString()}, ${status}, 'team')`);
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  sam = await t.createUser("sam@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other clinic" }));
  await t.admin.insert(subAccountMembers).values([{ subAccountId, agencyId, userId: sam, role: "user", modules: ["contacts", "opportunities"] }]);
  // Sam sees only the contacts given to him.
  await t.admin.update(memberships).set({ dataScope: "assigned" }).where(and(eq(memberships.userId, sam), eq(memberships.subAccountId, subAccountId)));

  asha = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", lastName: "Rao", email: "asha@example.com", source: "Facebook ad" }))).id;
  bala = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Bala", email: "bala@example.com", ownerUserId: sam } as never))).id;
  await as(owner, (tx) => createContact(tx, { agencyId, subAccountId: otherSub, userId: owner }, { firstName: "Elsewhere" }));
  await t.admin.execute(sql`update contacts set owner_user_id = ${sam} where id = ${bala}`);
  // An old contact, not added today.
  const old = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Chitra" }))).id;
  await t.admin.execute(sql`update contacts set created_at = now() - interval '3 days' where id = ${old}`);

  calendarId = await as(owner, (tx) => createCalendar(tx, scope(), "Consult"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("dashboard layout", () => {
  it("lists the widgets the person's modules allow, in their saved order, with new ones last", () => {
    const all = ["reporting", "contacts", "calendars", "conversations", "opportunities"];
    expect(dashboardSlots(undefined, all).map((s) => [s.key, s.shown])).toEqual([
      ["numbers", true],
      ["tasks", true],
      ["appointments", true],
      ["conversations", true],
      ["deals", true],
      ["leads", true],
    ]);
    const saved = { order: ["deals", "tasks"], hidden: ["tasks"] };
    expect(dashboardSlots(saved, all).map((s) => `${s.key}${s.shown ? "" : " (hidden)"}`)).toEqual(["deals", "tasks (hidden)", "numbers", "appointments", "conversations", "leads"]);
    // Only contacts: tasks and newest contacts. A broken saved layout is ignored.
    expect(dashboardSlots({ order: ["nope"] }, ["contacts"]).map((s) => s.key)).toEqual(["tasks", "leads"]);
  });

  it("saves the editor's list as order and hidden widgets, dropping unknown keys", async () => {
    const layout = layoutFromSlots([
      { key: "leads", shown: true },
      { key: "bogus", shown: false },
      { key: "tasks", shown: false },
    ]);
    expect(layout).toEqual({ order: ["leads", "tasks"], hidden: ["tasks"] });
    await as(owner, (tx) => savePreferences(tx, owner, { theme: "dark" }));
    await as(owner, (tx) => savePreferences(tx, owner, { dashboard: layout }));
    const prefs = await as(owner, (tx) => getPreferences(tx, owner));
    expect(prefs).toMatchObject({ theme: "dark", dashboard: layout });
    await expect(as(owner, (tx) => savePreferences(tx, owner, { dashboard: { order: ["bogus"], hidden: [] } as never }))).rejects.toThrow();
  });
});

describe("dashboard widgets", () => {
  it("shows the person's own open tasks, the next five, with overdue and due-today counts", async () => {
    await as(owner, (tx) => createTask(tx, scope(), asha, { title: "Call Asha back", dueAt: new Date(Date.now() - HOUR).toISOString(), assignedUserId: owner }));
    await as(owner, (tx) => createTask(tx, scope(), asha, { title: "Send the quote", dueAt: new Date(Date.now() + 48 * HOUR).toISOString(), assignedUserId: owner }));
    await as(owner, (tx) => createTask(tx, scope(), bala, { title: "Sam's follow-up", assignedUserId: sam }));
    // Unassigned tasks aren't anyone's.
    await as(owner, (tx) => createTask(tx, scope(), asha, { title: "Nobody's task" }));
    const mine = await as(owner, (tx) => dashboardTasks(tx, subAccountId, owner));
    expect(mine.counts).toMatchObject({ open: 2, overdue: 1 });
    expect(mine.next.map((x) => x.title)).toEqual(["Call Asha back", "Send the quote"]);
    const his = await as(sam, (tx) => dashboardTasks(tx, subAccountId, sam));
    expect(his.next.map((x) => x.title)).toEqual(["Sam's follow-up"]);
    expect(his.counts.open).toBe(1);
  });

  it("lists the next seven days' appointments, leaving out cancelled, unpaid and later ones", async () => {
    await appt(2, "booked", asha);
    await appt(26, "booked", bala);
    await appt(5, "cancelled", asha);
    await appt(6, "pending_payment", asha);
    await appt(24 * 9, "booked", asha);
    await appt(-3, "completed", asha);
    const r = await as(owner, (tx) => dashboardAppointments(tx, subAccountId));
    expect(r.total).toBe(2);
    expect(r.next.map((a) => [a.contactName, a.calendarName])).toEqual([
      ["Asha Rao", "Consult"],
      ["Bala", "Consult"],
    ]);
    // No calendars access: row-level security hides them.
    expect((await as(sam, (tx) => dashboardAppointments(tx, subAccountId))).total).toBe(0);
  });

  it("counts unread conversations and lists the latest", async () => {
    await t.admin.insert(conversations).values([
      { agencyId, subAccountId, contactId: asha, unreadCount: 2, lastMessageAt: new Date(Date.now() - HOUR), lastMessagePreview: "Is Saturday open?" },
      { agencyId, subAccountId, contactId: bala, unreadCount: 0, lastMessageAt: new Date() },
    ] as never);
    const r = await as(owner, (tx) => dashboardConversations(tx, subAccountId));
    expect(r.total).toBe(1);
    expect(r.latest[0]).toMatchObject({ contactName: "Asha Rao", unreadCount: 2, preview: "Is Saturday open?" });
    expect((await as(sam, (tx) => dashboardConversations(tx, subAccountId))).total).toBe(0);
  });

  it("sums open deals per pipeline and the deals won this month", async () => {
    const sales = await as(owner, (tx) => createPipeline(tx, { agencyId, subAccountId }, { name: "Sales", allowDuplicateDeals: true }));
    const implants = await as(owner, (tx) => createPipeline(tx, { agencyId, subAccountId }, { name: "Implants", allowDuplicateDeals: true }));
    const [s1] = await as(owner, (tx) => listStages(tx, subAccountId, sales));
    const [i1] = await as(owner, (tx) => listStages(tx, subAccountId, implants));
    const deal = (pipelineId: string, stageId: string, contactId: string, title: string, value: number) =>
      as(owner, (tx) => createOpportunity(tx, scope(), { pipelineId, stageId, contactId, title, value }, undefined, { allowDuplicate: true }));
    await deal(sales, s1!.id, asha, "Cleaning", 2000);
    await deal(implants, i1!.id, asha, "Implant", 45000);
    await deal(implants, i1!.id, bala, "Second implant", 40000);
    const won = await deal(sales, s1!.id, bala, "Braces", 30000);
    const lost = await deal(sales, s1!.id, asha, "Whitening", 5000);
    await as(owner, (tx) => setOpportunityStatus(tx, subAccountId, (won as { id: string }).id, "won"));
    await as(owner, (tx) => setOpportunityStatus(tx, subAccountId, (lost as { id: string }).id, "lost", "Too costly"));
    const r = await as(owner, (tx) => dashboardDeals(tx, subAccountId));
    expect(r).toMatchObject({ open: 3, openValue: 87000, wonThisMonth: 1, wonValueThisMonth: 30000 });
    expect(r.pipelines.map((p) => [p.name, p.deals, p.value])).toEqual([
      ["Implants", 2, 85000],
      ["Sales", 1, 2000],
    ]);
    // Sam sees only deals on his contacts.
    const his = await as(sam, (tx) => dashboardDeals(tx, subAccountId));
    expect(his).toMatchObject({ open: 1, openValue: 40000, wonThisMonth: 1 });
  });

  it("lists the newest contacts in the account and counts today's, within the person's scope", async () => {
    const r = await as(owner, (tx) => dashboardLeads(tx, subAccountId));
    expect(r.today).toBe(2);
    expect(r.latest.map((l) => l.name)).toEqual(["Bala", "Asha Rao", "Chitra"]);
    expect(r.latest.find((l) => l.name === "Asha Rao")?.source).toBe("Facebook ad");
    const his = await as(sam, (tx) => dashboardLeads(tx, subAccountId));
    expect(his.latest.map((l) => l.name)).toEqual(["Bala"]);
    // Someone outside the account sees nothing.
    const out = await as(outsider, (tx) => dashboardLeads(tx, subAccountId));
    expect(out).toEqual({ today: 0, latest: [] });
    expect((await as(outsider, (tx) => dashboardDeals(tx, subAccountId))).open).toBe(0);
  });
});
