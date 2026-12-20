import { metaAdCreatives, metaDailyInsights, orders, products, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createCalendar, createContact, createSubAccount, metaBreakdown } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let reporter: string;
let outsider: string;
let agencyId: string;
let subA: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const ALL = { since: "", until: "" };

type Day = { ad: string; adset: string; adsetName: string; campaign: string; campaignName: string; adName: string; date: string; spend: number; account?: string; currency?: string; video?: boolean; status?: string };
const day = (d: Day) => ({
  agencyId,
  subAccountId: subA,
  adAccountId: d.account ?? "act_12345",
  date: d.date,
  campaignId: d.campaign,
  campaignName: d.campaignName,
  adsetId: d.adset,
  adsetName: d.adsetName,
  adId: d.ad,
  adName: d.adName,
  currency: d.currency ?? "INR",
  status: d.status ?? null,
  spend: String(d.spend),
  impressions: 1000,
  reach: 800,
  clicks: 20,
  inlineLinkClicks: 12,
  outboundClicks: 10,
  uniqueOutboundClicks: 8,
  metaLeads: 2,
  video3sPlays: d.video ? 300 : 0,
  videoP25Watched: d.video ? 150 : 0,
  videoP50Watched: d.video ? 90 : 0,
  videoP75Watched: d.video ? 60 : 0,
  videoP100Watched: d.video ? 30 : 0,
  videoThruplay: d.video ? 45 : 0,
});

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  reporter = await t.createUser("reports@example.com");
  outsider = await t.createUser("contacts@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId: subA, agencyId, userId: reporter, role: "user", modules: ["reporting", "contacts", "payments", "calendars", "opportunities"] },
    { subAccountId: subA, agencyId, userId: outsider, role: "user", modules: ["contacts"] },
  ]);
  const leads = { campaign: "11", campaignName: "Leads" };
  const india = { ...leads, adset: "21", adsetName: "India" };
  await t.admin.insert(metaDailyInsights).values([
    day({ ...india, ad: "501", adName: "Reel", date: "2026-12-10", spend: 100, video: true }),
    day({ ...india, ad: "501", adName: "Reel", date: "2026-12-11", spend: 100, video: true }),
    day({ ...india, ad: "502", adName: "Static", date: "2026-12-10", spend: 50 }),
    day({ ...india, ad: "502", adName: "Static", date: "2026-12-11", spend: 50, status: "PAUSED" }),
    day({ ...leads, adset: "22", adsetName: "Delhi", ad: "503", adName: "Carousel", date: "2026-12-11", spend: 20, status: "PAUSED" }),
    day({ campaign: "12", campaignName: "Sales", adset: "23", adsetName: "Warm", ad: "504", adName: "Promo", date: "2026-12-11", spend: 200 }),
    day({ campaign: "13", campaignName: "US test", adset: "24", adsetName: "US", ad: "505", adName: "US ad", date: "2026-12-11", spend: 30, account: "act_99999", currency: "USD" }),
  ]);
  await t.admin.insert(metaAdCreatives).values([
    { agencyId, subAccountId: subA, adAccountId: "act_12345", adId: "501", adName: "Reel", effectiveStatus: "ACTIVE", creativeId: "901", thumbnailUrl: "https://scontent.example/501.jpg", body: "Book a free call", objectType: "VIDEO", videoId: "77" },
    { agencyId, subAccountId: subA, adAccountId: "act_12345", adId: "504", adName: "Promo", effectiveStatus: "ACTIVE" },
  ]);

  // CRM: Asha came from ad 501 first (by id), then Google. Bala from "Promo" by name only. Chitra only knows campaign 11.
  // Dev came from a Meta ad no one here has.
  const scope = { agencyId, subAccountId: subA, userId: owner };
  const contact = async (name: string, fields: Record<string, string>) => {
    const c = await as(owner, (tx) => createContact(tx, scope, { firstName: name }));
    await t.admin.execute(sql`update contacts set custom_fields = custom_fields || ${JSON.stringify(fields)}::jsonb where id = ${c.id}`);
    return c.id;
  };
  const asha = await contact("Asha", { first_utm_source: "facebook", first_utm_ad_id: "501", utm_source: "google" });
  const bala = await contact("Bala", { utm_source: "fb", utm_campaign: "sales", utm_content: "Promo" });
  await contact("Chitra", { fbclid: "x1", utm_id: "11" });
  await contact("Dev", { utm_source: "facebook", utm_ad: "Something else" });
  await contact("Walk-in", {});
  const calendar = await as(owner, (tx) => createCalendar(tx, scope, "Consult"));
  const appt = (contactId: string, status: string, hours: number) =>
    t.admin.execute(sql`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, status, source)
      values (${agencyId}, ${subA}, ${calendar}, ${contactId}, now() + make_interval(hours => ${hours}), now() + make_interval(hours => ${hours}) + interval '30 minutes', ${status}, 'booking page')`);
  await appt(bala, "booked", 2);
  await appt(asha, "completed", -3);
  const [p] = await t.admin.insert(products).values({ agencyId, subAccountId: subA, name: "Course", amount: 100000 }).returning({ id: products.id });
  await t.admin.insert(orders).values({ id: randomUUID(), agencyId, subAccountId: subA, productId: p!.id, productName: "Course", contactId: asha, amount: 100000, currency: "INR", provider: "razorpay", providerRef: randomUUID(), status: "paid", paidAt: new Date(), tracking: {} });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Meta Ads drill-down", () => {
  it("adds campaigns up with the CRM's results by id or name, and keeps each currency apart", async () => {
    const b = await as(reporter, (tx) => metaBreakdown(tx, subA, { ...ALL, level: "campaign", model: "first" }));
    expect(b.crmCurrency).toBe("INR");
    expect(b.rows.map((r) => [r.id, r.spend, r.status])).toEqual([
      ["11", 320, "ACTIVE"],
      ["12", 200, "ACTIVE"],
      ["13", 30, null],
    ]);
    const [leads, sales, us] = b.rows;
    expect(leads!.crm).toMatchObject({ leads: 2, showed: 1, sales: 1, customers: 1, revenue: 100000 });
    expect(leads!).toMatchObject({ cpl: 160, cac: 320, trueRoas: 3.125, ads: 3, ctr: 2 });
    expect(sales!.crm).toMatchObject({ leads: 1, booked: 1 });
    expect(sales!.costPerBooking).toBe(200);
    expect(us!.trueRoas).toBeNull(); // USD spend isn't compared with INR revenue
    expect(b.totals.map((x) => [x.currency, x.spend])).toEqual([["INR", 520], ["USD", 30]]);
    expect(b.unmatched).toMatchObject({ leads: 1 }); // Dev
  });

  it("drills into a campaign's ad sets and an ad set's ads, with status and search filters", async () => {
    const adsets = await as(reporter, (tx) => metaBreakdown(tx, subA, { ...ALL, level: "adset", campaignId: "11" }));
    expect(adsets.campaign).toEqual({ id: "11", name: "Leads" });
    expect(adsets.rows.map((r) => [r.id, r.status])).toEqual([["21", "ACTIVE"], ["22", "PAUSED"]]);
    expect(adsets.unmatched).toBeNull();
    const active = await as(reporter, (tx) => metaBreakdown(tx, subA, { ...ALL, level: "adset", campaignId: "11", status: "active" }));
    expect(active.rows.map((r) => r.id)).toEqual(["21"]);
    const ads = await as(reporter, (tx) => metaBreakdown(tx, subA, { ...ALL, level: "ad", campaignId: "11", adsetId: "21" }));
    expect(ads.adset).toEqual({ id: "21", name: "India" });
    expect(ads.rows.map((r) => [r.id, r.status, r.crm.leads])).toEqual([["501", "ACTIVE", 1], ["502", "PAUSED", 0]]);
    const found = await as(reporter, (tx) => metaBreakdown(tx, subA, { ...ALL, level: "ad", q: "PROMO" }));
    expect(found.rows.map((r) => r.id)).toEqual(["504"]);
    // A date range keeps to its days.
    const oneDay = await as(reporter, (tx) => metaBreakdown(tx, subA, { since: "2026-12-10", until: "2026-12-10", level: "ad" }));
    expect(oneDay.rows.map((r) => [r.id, r.spend])).toEqual([["501", 100], ["502", 50]]);
  });

  it("follows the touch model: last touch drops what Google brought last", async () => {
    const last = await as(reporter, (tx) => metaBreakdown(tx, subA, { ...ALL, level: "ad", model: "last" }));
    const reel = last.rows.find((r) => r.id === "501")!;
    expect(reel.crm).toMatchObject({ leads: 0, sales: 0, revenue: 0 });
    expect(reel.trueRoas).toBe(0);
    expect(last.rows.find((r) => r.id === "504")!.crm.leads).toBe(1);
    expect(last.unmatched).toMatchObject({ leads: 2 }); // Chitra (campaign only) and Dev
  });

  it("ranks creatives by watch rates, with their thumbnails", async () => {
    const c = await as(reporter, (tx) => metaBreakdown(tx, subA, { ...ALL, level: "creative", sort: "hook_rate" }));
    const top = c.rows[0]!;
    expect(top).toMatchObject({ id: "501", creative: { thumbnailUrl: "https://scontent.example/501.jpg", isVideo: true, body: "Book a free call" } });
    expect(top.video).toMatchObject({ plays3s: 600, hookRate: 30, p25Rate: 50, p50Rate: 30, p75Rate: 20, p100Rate: 10, thruplayRate: 15 });
    expect(top.uniqueOutboundCtr).toBe(1);
    const cheapest = await as(reporter, (tx) => metaBreakdown(tx, subA, { ...ALL, level: "creative", sort: "cpl" }));
    expect(cheapest.rows.slice(0, 2).map((r) => r.id).sort()).toEqual(["501", "504"]); // the same CPL (200)
  });

  it("shows nothing to someone without Meta Ads or Reporting", async () => {
    const b = await as(outsider, (tx) => metaBreakdown(tx, subA, { ...ALL, level: "campaign" }));
    expect(b.rows).toEqual([]);
  });
});
