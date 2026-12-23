import { randomUUID } from "node:crypto";
import { formSubmissions, forms, orders, products, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  appointmentReport,
  attributionReport,
  clientReport,
  conversationReport,
  createAgency,
  createContact,
  createOpportunity,
  createSubAccount,
  dateFilterSql,
  DATE_PRESETS,
  emailReport,
  engagementAnalytics,
  exportOpportunities,
  formStats,
  funnelSales,
  funnelStats,
  getBoard,
  listAuditLog,
  listContacts,
  listFunnelsOverview,
  listPipelineSummaries,
  pipelineReport,
  presetDays,
  resolveDateRange,
  reviewStats,
  runCustomReport,
  socialInsightsOverview,
  teamReport,
  todayIn,
  upgradeFunnelAnalytics,
  websiteStats,
  type DayPreset,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
let pipelineId: string;
let formId: string;
const LA = "America/Los_Angeles";
const nil = "00000000-0000-4000-8000-000000000000";
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  const scope = { agencyId, subAccountId: sub, userId: owner };
  const [p] = await as((tx) => listPipelineSummaries(tx, sub));
  pipelineId = p!.id;
  const [stage] = await as((tx) => getBoard(tx, sub, pipelineId));
  const [product] = await t.admin.insert(products).values({ agencyId, subAccountId: sub, name: "Session", amount: 100 }).returning();
  const [form] = await t.admin.insert(forms).values({ agencyId, subAccountId: sub, name: "Lead form", status: "active" }).returning();
  formId = form!.id;
  // One of each around the edges of 10 and 11 November 2026 in India: 10 Nov is 9 Nov 18:30 to 10 Nov 18:30 UTC.
  const times = { Before: "2026-11-09T18:29:59Z", First: "2026-11-09T18:30:00Z", Last: "2026-11-11T18:29:59Z", After: "2026-11-11T18:30:00Z" };
  for (const [name, at] of Object.entries(times)) {
    const c = await as((tx) => createContact(tx, scope, { firstName: name }));
    await t.admin.execute(sql`update contacts set created_at = ${at} where id = ${c.id}`);
    const o = await as((tx) => createOpportunity(tx, scope, { pipelineId, stageId: stage!.id, contactId: c.id, title: `${name} deal`, value: 10 }));
    await t.admin.execute(sql`update opportunities set created_at = ${at} where id = ${o.id}`);
    await t.admin.insert(orders).values({ id: randomUUID(), agencyId, subAccountId: sub, productId: product!.id, productName: "Session", contactId: c.id, amount: 100, currency: "INR", provider: "razorpay", providerRef: name, status: "paid", paidAt: new Date(at) });
    await t.admin.insert(formSubmissions).values({ agencyId, subAccountId: sub, formId, contactId: c.id, answers: [], createdAt: new Date(at) });
  }
});
afterAll(async () => {
  await t?.cleanup();
});

describe("date presets in SQL", () => {
  it("are the same days as the resolver's, in India and elsewhere", async () => {
    const instants = ["2026-12-22T18:29:59Z", "2026-12-22T18:30:00Z", "2026-12-27T20:00:00Z", "2027-01-01T06:00:00Z", "2026-03-31T19:00:00Z", "2028-03-01T07:59:00Z", "2026-03-08T10:30:00Z"];
    const presets = (Object.keys(DATE_PRESETS) as (keyof typeof DATE_PRESETS)[]).filter((p): p is DayPreset => p !== "all");
    for (const tz of ["Asia/Kolkata", LA]) {
      await t.admin.execute(sql`update sub_accounts set timezone = ${tz} where id = ${sub}`);
      for (const at of instants) {
        const parts = presets.map((p) => ({ p, w: dateFilterSql(sub, { range: p }, sql`${at}::timestamptz`) }));
        const rows = await t.admin.execute<{ p: string; a: string; b: string; since: string; until: string }>(
          sql.join(parts.map(({ p, w }) => sql`select ${p}::text as p, (${w.firstDay!})::text as a, (${w.lastDay!})::text as b, extract(epoch from ${w.since!})::text as since, extract(epoch from ${w.until!})::text as until`), sql` union all `),
        );
        for (const r of rows) {
          const now = new Date(at);
          const js = resolveDateRange({ range: r.p }, { tz, now });
          expect({ first: r.a, last: r.b }, `${r.p} ${at} ${tz}`).toEqual({ first: js.fromDay, last: js.toDay });
          expect([Number(r.since) * 1000, Number(r.until) * 1000], `${r.p} ${at} ${tz}`).toEqual([js.from.getTime(), js.to.getTime()]);
          expect(presetDays(r.p as DayPreset, todayIn(tz, now))).toEqual({ fromDay: r.a, toDay: r.b });
        }
      }
    }
    await t.admin.execute(sql`update sub_accounts set timezone = 'Asia/Kolkata' where id = ${sub}`);
  });
});

describe("a first and last day", () => {
  const range = { fromDay: "2026-11-10", toDay: "2026-11-11" };
  const dates = { range: "custom", from: range.fromDay, to: range.toDay };

  it("counts both days whole and nothing after them, in every report", async () => {
    const r = await as((tx) => clientReport(tx, sub, range));
    expect(r).toMatchObject({ days: 2, kpis: { newContacts: 2, ordersPaid: 2, formSubmissions: 2 }, previous: { newContacts: 1, ordersPaid: 1 } });
    expect(r.leadsByDay).toEqual([{ day: "2026-11-10", value: 1 }, { day: "2026-11-11", value: 1 }]);
    expect((await as((tx) => attributionReport(tx, sub, range))).totals).toMatchObject({ leads: 2, sales: 2 });
    const f = await as((tx) => formStats(tx, sub, formId, range));
    expect(f.submissions).toBe(2);
    expect(f.byDay.map((d) => d.day)).toEqual(["2026-11-10", "2026-11-11"]);
    const c = await as((tx) => runCustomReport(tx, sub, { source: "contacts", groupBy: "day", range: "custom", from: range.fromDay, to: range.toDay }));
    expect(c.rows.map((x) => [x.key, x.value])).toEqual([["2026-11-10", 1], ["2026-11-11", 1]]);
  });

  it("runs in the reports with nothing to count", async () => {
    const scope = { agencyId, subAccountId: sub };
    await as(async (tx) => {
      expect((await appointmentReport(tx, sub, range)).days).toBe(2);
      expect((await conversationReport(tx, sub, range)).totals.received).toBe(0);
      expect((await emailReport(tx, sub, range)).byDay).toHaveLength(2);
      expect((await teamReport(tx, scope, range)).days).toBe(2);
      expect((await pipelineReport(tx, sub, range, pipelineId)).days).toBe(2);
      expect((await funnelStats(tx, sub, nil, range)).steps).toEqual([]);
      expect((await funnelSales(tx, sub, nil, range)).orders).toEqual([]);
      expect(await listFunnelsOverview(tx, sub, { range })).toEqual([]);
      expect((await websiteStats(tx, sub, nil, range)).views).toBe(0);
      expect((await reviewStats(tx, sub, range)).sent).toBe(0);
      expect((await socialInsightsOverview(tx, sub, range)).days).toBe(2);
      expect(await engagementAnalytics(tx, sub, { range })).toMatchObject({ days: 2, since: "2026-11-10" });
      expect((await upgradeFunnelAnalytics(tx, sub, { range })).days).toBe(2);
    });
  });

  it("filters deals, contacts and the activity log", async () => {
    const titles = (await as((tx) => getBoard(tx, sub, pipelineId, "open", dates))).flatMap((s) => s.opportunities.map((o) => o.title));
    expect(titles.sort()).toEqual(["First deal", "Last deal"]);
    expect((await as((tx) => exportOpportunities(tx, sub, { added: dates }))).map((d) => d.title).sort()).toEqual(["First deal", "Last deal"]);
    expect((await as((tx) => getBoard(tx, sub, pipelineId))).flatMap((s) => s.opportunities)).toHaveLength(4);
    const names = async (f: Parameters<typeof listContacts>[2]) => (await as((tx) => listContacts(tx, sub, f))).rows.map((c) => c.firstName).sort();
    expect(await names({ createdFrom: "2026-11-10", createdTo: "2026-11-11" })).toEqual(["First", "Last"]);
    await t.admin.execute(sql`update contacts set created_at = now() where first_name = 'After'`);
    expect(await names({ createdPreset: "today" })).toEqual(["After"]);
    expect(await names({ createdPreset: "yesterday" })).toEqual([]);
    const day = (await as((tx) => listAuditLog(tx, { agencyId, subAccountId: sub }, { from: new Date(Date.now() - 3_600_000) }))).length;
    expect(day).toBeGreaterThan(0);
    expect(await as((tx) => listAuditLog(tx, { agencyId, subAccountId: sub }, { to: new Date("2026-01-01T00:00:00Z") }))).toEqual([]);
  });
});
