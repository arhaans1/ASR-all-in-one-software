import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCalendar,
  createContact,
  createOpportunity,
  createPipeline,
  createSubAccount,
  customReportFromParams,
  customReportParams,
  customReportSchema,
  customReportTable,
  deleteCustomReport,
  describeReport,
  getCustomReport,
  listCustomReports,
  listStages,
  periodLabel,
  runCustomReport,
  saveCustomReport,
  setReportPinned,
  dashboardReports,
  getPreferences,
  pinnedReportIds,
} from "../src";

let t: TestDb;
let owner: string;
let reporter: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let pipelineId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  reporter = await t.createUser("reporter@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  // Reporting only: can open reports but not contacts, deals, calendars or payments.
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: reporter, role: "user", modules: ["reporting"] });
  const scope = { agencyId, subAccountId, userId: owner };

  const asha = await as(owner, (tx) => createContact(tx, scope, { firstName: "Asha", source: "Instagram", tags: ["vip", "implant"] }));
  await as(owner, (tx) => createContact(tx, scope, { firstName: "Ravi", source: "Instagram", tags: ["vip"] }));
  await as(owner, (tx) => createContact(tx, scope, { firstName: "Meera", source: "Google" }));
  // Added 2 days ago, and one 100 days ago (outside 30 and 90 days).
  await t.admin.execute(sql`update contacts set created_at = now() - interval '2 days' where first_name = 'Meera'`);
  await as(owner, (tx) => createContact(tx, scope, { firstName: "Old" }));
  await t.admin.execute(sql`update contacts set created_at = now() - interval '100 days' where first_name = 'Old'`);

  pipelineId = await as(owner, (tx) => createPipeline(tx, scope, { name: "Leads", stages: ["New", "Consult"], allowDuplicateDeals: true }));
  const [s1, s2] = await as(owner, (tx) => listStages(tx, subAccountId, pipelineId));
  await as(owner, (tx) => createOpportunity(tx, scope, { pipelineId, stageId: s1!.id, contactId: asha.id, title: "Implant", value: 50000 }));
  const won = await as(owner, (tx) => createOpportunity(tx, scope, { pipelineId, stageId: s2!.id, contactId: asha.id, title: "Braces", value: 30000 }, undefined, { allowDuplicate: true }));
  await t.admin.execute(sql`update opportunities set status = 'won' where id = ${won.id}`);

  const cal = await as(owner, (tx) => createCalendar(tx, scope, "Consult"));
  for (const [status, hoursAgo] of [["completed", 30], ["no_show", 50], ["booked", 5]] as const) {
    const starts = new Date(Date.now() - hoursAgo * 3_600_000);
    await t.admin.execute(sql`insert into appointments (agency_id, sub_account_id, calendar_id, starts_at, ends_at, status)
      values (${agencyId}, ${subAccountId}, ${cal}, ${starts.toISOString()}, ${new Date(starts.getTime() + 1_800_000).toISOString()}, ${status})`);
  }

  // Payments: ₹1,500 paid, ₹6,000 paid with ₹1,000 refunded, one pending (not counted).
  for (const [name, amount, status, refunded] of [["Cleaning", 150000, "paid", 0], ["Whitening", 600000, "paid", 100000], ["Cleaning", 150000, "pending", 0]] as const) {
    await t.admin.execute(sql`insert into orders (id, provider_ref, agency_id, sub_account_id, product_name, amount, currency, provider, status, paid_at, refunded_amount, customer)
      values (gen_random_uuid(), 'order_' || gen_random_uuid(), ${agencyId}, ${subAccountId}, ${name}, ${amount}, 'INR', 'razorpay', ${status}, ${status === "paid" ? sql`now() - interval '1 day'` : null}, ${refunded}, '{}'::jsonb)`);
  }
});

afterAll(async () => {
  await t?.cleanup();
});

describe("custom reports", () => {
  it("checks what a report can be", () => {
    expect(customReportSchema.parse({ source: "contacts" })).toMatchObject({ measure: "count", groupBy: "day", chart: "bar", days: 30, filters: {} });
    expect(() => customReportSchema.parse({ source: "contacts", measure: "value" })).toThrow(/no value to add up/);
    expect(() => customReportSchema.parse({ source: "contacts", groupBy: "stage" })).toThrow(/can't be grouped by stage/);
    expect(() => customReportSchema.parse({ source: "contacts", filters: { pipelineId: "00000000-0000-4000-8000-000000000001" } })).toThrow(/doesn't apply/);
    expect(() => customReportSchema.parse({ source: "deals", days: 14 })).toThrow();
    expect(describeReport(customReportSchema.parse({ source: "deals", measure: "value", groupBy: "stage", filters: { dealStatus: "won" } }))).toBe("Deal value by stage, last 30 days (won)");
    expect(periodLabel("2026-12-07", "day")).toBe("7 Dec");
    expect(periodLabel("2026-12-07", "week")).toBe("Week of 7 Dec");
    expect(periodLabel("2026-12-01", "month")).toBe("Dec 2026");
    // The builder: switching the source keeps what still fits and resets the rest.
    const deals = customReportFromParams({ source: "deals", measure: "value", groupBy: "stage", chart: "table", days: "90", dealStatus: "won", tag: "vip", pipelineId: "bad" });
    expect(deals).toEqual({ source: "deals", measure: "value", groupBy: "stage", chart: "table", days: 90, filters: { dealStatus: "won" } });
    expect(customReportFromParams({ ...customReportParams(deals), source: "contacts" })).toEqual({ source: "contacts", measure: "count", groupBy: "day", chart: "table", days: 90, filters: {} });
    expect(customReportFromParams({})).toMatchObject({ source: "contacts", groupBy: "day", days: 30 });
  });

  it("counts contacts by source, tag and day in the range", async () => {
    const bySource = await as(owner, (tx) => runCustomReport(tx, subAccountId, { source: "contacts", groupBy: "source" }));
    expect(bySource.rows).toEqual([
      { key: "Instagram", label: "Instagram", value: 2 },
      { key: "Google", label: "Google", value: 1 },
    ]);
    expect(bySource.total).toBe(3);
    const byTag = await as(owner, (tx) => runCustomReport(tx, subAccountId, { source: "contacts", groupBy: "tag", days: 365 }));
    expect(byTag.rows.map((r) => [r.label, r.value])).toEqual([["No tags", 2], ["vip", 2], ["implant", 1]]); // most first, then by name
    expect(byTag.total).toBe(4); // each contact once
    const vip = await as(owner, (tx) => runCustomReport(tx, subAccountId, { source: "contacts", groupBy: "none", filters: { tag: "vip" } }));
    expect(vip.total).toBe(2);
    const daily = await as(owner, (tx) => runCustomReport(tx, subAccountId, { source: "contacts", groupBy: "day", days: 7 }));
    expect(daily.rows).toHaveLength(7);
    expect(daily.rows.reduce((s, r) => s + r.value, 0)).toBe(3);
    expect(daily.rows.at(-1)!.value).toBe(2); // Asha and Ravi today
  });

  it("adds up deal value (in paise) by stage and counts won deals by when they were won", async () => {
    const byStage = await as(owner, (tx) => runCustomReport(tx, subAccountId, { source: "deals", measure: "value", groupBy: "stage", chart: "table" }));
    expect(byStage.money).toBe(true);
    expect(byStage.rows.map((r) => [r.label, r.value])).toEqual([["Leads › New", 5_000_000], ["Leads › Consult", 3_000_000]]);
    const won = await as(owner, (tx) => runCustomReport(tx, subAccountId, { source: "deals", groupBy: "status", filters: { dealStatus: "won", pipelineId } }));
    expect(won.rows).toEqual([{ key: "won", label: "Won", value: 1 }]);
    expect(customReportTable(byStage)).toEqual([["Stage", "Value (₹)"], ["Leads › New", 50000], ["Leads › Consult", 30000], ["Total", 80000]]);
  });

  it("groups appointments by status and payments by product, net of refunds", async () => {
    const appts = await as(owner, (tx) => runCustomReport(tx, subAccountId, { source: "appointments", groupBy: "status", days: 7 }));
    expect(appts.rows.map((r) => r.label).sort()).toEqual(["Booked", "Completed", "No-Show"]);
    const noShows = await as(owner, (tx) => runCustomReport(tx, subAccountId, { source: "appointments", groupBy: "none", filters: { appointmentStatus: "no_show" } }));
    expect(noShows.total).toBe(1);
    const pay = await as(owner, (tx) => runCustomReport(tx, subAccountId, { source: "payments", measure: "value", groupBy: "product" }));
    expect(pay.rows.map((r) => [r.label, r.value])).toEqual([["Whitening", 500000], ["Cleaning", 150000]]);
    expect(pay.total).toBe(650000);
  });

  it("counts only what the viewer can see, and saves reports for the account (RLS)", async () => {
    // Reporting only: no Contacts, Opportunities or Payments module, so nothing to count.
    expect((await as(reporter, (tx) => runCustomReport(tx, subAccountId, { source: "contacts", groupBy: "none" }))).total).toBe(0);
    expect((await as(reporter, (tx) => runCustomReport(tx, subAccountId, { source: "payments", measure: "value", groupBy: "none" }))).total).toBe(0);

    const def = { source: "deals" as const, measure: "value" as const, groupBy: "stage" as const };
    const mine = await as(reporter, (tx) => saveCustomReport(tx, { agencyId, subAccountId, userId: reporter }, { name: "Pipeline value", definition: def }));
    const theirs = await as(owner, (tx) => saveCustomReport(tx, { agencyId, subAccountId, userId: owner }, { name: "Leads by source", definition: { source: "contacts", groupBy: "source" } }));
    expect((await as(reporter, (tx) => listCustomReports(tx, subAccountId))).map((r) => r.name)).toEqual(["Leads by source", "Pipeline value"]);
    expect(await as(outsider, (tx) => listCustomReports(tx, subAccountId))).toEqual([]);
    await expect(as(outsider, (tx) => saveCustomReport(tx, { agencyId, subAccountId, userId: outsider }, { name: "X", definition: def }))).rejects.toThrow(/need Reporting/);

    // The reporter changes their own; not the owner's. The owner (admin) changes either.
    await as(reporter, (tx) => saveCustomReport(tx, { agencyId, subAccountId, userId: reporter }, { id: mine, name: "Pipeline value (won)", definition: { ...def, filters: { dealStatus: "won" } } }));
    expect((await as(owner, (tx) => getCustomReport(tx, subAccountId, mine)))!.definition.filters).toEqual({ dealStatus: "won" });
    await expect(as(reporter, (tx) => saveCustomReport(tx, { agencyId, subAccountId, userId: reporter }, { id: theirs, name: "Mine now", definition: def }))).rejects.toThrow(/Only the person/);
    await expect(as(reporter, (tx) => deleteCustomReport(tx, subAccountId, theirs))).rejects.toThrow(/Only the person/);
    await as(owner, (tx) => deleteCustomReport(tx, subAccountId, mine));
    expect((await as(owner, (tx) => listCustomReports(tx, subAccountId))).map((r) => r.id)).toEqual([theirs]);
    expect(await as(owner, (tx) => getCustomReport(tx, subAccountId, "nope"))).toBeNull();
  });
});

describe("custom reports on the dashboard", () => {
  it("pins and unpins a report on the person's own dashboard, only for reports they can open here", async () => {
    const a = await as(owner, (tx) => saveCustomReport(tx, { agencyId, subAccountId, userId: owner }, { name: "Pinned A", definition: { source: "contacts", groupBy: "none" } }));
    const b = await as(owner, (tx) => saveCustomReport(tx, { agencyId, subAccountId, userId: owner }, { name: "Pinned B", definition: { source: "contacts", groupBy: "source" } }));
    await as(owner, (tx) => setReportPinned(tx, subAccountId, owner, b, true));
    await as(owner, (tx) => setReportPinned(tx, subAccountId, owner, a, true));
    await as(owner, (tx) => setReportPinned(tx, subAccountId, owner, b, true)); // again: moves to the end
    const prefs = await as(owner, (tx) => getPreferences(tx, owner));
    expect(pinnedReportIds(prefs)).toEqual([a, b]);
    expect((await as(owner, (tx) => dashboardReports(tx, subAccountId, prefs))).map((r) => r.name)).toEqual(["Pinned A", "Pinned B"]);
    // Pins are the person's own; someone without Reporting here sees none of them.
    expect(await as(outsider, (tx) => dashboardReports(tx, subAccountId, prefs))).toEqual([]);
    await expect(as(outsider, (tx) => setReportPinned(tx, subAccountId, outsider, a, true))).rejects.toThrow("That report no longer exists.");
    // A deleted report drops off; unpinning removes it from the list.
    await as(owner, (tx) => deleteCustomReport(tx, subAccountId, b));
    expect((await as(owner, (tx) => dashboardReports(tx, subAccountId, prefs))).map((r) => r.name)).toEqual(["Pinned A"]);
    await as(owner, (tx) => setReportPinned(tx, subAccountId, owner, a, false));
    expect(pinnedReportIds(await as(owner, (tx) => getPreferences(tx, owner)))).toEqual([b]);
  });
});
