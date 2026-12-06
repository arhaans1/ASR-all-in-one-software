import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMetaAdAccount,
  agencyMetaAdsSummary,
  buildAdsReport,
  clearMetaCache,
  configFromAccount,
  createAgency,
  createSubAccount,
  MetaClient,
  metaAppResults,
  metaAppResultsMany,
  saveMetaConnection,
  selectionFrom,
  summarizeAgencyAds,
  type AdsReport,
  type MetaAppResults,
} from "../src";
import { ACT, bigGraph } from "./meta-graph-fake";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const TOKEN = "EAAB" + "z".repeat(60);
const BROKEN = "act_8888888"; // the fake Graph API doesn't know it: Meta refuses it
const NOW = new Date("2025-12-03T06:30:00Z");
const NOV = selectionFrom({ since: "2025-11-01", until: "2025-11-30" }, NOW);

/** The big fake, plus the token check's ad account list. */
function graph(): typeof fetch {
  const big = bigGraph().fetch;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname.replace(/^\/v[\d.]+\//, "");
    if (path === "me/adaccounts") return new Response(JSON.stringify({ data: [{ id: ACT, name: "Big Account", currency: "INR", account_status: 1 }] }), { status: 200 });
    return big(input, init);
  }) as typeof fetch;
}

const app = (o: Partial<MetaAppResults> = {}): MetaAppResults => ({ currency: "INR", leads: 0, leadsFromAds: 0, sales: 0, salesFromAds: 0, revenue: 0, revenueFromAds: 0, ...o });
const report = (id: string, currency: string, spend: number, results: number): AdsReport => ({
  audience: "team",
  account: { id, name: id, currency, timezone: null },
  resultType: "purchase",
  showRoas: true,
  breakdown: [],
  granularity: "day",
  campaignFilter: null,
  campaignCount: 1,
  range: { since: "2025-11-01", until: "2025-11-30", preset: "custom" },
  previousRange: null,
  totals: { spend, impressions: 1000, reach: 500, cpm: 1, linkClicks: 1, outboundClicks: 1, uniqueOutboundCtr: 1, lpv: 1, costPerLpv: 1, results, costPerResult: results ? spend / results : null, revenue: 0, roas: 0 },
  previous: null,
  daily: [],
  updatedAt: "2025-12-01T00:00:00Z",
});

describe("all-clients summary (pure)", () => {
  it("adds each client's accounts per currency, compares the app's revenue with the spend in the orders' currency, and adds up across clients", () => {
    const s = summarizeAgencyAds(
      [
        { subAccountId: "a", name: "Yoga", accounts: [], reports: [report("act_1", "INR", 1000, 4), report("act_2", "INR", 3000, 6)], errors: [], app: app({ leads: 50, leadsFromAds: 40, sales: 5, salesFromAds: 4, revenue: 2_000_000, revenueFromAds: 1_200_000 }) },
        { subAccountId: "b", name: "Dental", accounts: [], reports: [report("act_3", "USD", 100, 2), report("act_4", "INR", 500, 1)], errors: [{ name: "act_5", error: "Token expired" }], app: app({ currency: "USD", sales: 1, salesFromAds: 1, revenue: 50_000, revenueFromAds: 50_000 }) },
        { subAccountId: "c", name: "Bakery", accounts: [], reports: [], errors: [], app: app({ leads: 3 }) },
      ],
      { since: "2025-11-01", until: "2025-11-30" },
      [{ subAccountId: "d", name: "New client" }],
    );
    // Most spend first; a client with nothing spent last.
    expect(s.clients.map((c) => c.name)).toEqual(["Yoga", "Dental", "Bakery"]);
    const [yoga, dental, bakery] = s.clients;
    expect(yoga!.meta).toEqual([{ currency: "INR", spend: 4000, results: 10, costPerResult: 400, impressions: 2000, resultType: "purchase" }]);
    expect(yoga!.roasFromAds).toBe(3); // ₹12,000 of orders from ads on ₹4,000
    expect(yoga!.roas).toBe(5);
    expect(yoga!.costPerLeadFromAds).toBe(100);
    // Dental spends in two currencies and sells in USD: ROAS uses the USD spend only.
    expect(dental!.meta.map((m) => [m.currency, m.spend])).toEqual([["INR", 500], ["USD", 100]]);
    expect(dental!.spendForOrders).toBe(100);
    expect(dental!.roasFromAds).toBe(5);
    expect(dental!.errors).toEqual([{ name: "act_5", error: "Token expired" }]);
    expect(bakery!.meta).toEqual([]);
    expect(bakery!.roas).toBeNull();
    // Across clients: never mixed.
    expect(s.meta.map((m) => [m.currency, m.spend, m.results])).toEqual([["INR", 4500, 11], ["USD", 100, 2]]);
    expect(s.app.leads).toBe(53);
    expect(s.app.leadsFromAds).toBe(40);
    expect(s.app.byCurrency).toEqual([
      { currency: "INR", sales: 5, salesFromAds: 4, revenue: 2_000_000, revenueFromAds: 1_200_000, spend: 4000, roasFromAds: 3, roas: 5 },
      { currency: "USD", sales: 1, salesFromAds: 1, revenue: 50_000, revenueFromAds: 50_000, spend: 100, roasFromAds: 5, roas: 5 },
    ]);
    expect(s.unlinked).toEqual([{ subAccountId: "d", name: "New client" }]);
  });
});

describe("all-clients summary", () => {
  let t: TestDb;
  let owner: string;
  let member: string;
  let agencyId: string;
  let yoga: string;
  let dental: string;
  let bakery: string;
  let ref = 0;
  const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
  const run = (user: string) => <T>(fn: (tx: UserTx) => Promise<T>) => as(fn, user);

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    member = await t.createUser("member@example.com");
    agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    yoga = await as((tx) => createSubAccount(tx, { agencyId, name: "Yoga Co" }));
    dental = await as((tx) => createSubAccount(tx, { agencyId, name: "Dental Co" }));
    bakery = await as((tx) => createSubAccount(tx, { agencyId, name: "Bakery" }));
    await as((tx) => saveMetaConnection(tx, { agencyId, userId: owner }, { token: TOKEN, appSecret: "" }, graph()));
    await as((tx) => addMetaAdAccount(tx, { agencyId, subAccountId: yoga, userId: owner }, { adAccountId: ACT, source: "agency" }));
    await as((tx) => addMetaAdAccount(tx, { agencyId, subAccountId: dental, userId: owner }, { adAccountId: BROKEN, source: "agency" }));
    // Only Dental's Meta Ads for the member.
    await t.admin.insert(subAccountMembers).values({ subAccountId: dental, agencyId, userId: member, role: "user", modules: ["meta_ads"] });

    for (const [sub, fields] of [
      [yoga, { fbclid: "a" }],
      [yoga, { utm_source: "google" }],
      [dental, { fbclid: "b" }],
    ] as const) {
      await t.admin.execute(sql`insert into contacts (agency_id, sub_account_id, first_name, custom_fields, created_at)
        values (${agencyId}, ${sub}, 'Lead', ${JSON.stringify(fields)}::jsonb, '2025-11-10T10:00:00Z')`);
    }
    for (const [sub, amount, tracking] of [
      [yoga, 500000, { fbclid: "q" }],
      [yoga, 100000, {}],
      [dental, 300000, {}],
    ] as const) {
      await t.admin.execute(sql`insert into orders (id, agency_id, sub_account_id, product_name, amount, currency, provider, provider_ref, status, paid_at, tracking, customer)
        values (gen_random_uuid(), ${agencyId}, ${sub}, 'Course', ${amount}, 'INR', 'razorpay', ${`ref_${++ref}`}, 'paid', '2025-11-12T10:00:00Z', ${JSON.stringify(tracking)}::jsonb, '{"name":"Buyer"}'::jsonb)`);
    }
  });
  beforeEach(() => clearMetaCache());
  afterAll(async () => {
    await t?.cleanup();
  });

  it("reads the app's numbers for several client accounts in one statement, the same as one at a time", async () => {
    const range = { since: "2025-11-01", until: "2025-11-30" };
    const many = await as((tx) => metaAppResultsMany(tx, [yoga, dental, bakery], range));
    expect(many.get(yoga)).toEqual(await as((tx) => metaAppResults(tx, yoga, range)));
    expect(many.get(yoga)).toEqual({ currency: "INR", leads: 2, leadsFromAds: 1, sales: 2, salesFromAds: 1, revenue: 600000, revenueFromAds: 500000 });
    expect(many.get(bakery)).toEqual(app());
    expect((await as((tx) => metaAppResultsMany(tx, [], range))).size).toBe(0);
    // RLS: the member only sees Dental's.
    const theirs = await as((tx) => metaAppResultsMany(tx, [yoga, dental], range), member);
    expect(theirs.get(yoga)).toEqual(app());
  });

  it("puts every linked client's Meta report next to the app's numbers; names an account Meta refused; lists the unlinked", async () => {
    const s = await agencyMetaAdsSummary(run(owner), agencyId, NOV, { fetch: graph(), now: NOW });
    expect(s.clients.map((c) => c.name)).toEqual(["Yoga Co", "Dental Co"]);
    const [y, d] = s.clients;
    const expected = await buildAdsReport(new MetaClient(TOKEN, null, graph()), configFromAccount({ adAccountId: ACT, resultType: "auto", resultEvents: [], campaignFilter: null }), NOV, "team", { detail: false, now: NOW, fresh: true });
    expect(y!.meta).toEqual([expect.objectContaining({ currency: "INR", spend: expected.totals.spend, results: expected.totals.results })]);
    expect(y!.app).toMatchObject({ leads: 2, leadsFromAds: 1, revenue: 600000, revenueFromAds: 500000 });
    expect(y!.roasFromAds).toBeCloseTo(5000 / expected.totals.spend);
    expect(d!.meta).toEqual([]);
    expect(d!.errors).toHaveLength(1);
    expect(d!.errors[0]!.name).toBe(BROKEN);
    expect(s.unlinked).toEqual([{ subAccountId: bakery, name: "Bakery" }]);
    expect(s.meta).toEqual(y!.meta);
    expect(s.app.leads).toBe(3);
  });

  it("only includes client accounts where the person has Meta Ads", async () => {
    const s = await agencyMetaAdsSummary(run(member), agencyId, NOV, { fetch: graph(), now: NOW });
    expect(s.clients.map((c) => c.name)).toEqual(["Dental Co"]);
    // Contacts and orders follow their own modules (RLS): Meta Ads alone shows none of them.
    expect(s.clients[0]!.app).toMatchObject({ leads: 0, revenue: 0 });
    expect(s.meta).toEqual([]);
  });
});
