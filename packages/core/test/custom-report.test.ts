import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCalendar,
  createOpportunity,
  createPipeline,
  createSubAccount,
  CUSTOM_REPORT_MAX_ROWS,
  customReportFoldOther,
  customReportInput,
  customReportOptions,
  customReportQuery,
  customReportShare,
  customReportSources,
  customReportSourcesFor,
  customReportTable,
  listStages,
  parseCustomReport,
  runCustomReport,
  type CustomReportInput,
} from "../src";

let t: TestDb;
let owner: string;
let staff: string;
let outsider: string;
let agencyId: string;
let subA: string;
let subB: string;
let subC: string;
let c1: string;
let c3: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = (userId: string, sub: string, input: Partial<CustomReportInput>) =>
  as(userId, (tx) => runCustomReport(tx, sub, { source: "contacts", measure: "count", by: "day", days: 30, ...input }));
const ymd = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const DAY = 86_400_000;

async function contact(sub: string, daysAgo: number, opts: { source?: string; tags?: string[]; owner?: string } = {}): Promise<string> {
  const [row] = (await t.admin.execute(sql`insert into contacts (agency_id, sub_account_id, first_name, source, tags, owner_user_id, created_at)
    values (${agencyId}, ${sub}, 'Lead', ${opts.source ?? null}, ${`{${(opts.tags ?? []).join(",")}}`}::text[], ${opts.owner ?? null},
      now() - make_interval(hours => ${daysAgo * 24}))
    returning id`)) as unknown as { id: string }[];
  return row!.id;
}

let orderSeq = 0;
async function order(opts: { product: string; amount: number; status?: string; daysAgo?: number; coupon?: string; provider?: string; refunded?: number; contactId?: string }) {
  orderSeq++;
  const id = `6f1d1b8e-4444-4c4c-9a9a-${String(orderSeq).padStart(12, "0")}`;
  const status = opts.status ?? "paid";
  await t.admin.execute(sql`insert into orders (id, agency_id, sub_account_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at, coupon_code, refunded_amount)
    values (${id}, ${agencyId}, ${subA}, ${opts.product}, ${opts.contactId ?? null}, ${opts.amount}, 'INR', ${opts.provider ?? "razorpay"}, ${`ref-${orderSeq}`}, ${status},
      ${status === "paid" ? sql`now() - make_interval(hours => ${(opts.daysAgo ?? 1) * 24})` : null}, ${opts.coupon ?? null}, ${opts.refunded ?? 0})`);
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  subB = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic B" }));
  subC = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic C" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId: subA, agencyId, userId: staff, role: "user", modules: ["contacts", "reporting"] },
    // Every module, but in another account.
    { subAccountId: subB, agencyId, userId: outsider, role: "admin", modules: [] },
  ]);

  // Contacts: three in the last 30 days (two from Facebook), one older.
  c1 = await contact(subA, 1, { source: "Facebook", tags: ["vip", "hot"], owner });
  await contact(subA, 2, { source: "Facebook", tags: ["vip"] });
  c3 = await contact(subA, 2, { source: " " });
  await contact(subA, 40, { source: "Google", tags: ["vip"] });
  await contact(subB, 1, { source: "Facebook" });

  // Deals: ₹1,000 won and ₹2,500 lost for c1 (tagged vip), ₹500 open for c3.
  const pipelineId = await as(owner, (tx) => createPipeline(tx, { agencyId, subAccountId: subA }, { name: "Sales", stages: ["New", "Proposal"] }));
  const [s1, s2] = await as(owner, (tx) => listStages(tx, subA, pipelineId));
  const deal = (title: string, contactId: string, stageId: string, value: number) =>
    as(owner, (tx) => createOpportunity(tx, { agencyId, subAccountId: subA, userId: owner }, { pipelineId, stageId, contactId, title, value }));
  const won = await deal("Won deal", c1, s2!.id, 1000);
  const lost = await deal("Lost deal", c1, s1!.id, 2500);
  await deal("Open deal", c3, s1!.id, 500);
  await t.admin.execute(sql`update opportunities set status = 'won' where id = ${won.id}`);
  await t.admin.execute(sql`update opportunities set status = 'lost', lost_reason = 'Too expensive' where id = ${lost.id}`);

  // Sales: ₹4,999 (₹1,000 refunded) with a coupon for c1, ₹1,000 on Stripe; a pending one and an old one aren't counted.
  await order({ product: "Session", amount: 499900, coupon: "save10", refunded: 100000, contactId: c1 });
  await order({ product: "Book", amount: 100000, provider: "stripe", daysAgo: 2 });
  await order({ product: "Session", amount: 499900, status: "pending" });
  await order({ product: "Session", amount: 499900, daysAgo: 45 });

  // Appointments: one showed, one cancelled; an unpaid hold and one next week aren't counted.
  const cal = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId: subA, userId: owner }, "Consult"));
  let slot = 0;
  const appt = async (status: string, hoursFromNow: number) => {
    slot++;
    const starts = new Date(Date.now() + hoursFromNow * 3_600_000 + slot * 60_000);
    await t.admin.execute(sql`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, status, assigned_user_id)
      values (${agencyId}, ${subA}, ${cal}, ${c1}, ${starts.toISOString()}, ${new Date(starts.getTime() + 30_000).toISOString()}, ${status}, ${status === "completed" ? owner : null})`);
  };
  await appt("completed", -24);
  await appt("cancelled", -48);
  await appt("pending_payment", -5);
  await appt("booked", 24 * 7);

  // Form submissions: two on "Contact us", one on "Quiz".
  const [f1] = (await t.admin.execute(sql`insert into forms (agency_id, sub_account_id, name) values (${agencyId}, ${subA}, 'Contact us') returning id`)) as unknown as { id: string }[];
  const [f2] = (await t.admin.execute(sql`insert into forms (agency_id, sub_account_id, name) values (${agencyId}, ${subA}, 'Quiz') returning id`)) as unknown as { id: string }[];
  await t.admin.execute(sql`insert into form_submissions (agency_id, sub_account_id, form_id, contact_id, created_at) values
    (${agencyId}, ${subA}, ${f1!.id}, ${c1}, now() - interval '1 day'), (${agencyId}, ${subA}, ${f1!.id}, ${c3}, now() - interval '3 days'),
    (${agencyId}, ${subA}, ${f2!.id}, null, now() - interval '2 days')`);

  // Account C: 55 sources (S01 three times), for the "Other" row.
  for (let i = 1; i <= 55; i++) await contact(subC, 1, { source: `S${String(i).padStart(2, "0")}` });
  await contact(subC, 1, { source: "S01" });
  await contact(subC, 1, { source: "S01" });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("custom report input", () => {
  it("falls back to defaults on bad input and to Count / Day for options the source doesn't have", () => {
    expect(parseCustomReport(undefined)).toEqual({ source: "contacts", measure: "count", by: "day", days: 30 });
    expect(parseCustomReport({ source: "nope", measure: "revenue", by: "drop table", days: "12", tag: "" })).toEqual({ source: "contacts", measure: "count", by: "day", days: 30 });
    expect(parseCustomReport({ source: "sales", measure: "revenue", by: "coupon", days: "7", tag: " vip " })).toEqual({ source: "sales", measure: "revenue", by: "coupon", days: 7, tag: "vip" });
    // Deals can't measure revenue, contacts can't group by product; prototype keys are not options.
    expect(parseCustomReport({ source: "deals", measure: "revenue", by: "product" })).toMatchObject({ measure: "count", by: "day" });
    expect(parseCustomReport({ source: "deals", measure: "constructor", by: "toString" })).toMatchObject({ measure: "count", by: "day" });
    expect(customReportInput.parse({ source: ["forms", "sales"], by: ["form"] })).toMatchObject({ source: "forms", by: "form" });
    expect(customReportQuery({ source: "sales", measure: "revenue", by: "product", days: 90, tag: "a b" })).toBe("source=sales&measure=revenue&by=product&days=90&tag=a+b");
  });

  it("lists each source's measures and groups, and only the sources whose module the person has", () => {
    expect(customReportOptions("sales").measures.map((m) => m.key)).toEqual(["count", "revenue"]);
    expect(customReportOptions("deals").groups.map((g) => g.key)).toEqual(["day", "week", "month", "pipeline", "stage", "status", "owner", "lost_reason"]);
    expect(customReportSources(["contacts", "reporting", "funnels"])).toEqual(["contacts", "forms"]);
    // A module the plan has locked isn't offered.
    expect(customReportSourcesFor({ level: "user", modules: ["contacts", "payments", "reporting"], features: { payments: "locked" } })).toEqual(["contacts"]);
  });

  it("folds groups past the cap into Other", () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ key: `k${i}`, label: `L${i}`, value: 60 - i, count: 1 }));
    const folded = customReportFoldOther(rows);
    expect(folded).toHaveLength(CUSTOM_REPORT_MAX_ROWS);
    expect(folded.at(-1)).toEqual({ key: "__other__", label: "Other", value: [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1].reduce((a, b) => a + b, 0), count: 11 });
    expect(customReportFoldOther(rows.slice(0, 50))).toHaveLength(50);
  });
});

describe("custom report", () => {
  it("counts new contacts by day in the account's time zone, with every day of the range", async () => {
    const r = await run(owner, subA, { days: 7 });
    expect(r).toMatchObject({ kind: "date", total: 3, count: 3, measure: "count", currency: null });
    expect(r.rows).toHaveLength(7);
    expect(r.rows.at(-1)!.key).toBe(ymd(new Date()));
    const byKey = Object.fromEntries(r.rows.map((x) => [x.key, x.value]));
    expect(byKey[ymd(new Date(Date.now() - DAY))]).toBe(1);
    expect(byKey[ymd(new Date(Date.now() - 2 * DAY))]).toBe(2);
    expect(r.rows.reduce((s, x) => s + x.value, 0)).toBe(3);
    // By week and month: the same total, buckets start on a Monday / the 1st.
    const weeks = await run(owner, subA, { days: 30, by: "week" });
    expect(weeks.rows.reduce((s, x) => s + x.value, 0)).toBe(3);
    expect(weeks.rows.every((x) => new Date(`${x.key}T00:00:00Z`).getUTCDay() === 1)).toBe(true);
    expect(weeks.rows[0]!.label).toMatch(/^Week of /);
    const months = await run(owner, subA, { days: 90, by: "month" });
    expect(months.rows.every((x) => x.key.endsWith("-01"))).toBe(true);
    expect(months.rows.reduce((s, x) => s + x.value, 0)).toBe(4);
  });

  it("groups contacts by source, tag and owner", async () => {
    const bySource = await run(owner, subA, { by: "source" });
    expect(bySource.kind).toBe("category");
    expect(bySource.rows.map((x) => [x.label, x.value])).toEqual([["Facebook", 2], ["Added by the team", 1]]);
    expect(customReportShare(bySource, bySource.rows[0]!.value)).toBeCloseTo(2 / 3);
    const byTag = await run(owner, subA, { by: "tag" });
    // A contact with two tags counts under each; the total counts it once.
    expect(byTag.rows.map((x) => [x.label, x.value])).toEqual([["vip", 2], ["(no tag)", 1], ["hot", 1]]);
    expect(byTag.total).toBe(3);
    const byOwner = await run(owner, subA, { by: "owner" });
    expect(byOwner.rows.map((x) => [x.label, x.value])).toEqual([["(no owner)", 2], ["owner", 1]]);
    // Only contacts with a tag.
    expect((await run(owner, subA, { tag: "vip" })).total).toBe(2);
  });

  it("counts and adds up deals by status, stage and lost reason", async () => {
    const value = await run(owner, subA, { source: "deals", measure: "value", by: "status" });
    expect(value).toMatchObject({ total: 400000, count: 3, currency: "INR", measure: "value" });
    expect(value.rows.map((x) => [x.label, x.value, x.count])).toEqual([["Lost", 250000, 1], ["Won", 100000, 1], ["Open", 50000, 1]]);
    const byStage = await run(owner, subA, { source: "deals", by: "stage" });
    expect(byStage.rows.map((x) => [x.label, x.value])).toEqual([["New (Sales)", 2], ["Proposal (Sales)", 1]]);
    const reasons = await run(owner, subA, { source: "deals", by: "lost_reason" });
    expect(reasons.rows.map((x) => [x.label, x.value])).toEqual([["(not lost)", 2], ["Too expensive", 1]]);
    // Deals of contacts tagged vip.
    expect((await run(owner, subA, { source: "deals", tag: "vip" })).total).toBe(2);
  });

  it("adds up revenue after refunds by product and coupon, paid orders only", async () => {
    const r = await run(owner, subA, { source: "sales", measure: "revenue", by: "product" });
    expect(r).toMatchObject({ total: 499900, count: 2, currency: "INR" });
    expect(r.rows.map((x) => [x.label, x.value])).toEqual([["Session", 399900], ["Book", 100000]]);
    const coupons = await run(owner, subA, { source: "sales", by: "coupon" });
    expect(coupons.rows.map((x) => x.label).sort()).toEqual(["(no coupon)", "SAVE10"]);
    const providers = await run(owner, subA, { source: "sales", measure: "revenue", by: "provider" });
    expect(providers.rows.map((x) => x.label)).toEqual(["Razorpay", "Stripe"]);
    expect((await run(owner, subA, { source: "sales", measure: "revenue", tag: "vip" })).total).toBe(399900);
    expect(customReportTable(r)).toEqual([
      ["Product", "Revenue (INR)", "Count", "Share %"],
      ["Session", 3999, 1, 80],
      ["Book", 1000, 1, 20],
      ["Total", 4999, 2, 100],
    ]);
  });

  it("counts appointments up to today by status and calendar, and form submissions by form", async () => {
    const byStatus = await run(owner, subA, { source: "appointments", by: "status" });
    expect(byStatus.total).toBe(2);
    expect(byStatus.rows.map((x) => x.label).sort()).toEqual(["Cancelled", "Showed"]);
    expect((await run(owner, subA, { source: "appointments", by: "calendar" })).rows.map((x) => [x.label, x.value])).toEqual([["Consult", 2]]);
    expect((await run(owner, subA, { source: "appointments", by: "assigned" })).rows.map((x) => x.label).sort()).toEqual(["(not assigned)", "owner"]);
    const forms = await run(owner, subA, { source: "forms", by: "form" });
    expect(forms.rows.map((x) => [x.label, x.value])).toEqual([["Contact us", 2], ["Quiz", 1]]);
    expect((await run(owner, subA, { source: "forms", by: "day", days: 7 })).total).toBe(3);
  });

  it("caps category rows at 50 with the rest as Other", async () => {
    const r = await run(owner, subC, { by: "source" });
    expect(r.total).toBe(57);
    expect(r.rows).toHaveLength(50);
    expect(r.rows[0]).toMatchObject({ label: "S01", value: 3 });
    expect(r.rows.at(-1)).toMatchObject({ label: "Other", value: 6 });
    expect(r.rows.reduce((s, x) => s + x.value, 0)).toBe(57);
  });

  it("shows nothing from modules or accounts the person can't open (RLS)", async () => {
    // Staff have Contacts but not Payments or Calendars.
    expect((await run(staff, subA, {})).total).toBe(3);
    expect((await run(staff, subA, { source: "sales", measure: "revenue" })).total).toBe(0);
    expect((await run(staff, subA, { source: "appointments" })).total).toBe(0);
    // Someone from another account sees nothing at all.
    for (const source of ["contacts", "deals", "sales", "appointments", "forms"] as const) {
      const r = await run(outsider, subA, { source, by: "day" });
      expect(r.total).toBe(0);
      expect(r.rows.every((x) => x.value === 0)).toBe(true);
    }
    expect((await run(outsider, subB, {})).total).toBe(1);
  });
});
