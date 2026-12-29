import { agencyMembers, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  clientReport,
  clientReportParallel,
  dashboardNumbers,
  createAgency,
  createCalendar,
  createContact,
  createOpportunity,
  createPipeline,
  createSubAccount,
  createWebinar,
  listPipelineSummaries,
  listStages,
  type ClientReport,
  type ReportDays,
} from "../src";

// clientReport now reads each table once, in two statements (it read contacts four times and orders three times,
// and row-level security checked every row each time). The old version is copied below as legacyClientReport; for
// every kind of person and every range, the new one returns the same report.

let t: TestDb;
const u = {} as Record<"owner" | "staff" | "clientAdmin" | "clientUser" | "outsider", string>;
let agencyId = "";
let subAccountId = "";
let otherSub = "";
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const n = (v: unknown) => Number(v ?? 0);

async function legacyClientReport(tx: UserTx, subAccountId: string, days: ReportDays): Promise<ClientReport> {
  // The window since: N calendar days in the account's time zone (was a rolling N × 24 hours, in India time).
  const tz = sql`coalesce((select nullif(timezone, '') from sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const firstDay = sql`((now() at time zone ${tz})::date - (${days} - 1))`;
  const since = sql`(${firstDay}::timestamp at time zone ${tz})`;
  const prevSince = sql`((${firstDay} - ${days}::int)::timestamp at time zone ${tz})`;
  const [k] = await tx.execute<Record<string, unknown>>(sql`
    select
      (select count(*) from contacts where sub_account_id = ${subAccountId} and created_at >= ${since}) as new_contacts,
      (select count(*) from contacts where sub_account_id = ${subAccountId} and created_at >= ${prevSince} and created_at < ${since}) as prev_contacts,
      (select count(*) from form_submissions where sub_account_id = ${subAccountId} and created_at >= ${since}) as form_submissions,
      (select count(*) from appointments where sub_account_id = ${subAccountId} and created_at >= ${since} and status <> 'cancelled') as appts,
      (select count(*) from appointments where sub_account_id = ${subAccountId} and starts_at >= ${since} and starts_at < now() and status = 'completed') as appts_completed,
      (select count(*) from appointments where sub_account_id = ${subAccountId} and starts_at >= ${since} and starts_at < now() and status = 'no_show') as no_shows,
      (select count(*) from orders where sub_account_id = ${subAccountId} and status = 'paid' and paid_at >= ${since}) as orders_paid,
      (select count(*) from orders where sub_account_id = ${subAccountId} and status = 'paid' and paid_at >= ${prevSince} and paid_at < ${since}) as prev_orders,
      (select coalesce(sum(amount), 0) from orders where sub_account_id = ${subAccountId} and status = 'paid' and paid_at >= ${prevSince} and paid_at < ${since}) as prev_revenue,
      (select count(*) from webinar_registrations where sub_account_id = ${subAccountId} and registered_at >= ${since}) as web_regs,
      (select count(*) from webinar_registrations where sub_account_id = ${subAccountId} and attended_at >= ${since}) as web_attended,
      (select count(*) from webinar_registrations where sub_account_id = ${subAccountId} and offer_clicked_at >= ${since}) as web_clicks,
      (select count(*) from messages where sub_account_id = ${subAccountId} and direction = 'outbound' and status in ('sent', 'delivered', 'read') and created_at >= ${since}) as msgs_sent,
      (select count(*) from messages where sub_account_id = ${subAccountId} and direction = 'inbound' and created_at >= ${since}) as msgs_received,
      (select count(*) from workflow_events where sub_account_id = ${subAccountId} and kind in ('completed', 'goal') and created_at >= ${since}) as automations_completed`);
  const revenue = await tx.execute<{ currency: string; amount: unknown }>(sql`
    select currency, sum(amount) as amount from orders
    where sub_account_id = ${subAccountId} and status = 'paid' and paid_at >= ${since}
    group by currency order by sum(amount) desc limit 1`);
  // One grouped pass over the window, then joined to the days (a subquery per day made RLS check every row 30-90 times).
  const series = (table: "contacts" | "orders") => {
    const at = table === "contacts" ? sql`o.created_at` : sql`o.paid_at`;
    return tx.execute<{ day: string; value: unknown }>(sql`
      with d as (select generate_series((now() at time zone ${tz})::date - (${days} - 1), (now() at time zone ${tz})::date, interval '1 day')::date as day),
      x as (
        select (${at} at time zone ${tz})::date as day, ${table === "contacts" ? sql`count(*)` : sql`sum(o.amount)`} as value
        from ${table === "contacts" ? sql`contacts o` : sql`orders o`}
        where o.sub_account_id = ${subAccountId}
          ${table === "orders" ? sql`and o.status = 'paid'` : sql``}
          and ${at} >= (((now() at time zone ${tz})::date - (${days} - 1))::timestamp at time zone ${tz})
        group by 1)
      select to_char(d.day, 'YYYY-MM-DD') as day, coalesce(x.value, 0) as value
      from d left join x on x.day = d.day order by d.day`);
  };
  const [leads, rev] = await Promise.all([series("contacts"), series("orders")]);
  const sources = await tx.execute<{ source: string; count: unknown }>(sql`
    select coalesce(nullif(trim(source), ''), 'Added by the team') as source, count(*) as count
    from contacts where sub_account_id = ${subAccountId} and created_at >= ${since}
    group by 1 order by 2 desc limit 8`);
  const stageRows = await tx.execute<{ pipeline: string; stage: string; deals: unknown; value: unknown }>(sql`
    with p as (select id, name from pipelines where sub_account_id = ${subAccountId} order by created_at limit 1)
    select p.name as pipeline, s.name as stage,
      (select count(*) from opportunities o where o.stage_id = s.id and o.status = 'open') as deals,
      (select coalesce(sum(o.value), 0) from opportunities o where o.stage_id = s.id and o.status = 'open') as value
    from p join pipeline_stages s on s.pipeline_id = p.id order by s.position`);
  return {
    days,
    kpis: {
      newContacts: n(k!.new_contacts),
      formSubmissions: n(k!.form_submissions),
      appointmentsBooked: n(k!.appts),
      appointmentsCompleted: n(k!.appts_completed),
      noShows: n(k!.no_shows),
      ordersPaid: n(k!.orders_paid),
      revenue: revenue[0] ? { amount: n(revenue[0].amount), currency: revenue[0].currency } : null,
      webinarRegistrations: n(k!.web_regs),
      webinarAttended: n(k!.web_attended),
      webinarOfferClicks: n(k!.web_clicks),
      messagesSent: n(k!.msgs_sent),
      messagesReceived: n(k!.msgs_received),
      automationsCompleted: n(k!.automations_completed),
    },
    previous: { newContacts: n(k!.prev_contacts), ordersPaid: n(k!.prev_orders), revenue: n(k!.prev_revenue) },
    leadsByDay: leads.map((r) => ({ day: r.day, value: n(r.value) })),
    revenueByDay: rev.map((r) => ({ day: r.day, value: n(r.value) })),
    sources: sources.map((r) => ({ source: r.source, count: n(r.count) })),
    pipeline: stageRows.length ? { pipeline: stageRows[0]!.pipeline, stages: stageRows.map((r) => ({ stage: r.stage, deals: n(r.deals), value: n(r.value) })) } : null,
  };
}

const daysAgo = (d: number, h = 0) => new Date(Date.now() - d * 86_400_000 - h * 3_600_000).toISOString();

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "clientAdmin", "clientUser", "outsider"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "Report Co", slug: "report-co" }));
  subAccountId = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  otherSub = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Gym" }));
  await as(u.outsider, (tx) => createAgency(tx, { name: "Elsewhere", slug: "elsewhere" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: u.clientAdmin, role: "admin" },
    { subAccountId, agencyId, userId: u.clientUser, role: "user", modules: ["contacts", "reporting"] },
  ]);
  const sources = ["Facebook ad", "Website", "", "  ", "Referral", null];
  for (const sub of [subAccountId, otherSub]) {
    const scope = { agencyId, subAccountId: sub, userId: u.owner };
    const ids: string[] = [];
    // Contacts spread over 200 days, in and out of each range and its previous range, with assorted sources.
    for (let i = 0; i < 40; i++) {
      const by = i % 7 === 0 && sub === subAccountId ? u.clientUser : u.owner;
      const c = await as(by, (tx) => createContact(tx, { ...scope, userId: by }, { firstName: `P${i}`, email: `p${i}-${sub.slice(0, 4)}@example.com` }));
      ids.push(c.id);
      await t.admin.execute(sql`update contacts set created_at = ${daysAgo((i * 5) % 200, i % 24)}, source = ${sources[i % sources.length]} where id = ${c.id}`);
    }
    // Orders: paid now and in earlier windows, pending and refunded ones, a second currency.
    const [product] = await t.admin.execute<{ id: string }>(sql`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${sub}, 'Session', 50000) returning id`);
    for (let i = 0; i < 30; i++) {
      const status = i % 5 === 4 ? "pending" : i % 7 === 6 ? "refunded" : "paid";
      await t.admin.execute(sql`insert into orders (id, agency_id, sub_account_id, product_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at)
        values (gen_random_uuid(), ${agencyId}, ${sub}, ${product!.id}, 'Session', ${ids[i]!}, ${10000 + 1000 * i}, ${i % 9 === 8 ? "USD" : "INR"}, 'razorpay', ${`r-${sub.slice(0, 4)}-${i}`}, ${status}, ${status === "pending" ? null : daysAgo((i * 7) % 190, i % 20)})`);
    }
    // Appointments: booked, completed, no-shows, cancelled, upcoming.
    const calendarId = await as(u.owner, (tx) => createCalendar(tx, scope, "Consult"));
    const statuses = ["booked", "completed", "no_show", "cancelled", "completed"];
    for (let i = 0; i < 25; i++) {
      const starts = new Date(Date.now() + (i % 4 === 0 ? 1 : -1) * ((i * 4) % 100) * 86_400_000);
      await t.admin.execute(sql`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, status, created_at)
        values (${agencyId}, ${sub}, ${calendarId}, ${ids[i]!}, ${starts.toISOString()}, ${new Date(starts.getTime() + 1_800_000).toISOString()}, ${statuses[i % statuses.length]}, ${daysAgo((i * 6) % 120)})`);
    }
    // Webinar registrations, some attended and some clicking the offer.
    const webinarId = await as(u.owner, (tx) => createWebinar(tx, scope, "Masterclass")).then((w) => (typeof w === "string" ? w : (w as { id: string }).id));
    for (let i = 0; i < 20; i++)
      await t.admin.execute(sql`insert into webinar_registrations (agency_id, sub_account_id, webinar_id, contact_id, session_at, registered_at, attended_at, offer_clicked_at)
        values (${agencyId}, ${sub}, ${webinarId}, ${ids[i]!}, ${daysAgo((i * 5) % 100)}, ${daysAgo((i * 5) % 100, 2)}, ${i % 2 ? daysAgo((i * 3) % 100) : null}, ${i % 3 === 0 ? daysAgo((i * 4) % 100) : null})`);
    // Conversations with sent, failed and received messages.
    for (let i = 0; i < 6; i++) {
      const [conv] = await t.admin.execute<{ id: string }>(sql`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${sub}, ${ids[i]!}) returning id`);
      for (let k = 0; k < 8; k++)
        await t.admin.execute(sql`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status, created_at)
          values (${agencyId}, ${sub}, ${conv!.id}, ${k % 2 ? "inbound" : "outbound"}, 'email', 'hi', ${["sent", "delivered", "read", "failed"][k % 4]}, ${daysAgo((i * 9 + k * 4) % 100)})`);
    }
    // Two pipelines (the report shows the first one), open, won and lost deals.
    await as(u.owner, (tx) => createPipeline(tx, scope, { name: "Sales", stages: ["New", "Call", "Won"] }));
    await as(u.owner, (tx) => createPipeline(tx, scope, { name: "Support", stages: ["Open"] }));
    const [sales] = await as(u.owner, (tx) => listPipelineSummaries(tx, sub));
    const stages = await as(u.owner, (tx) => listStages(tx, sub, sales!.id));
    for (let i = 0; i < 9; i++) {
      const o = await as(u.owner, (tx) => createOpportunity(tx, scope, { contactId: ids[i]!, pipelineId: sales!.id, stageId: stages[i % 2]!.id, title: `Deal ${i}`, value: 1000 * (i + 1) }));
      if (i % 4 === 3) await t.admin.execute(sql`update opportunities set status = 'won' where id = ${typeof o === "string" ? o : (o as { id: string }).id}`);
    }
  }
}, 180_000);

afterAll(async () => {
  await t?.cleanup();
});

// Ties in "where leads came from" had no fixed order before; the new query breaks them by name.
const comparable = (r: ClientReport) => ({ ...r, sources: [...r.sources].sort((a, b) => b.count - a.count || a.source.localeCompare(b.source)) });

describe("clientReport: each table read once", () => {
  it("has data in every part of the report", async () => {
    const r = await as(u.owner, (tx) => clientReport(tx, subAccountId, 90));
    const k = r.kpis;
    for (const v of [k.newContacts, k.appointmentsBooked, k.appointmentsCompleted, k.noShows, k.ordersPaid, k.webinarRegistrations, k.webinarAttended, k.webinarOfferClicks, k.messagesSent, k.messagesReceived, r.previous.newContacts, r.previous.ordersPaid, r.previous.revenue])
      expect(v).toBeGreaterThan(0);
    expect(k.revenue).toBeTruthy();
    expect(r.sources.length).toBeGreaterThan(2);
    expect(r.pipeline!.stages.some((s) => s.deals > 0)).toBe(true);
    expect(r.leadsByDay.some((d) => d.value > 0) && r.revenueByDay.some((d) => d.value > 0)).toBe(true);
  });

  it("returns what the old queries did, for every person, account and range", async () => {
    let compared = 0;
    for (const [name, userId] of Object.entries(u))
      for (const sub of [subAccountId, otherSub])
        for (const days of [7, 30, 90] as ReportDays[]) {
          const [before, after] = await as(userId, async (tx) => [await legacyClientReport(tx, sub, days), await clientReport(tx, sub, days)]);
          expect(comparable(after), `${name} ${days}d`).toEqual(comparable(before));
          // The page runs the two halves in two transactions at once, each as the same person.
          const parallel = await clientReportParallel((fn) => as(userId, fn), sub, days);
          expect(comparable(parallel), `${name} ${days}d parallel`).toEqual(comparable(before));
          compared++;
        }
    expect(compared).toBe(30);
    // The client user has Contacts and Reporting only: leads count, money and messages don't.
    const r = await as(u.clientUser, (tx) => clientReport(tx, subAccountId, 90));
    expect(r.kpis.newContacts).toBeGreaterThan(0);
    expect([r.kpis.ordersPaid, r.kpis.messagesSent, r.kpis.revenue]).toEqual([0, 0, null]);
  });
  it("the Dashboard's own numbers are the report's, for every person, account and range", async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    let sold = 0;
    for (const [name, userId] of Object.entries(u))
      for (const sub of [subAccountId, otherSub])
        for (const range of [7, 30, 90, { fromDay: day(60), toDay: day(10) }, { fromDay: day(1), toDay: day(1) }]) {
          const [full, lean] = await as(userId, async (tx) => [await clientReport(tx, sub, range), await dashboardNumbers(tx, sub, range)]);
          const { newContacts, appointmentsBooked, ordersPaid, revenue } = full.kpis;
          expect(lean, `${name} ${JSON.stringify(range)}`).toEqual({ newContacts, appointmentsBooked, ordersPaid, revenue, previous: full.previous });
          sold += ordersPaid;
        }
    expect(sold).toBeGreaterThan(0);
  });
});
