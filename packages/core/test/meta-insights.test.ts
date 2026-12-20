import { metaAdAccounts, metaConnections, products, orders, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { adsFunnel, adsFunnelCrm, createAgency, createCalendar, createContact, createSubAccount, encryptSecret, insightRow, metaInsightsTotals, runMetaInsightsSync } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let reporter: string;
let agencyId: string;
let subA: string;
let acc: string;
let noToken: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const NOW = new Date("2026-12-20T06:00:00Z"); // 11:30 in India

/** A fake Graph API: one ad (501), one row a day in the asked range. `fail` answers every call with that Meta error code. */
function graph(opts: { fail?: number } = {}) {
  const ranges: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (opts.fail) return new Response(JSON.stringify({ error: { message: "User request limit reached", code: opts.fail } }), { status: 400 });
    if (url.pathname.endsWith("/ads"))
      return Response.json({
        data: [
          {
            id: "501",
            name: "Reel",
            effective_status: "ACTIVE",
            campaign_id: "11",
            adset_id: "21",
            preview_shareable_link: "https://fb.me/abc",
            creative: { id: "901", thumbnail_url: "https://scontent.example/501.jpg", body: "Book a free call", title: "Free call", call_to_action_type: "BOOK_NOW", object_type: "VIDEO", video_id: "77" },
          },
        ],
      });
    const range = JSON.parse(url.searchParams.get("time_range") ?? "{}") as { since: string; until: string };
    ranges.push(`${range.since}..${range.until}`);
    const data = [];
    for (let d = new Date(`${range.since}T00:00:00Z`); d <= new Date(`${range.until}T00:00:00Z`); d = new Date(d.getTime() + 86_400_000)) {
      data.push({
        date_start: d.toISOString().slice(0, 10),
        campaign_id: "11",
        campaign_name: "Leads",
        adset_id: "21",
        adset_name: "India",
        ad_id: "501",
        ad_name: "Reel",
        spend: "10.00",
        impressions: "1000",
        reach: "800",
        clicks: "20",
        inline_link_clicks: "12",
        outbound_clicks: [{ action_type: "outbound_click", value: "4" }],
        actions: [
          { action_type: "lead", value: "2" },
          { action_type: "purchase", value: "1" },
          { action_type: "video_view", value: "30" },
        ],
        action_values: [{ action_type: "purchase", value: "500" }],
      });
    }
    return Response.json({ data });
  }) as typeof fetch;
  return { fetch: fetchImpl, ranges };
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  reporter = await t.createUser("reports@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: subA, agencyId, userId: reporter, role: "user", modules: ["reporting", "contacts", "payments", "calendars", "opportunities"] });
  await t.admin.insert(metaConnections).values({ agencyId, encryptedToken: encryptSecret("agency-token"), tokenHint: "oken" });
  const [a, b] = await t.admin
    .insert(metaAdAccounts)
    .values([
      { agencyId, subAccountId: subA, adAccountId: "act_12345", source: "agency", currency: "INR" },
      { agencyId, subAccountId: subA, adAccountId: "act_99999", source: "client", currency: "USD" },
    ])
    .returning({ id: metaAdAccounts.id });
  acc = a!.id;
  noToken = b!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Meta daily insights", () => {
  it("maps Meta's row: outbound clicks, 3-second plays, leads, purchases and their value", () => {
    const row = insightRow({ date_start: "2026-12-01", ad_id: "1", spend: "5", outbound_clicks: [{ action_type: "outbound_click", value: "3" }], actions: [{ action_type: "offsite_conversion.fb_pixel_lead", value: "2" }, { action_type: "video_view", value: "7" }], conversions: [{ action_type: "purchase", value: "1" }], conversion_values: [{ action_type: "purchase", value: "99" }] }, "PAUSED", "inr");
    expect(row).toMatchObject({ date: "2026-12-01", ad_id: "1", status: "PAUSED", outbound_clicks: 3, video_3s_plays: 7, meta_leads: 2, meta_purchases: 1, meta_purchase_value: 99 });
  });

  it("syncs the recent days, then fills the history back in steps; an account without a token is held back", async () => {
    const g = graph();
    const first = await runMetaInsightsSync(run, { fetch: g.fetch, now: NOW, backfillDays: 20, limit: 5 });
    expect(first).toMatchObject({ accounts: 1, failed: 1, rateLimited: false });
    expect(g.ranges).toEqual(["2026-12-18..2026-12-20", "2026-12-04..2026-12-17"]);
    const [noTokenState] = await t.admin.execute<{ error: string; retry: boolean }>(sql`select error, retry_at > now() as retry from meta_insights_sync where ad_account_id = 'act_99999'`);
    expect(noTokenState).toMatchObject({ error: "The client's own Meta connection is missing.", retry: true });
    // Still due (history not filled yet): the next run takes the last step and finishes.
    const second = await runMetaInsightsSync(run, { fetch: g.fetch, now: NOW, backfillDays: 20, limit: 5 });
    expect(second.accounts).toBe(1);
    expect(g.ranges.slice(2)).toEqual(["2026-12-01..2026-12-03"]);
    const [state] = await t.admin.execute<{ from: string; done: boolean }>(sql`select backfilled_from::text as from, backfill_done_at is not null as done from meta_insights_sync where ad_account_id = 'act_12345'`);
    expect(state).toEqual({ from: "2026-12-01", done: true });
    // Nothing left to do now.
    expect((await runMetaInsightsSync(run, { fetch: g.fetch, now: NOW, backfillDays: 20 })).accounts).toBe(0);
    const [row] = await t.admin.execute<Record<string, unknown>>(sql`select spend::float8 as spend, meta_leads::int, meta_purchases::int, meta_purchase_value::float8 as value, video_3s_plays::int, outbound_clicks::int, status, currency from meta_daily_insights where date = '2026-12-20'`);
    expect(row).toMatchObject({ spend: 10, meta_leads: 2, meta_purchases: 1, value: 500, video_3s_plays: 30, outbound_clicks: 4, status: "ACTIVE", currency: "INR" });
    expect(noToken).toBeTruthy();
    // The ad's creative, for the Creatives leaderboard.
    const [creative] = await t.admin.execute<Record<string, unknown>>(sql`select ad_id, ad_name, campaign_id, adset_id, effective_status, creative_id, thumbnail_url, call_to_action_type, object_type, preview_url from meta_ad_creatives`);
    expect(creative).toEqual({ ad_id: "501", ad_name: "Reel", campaign_id: "11", adset_id: "21", effective_status: "ACTIVE", creative_id: "901", thumbnail_url: "https://scontent.example/501.jpg", call_to_action_type: "BOOK_NOW", object_type: "VIDEO", preview_url: "https://fb.me/abc" });
  });

  it("stops at Meta's rate limit and holds the account back for a while", async () => {
    await t.admin.execute(sql`update meta_insights_sync set synced_at = now() - interval '2 hours' where ad_account_id = 'act_12345'`);
    const g = graph({ fail: 17 });
    const out = await runMetaInsightsSync(run, { fetch: g.fetch, now: NOW, accountIds: [acc] });
    expect(out).toMatchObject({ rateLimited: true, failed: 1, accounts: 0 });
    const [state] = await t.admin.execute<{ minutes: number; error: string }>(sql`select round(extract(epoch from retry_at - now()) / 60)::int as minutes, error from meta_insights_sync where ad_account_id = 'act_12345'`);
    expect(state!.minutes).toBeGreaterThanOrEqual(14);
    expect(state!.minutes).toBeLessThanOrEqual(15);
    // Held back: not due even when asked for.
    expect((await runMetaInsightsSync(run, { fetch: graph().fetch, now: NOW, accountIds: [acc] })).accounts).toBe(0);
  });

  it("reads the stored totals per currency, as the person (Reporting is enough)", async () => {
    const totals = await as(reporter, (tx) => metaInsightsTotals(tx, subA, { since: "2026-12-01", until: "2026-12-20" }));
    expect(totals.groups).toHaveLength(1);
    expect(totals.groups[0]).toMatchObject({ currency: "INR", spend: 200, impressions: 20000, clicks: 400, linkClicks: 240, metaLeads: 40, metaPurchases: 20, metaPurchaseValue: 10000, reach: 16000 });
    expect(totals.groups[0]!.video?.plays3s).toBe(600);
    expect(totals.errors.map((e) => e.adAccountId).sort()).toEqual(["act_12345", "act_99999"]);
    expect((await as(reporter, (tx) => metaInsightsTotals(tx, subA, { since: "2026-12-19", until: "2026-12-20" }, ["act_12345"]))).groups[0]!.spend).toBe(20);
    expect((await as(reporter, (tx) => metaInsightsTotals(tx, subA, { since: "2026-12-19", until: "2026-12-20" }, []))).groups).toEqual([]);
  });
});

describe("Ads to revenue", () => {
  it("counts every objective side by side, by first or last touch, and works out the costs in one currency", async () => {
    const scope = { agencyId, subAccountId: subA, userId: owner };
    const contact = async (name: string, fields: Record<string, string>) => {
      const c = await as(owner, (tx) => createContact(tx, scope, { firstName: name }));
      await t.admin.execute(sql`update contacts set custom_fields = custom_fields || ${JSON.stringify(fields)}::jsonb where id = ${c.id}`);
      return c.id;
    };
    // Asha: first from a Facebook ad, last from Google. Ravi: a Meta click both times. Walk-in: no tracking.
    const asha = await contact("Asha", { first_utm_source: "Facebook", utm_source: "google" });
    const ravi = await contact("Ravi", { first_fbclid: "fb1", fbclid: "fb1" });
    await contact("Walk-in", {});
    const calendar = await as(owner, (tx) => createCalendar(tx, scope, "Consult"));
    const appt = (contactId: string, status: string, hours: number) =>
      t.admin.execute(sql`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, status, source)
        values (${agencyId}, ${subA}, ${calendar}, ${contactId}, now() + make_interval(hours => ${hours}), now() + make_interval(hours => ${hours}) + interval '30 minutes', ${status}, 'booking page')`);
    await appt(ravi, "booked", 2);
    await appt(asha, "completed", -3);
    await appt(asha, "pending_payment", 5); // not a booking yet
    const [p] = await t.admin.insert(products).values({ agencyId, subAccountId: subA, name: "Course", amount: 69900 }).returning({ id: products.id });
    const order = (contactId: string, amount: number, currency = "INR") =>
      t.admin.insert(orders).values({ id: randomUUID(), agencyId, subAccountId: subA, productId: p!.id, productName: "Course", contactId, amount, currency, provider: "razorpay", providerRef: randomUUID(), status: "paid", paidAt: new Date(), tracking: {} });
    await order(asha, 100000);
    await order(ravi, 50000);
    await order(ravi, 900, "USD"); // another currency: not added to INR revenue
    await t.admin.execute(sql`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value, status)
      select ${agencyId}, ${subA}, p.id, s.id, ${ravi}, 'Deal', 2500, 'won'::opportunity_status
      from pipelines p join pipeline_stages s on s.pipeline_id = p.id where p.sub_account_id = ${subA} order by s.position limit 1`);

    const first = await as(reporter, (tx) => adsFunnelCrm(tx, subA, { since: "", until: "" }, "first"));
    expect(first).toMatchObject({ currency: "INR", leads: 3, leadsFromAds: 2, booked: 2, bookedFromAds: 2, showed: 1, showedFromAds: 1, sales: 2, salesFromAds: 2, customersFromAds: 2, revenue: 150000, revenueFromAds: 150000, wonDeals: 1, wonDealsFromAds: 1, wonValue: 250000 });
    const last = await as(reporter, (tx) => adsFunnelCrm(tx, subA, { since: "", until: "" }, "last"));
    expect(last).toMatchObject({ leadsFromAds: 1, bookedFromAds: 1, showedFromAds: 0, salesFromAds: 1, customersFromAds: 1, revenueFromAds: 50000 });

    const totals = await as(reporter, (tx) => metaInsightsTotals(tx, subA, { since: "2026-12-01", until: "2026-12-20" }));
    const usd = { currency: "USD", spend: 30, impressions: 0, clicks: 0, linkClicks: 0, metaLeads: 0, metaPurchases: 0, metaPurchaseValue: 0 };
    const f = adsFunnel(last, [usd, ...totals.groups]);
    expect(f.spend?.currency).toBe("INR"); // the orders' currency, not the order of the list
    expect(f.otherSpend.map((g) => g.currency)).toEqual(["USD"]);
    expect(f).toMatchObject({ costPerLead: 200, costPerMetaLead: 5, costPerBooking: 200, cac: 200, trueRoas: 2.5, roasAll: 7.5 });
    // Only spend in another currency: costs still per lead, ROAS not compared across currencies.
    const other = adsFunnel(first, [usd]);
    expect(other).toMatchObject({ costPerLead: 15, trueRoas: null, roasAll: null });
  });
});
