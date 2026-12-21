import { contacts, googleAdsAccounts, googleAdsConnections, googleAdsInsightsSync, googleAdsLinks, orders, products, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  clearGoogleAccessTokens,
  combinedAdSpend,
  createAgency,
  createSubAccount,
  encryptSecret,
  googleAdLabel,
  googleAdsAuthorizeUrl,
  googleAdsBreakdown,
  googleAdsCrm,
  googleAdsErrorFrom,
  googleAdsFunnel,
  googleAdsMetrics,
  googleAdsQuery,
  googleAdsTotals,
  GoogleAdsClient,
  googleInsightRow,
  idTokenEmail,
  linkGoogleAdsAccount,
  listGoogleAdsLinkedAccounts,
  mergeGoogleRows,
  normalizeCustomerId,
  runGoogleAdsInsightsSync,
  saveClientGoogleAdsLogin,
  signGoogleAdsState,
  verifyGoogleAdsState,
  EMPTY_GOOGLE_SUMS,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const ENV = { GOOGLE_MARKETING_OAUTH_CLIENT_ID: "cid.apps.googleusercontent.com", GOOGLE_MARKETING_OAUTH_CLIENT_SECRET: "secret" };
Object.assign(process.env, ENV);
delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;

const MCC = "9990001111";
const USD_ACC = "1112223333";
const INR_ACC = "4445556666";

type Call = { url: string; headers: Record<string, string>; body: string };

/**
 * A fake Google: the token endpoint, listAccessibleCustomers and SearchStream. Account USD_ACC has a Search campaign (11,
 * one ad), a YouTube Video campaign (41, one ad with views) and a Performance Max campaign (31, no ads); INR_ACC one
 * Search ad. One row a day in the asked range. `revoked`: the token endpoint answers invalid_grant.
 */
function google(opts: { revoked?: boolean; rateLimited?: boolean } = {}) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const body = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
    calls.push({ url, headers, body });
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      if (opts.revoked) return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: "ya29.fake", expires_in: 3600 });
    }
    if (url.endsWith("/customers:listAccessibleCustomers")) return Response.json({ resourceNames: [`customers/${MCC}`] });
    if (opts.rateLimited) return Response.json([{ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Too many requests" } }], { status: 429 });
    const customer = url.match(/customers\/(\d{10})\/googleAds:searchStream/)?.[1];
    const query = (JSON.parse(body || "{}") as { query: string }).query ?? "";
    if (query.includes("FROM customer_client")) {
      return Response.json([{ results: [{ customerClient: { id: USD_ACC, descriptiveName: "US Clinic", currencyCode: "USD", timeZone: "America/New_York", manager: false } }, { customerClient: { id: INR_ACC, descriptiveName: "Delhi Clinic", currencyCode: "INR", timeZone: "Asia/Kolkata", manager: false } }] }]);
    }
    if (query.includes("FROM customer ")) {
      return Response.json([{ results: [{ customer: { id: customer, descriptiveName: customer === MCC ? "ASR MCC" : "Account", currencyCode: "INR", timeZone: "Asia/Kolkata", manager: customer === MCC } }] }]);
    }
    const [, since, until] = query.match(/BETWEEN '([\d-]+)' AND '([\d-]+)'/) ?? [];
    const level = query.includes("FROM ad_group_ad") ? "ad" : "campaign";
    const results: unknown[] = [];
    const cur = customer === USD_ACC ? "USD" : "INR";
    for (let d = new Date(`${since}T00:00:00Z`); d <= new Date(`${until}T00:00:00Z`); d = new Date(d.getTime() + 86_400_000)) {
      const date = d.toISOString().slice(0, 10);
      const base = { segments: { date }, customer: { currencyCode: cur, timeZone: "Asia/Kolkata" } };
      const search = { ...base, campaign: { id: "11", name: "Search Leads", status: "ENABLED", advertisingChannelType: "SEARCH" }, metrics: { costMicros: "10000000", impressions: "1000", clicks: "50", interactions: "50", conversions: 2.5, conversionsValue: 100 } };
      const video = {
        ...base,
        campaign: { id: "41", name: "YouTube Awareness", status: "ENABLED", advertisingChannelType: "VIDEO" },
        metrics: { costMicros: "5000000", impressions: "2000", clicks: "4", conversions: 0, videoTrueviewViews: "500", videoTrueviewViewRate: 0.25, trueviewAverageCpv: 10000, videoQuartileP25Rate: 0.5, videoQuartileP50Rate: 0.4, videoQuartileP75Rate: 0.3, videoQuartileP100Rate: 0.2 },
      };
      const pmax = { ...base, campaign: { id: "31", name: "PMax", status: "ENABLED", advertisingChannelType: "PERFORMANCE_MAX" }, metrics: { costMicros: "7000000", impressions: "300", clicks: "9", conversions: 1 } };
      if (level === "ad") {
        results.push({ ...search, adGroup: { id: "12", name: "Dentist near me", status: "ENABLED" }, adGroupAd: { status: "ENABLED", ad: { id: "13", type: "RESPONSIVE_SEARCH_AD" } } });
        if (customer === USD_ACC) results.push({ ...video, adGroup: { id: "42", name: "Viewers", status: "ENABLED" }, adGroupAd: { status: "PAUSED", ad: { id: "43", name: "Clinic tour", type: "VIDEO_RESPONSIVE_AD" } } });
      } else {
        results.push(search);
        if (customer === USD_ACC) results.push(video, pmax);
      }
    }
    return Response.json([{ results }]);
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

describe("helpers", () => {
  it("customer ids, queries and rows", () => {
    expect(normalizeCustomerId("123-456-7890")).toBe("1234567890");
    expect(normalizeCustomerId("12345")).toBeNull();
    const q = googleAdsQuery("ad", "2026-12-01", "2026-12-03");
    expect(q).toContain("FROM ad_group_ad WHERE segments.date BETWEEN '2026-12-01' AND '2026-12-03'");
    expect(q).toContain("metrics.video_trueview_views");
    expect(q).toContain("campaign.advertising_channel_type");
    expect(googleAdsQuery("campaign", "2026-12-01", "2026-12-01", { video: false })).not.toContain("video_");
    expect(() => googleAdsQuery("ad", "x", "2026-12-01")).toThrow();
    const row = googleInsightRow({
      segments: { date: "2026-12-01" },
      campaign: { id: "41", advertisingChannelType: "VIDEO" },
      adGroup: { id: "42" },
      adGroupAd: { status: "ENABLED", ad: { id: "43", type: "VIDEO_RESPONSIVE_AD" } },
      metrics: { costMicros: "1234567", impressions: "10", videoTrueviewViewRate: 1e-7, trueviewAverageCpv: 25000, videoQuartileP100Rate: 1.5 },
    });
    expect(row).toMatchObject({ date: "2026-12-01", campaign_id: "41", channel_type: "VIDEO", ad_group_id: "42", ad_id: "43", cost: "1.234567", impressions: "10", video_trueview_view_rate: "0.0000001", trueview_average_cpv: "0.025", video_quartile_p100_rate: "1", video_quartile_p25_rate: null });
    // Campaign rows only where the campaign reports no ads that day.
    const ads = [{ date: "2026-12-01", campaign_id: "11", ad_id: "13" }];
    const camps = [{ date: "2026-12-01", campaign_id: "11" }, { date: "2026-12-01", campaign_id: "31" }, { date: "2026-12-02", campaign_id: "11" }];
    expect(mergeGoogleRows(ads, camps).map((r) => `${r.date}/${r.campaign_id}/${r.ad_id ?? ""}`)).toEqual(["2026-12-01/11/13", "2026-12-01/31/", "2026-12-02/11/"]);
    expect(googleAdLabel({ adId: "", adName: null, adType: null })).toBe("Whole campaign (no ads reported)");
    expect(googleAdLabel({ adId: "7", adName: null, adType: "RESPONSIVE_SEARCH_AD" })).toBe("Responsive search ad #7");
  });

  it("metrics come from sums (rates weighted by impressions, CPV on viewed spend)", () => {
    const m = googleAdsMetrics({ ...EMPTY_GOOGLE_SUMS, cost: 30, impressions: 3000, clicks: 54, interactions: 54, conversions: 3, conversionsValue: 120, views: 500, viewCost: 5, viewRateWeighted: 500, viewRateImpressions: 2000, p25Weighted: 1000, p100Weighted: 400, quartileImpressions: 2000 });
    expect(m.ctr).toBeCloseTo(1.8);
    expect(m.cpc).toBeCloseTo(30 / 54);
    expect(m.cpm).toBeCloseTo(10);
    expect(m.costPerConversion).toBe(10);
    expect(m.roas).toBe(4);
    expect(m.viewRate).toBe(25);
    expect(m.cpv).toBe(0.01);
    expect(m.p25).toBe(50);
    expect(m.p100).toBe(20);
    expect(googleAdsMetrics(EMPTY_GOOGLE_SUMS)).toMatchObject({ ctr: null, cpc: null, cpv: null, viewRate: null, roas: null });
  });

  it("errors are mapped without leaking anything", () => {
    expect(googleAdsErrorFrom(401, { error: { status: "UNAUTHENTICATED" } }).code).toBe("token");
    expect(googleAdsErrorFrom(403, [{ error: { status: "PERMISSION_DENIED", details: [{ errors: [{ errorCode: { authorizationError: "USER_PERMISSION_DENIED" }, message: "No access" }] }] } }]).code).toBe("no_access");
    expect(googleAdsErrorFrom(429, { error: { status: "RESOURCE_EXHAUSTED" } }).code).toBe("rate_limited");
    expect(googleAdsErrorFrom(400, { error: { status: "INVALID_ARGUMENT", message: "Unrecognized field" } }).code).toBe("bad_request");
  });

  it("OAuth: a signed state for one target, the adwords scope with offline access, the email from the id token", () => {
    const s = signGoogleAdsState({ subAccountId: "s1", userId: "u1" });
    expect(verifyGoogleAdsState(s)).toMatchObject({ subAccountId: "s1", userId: "u1" });
    expect(verifyGoogleAdsState(`${s}x`)).toBeNull();
    expect(verifyGoogleAdsState(s, Date.now() + 11 * 60_000)).toBeNull();
    const url = new URL(googleAdsAuthorizeUrl("https://app.example/api/google-ads/callback", s, ENV));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/adwords openid email");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.example/api/google-ads/callback");
    expect(() => googleAdsAuthorizeUrl("x", s, {})).toThrow(/isn't set up/);
    const idToken = `e30.${Buffer.from(JSON.stringify({ email: "ads@asr.example" })).toString("base64url")}.sig`;
    expect(idTokenEmail(idToken)).toBe("ads@asr.example");
    expect(idTokenEmail("nope")).toBeNull();
  });

  it("API calls send login-customer-id and no developer token unless one is still configured", async () => {
    clearGoogleAccessTokens();
    const g = google();
    await new GoogleAdsClient("refresh-1", { fetch: g.fetch, loginCustomerId: "999-000-1111" }).searchStream(USD_ACC, googleAdsQuery("campaign", "2026-12-01", "2026-12-01"));
    const call = g.calls.find((c) => c.url.includes(":searchStream"))!;
    expect(call.url).toBe(`https://googleads.googleapis.com/v26/customers/${USD_ACC}/googleAds:searchStream`);
    expect(call.headers).toMatchObject({ authorization: "Bearer ya29.fake", "login-customer-id": MCC });
    expect(call.headers["developer-token"]).toBeUndefined();
    await new GoogleAdsClient("refresh-1", { fetch: g.fetch, env: { ...ENV, GOOGLE_ADS_DEVELOPER_TOKEN: "dev", GOOGLE_ADS_API_VERSION: "v27" } }).searchStream(USD_ACC, "SELECT customer.id FROM customer ");
    const last = g.calls.at(-1)!;
    expect(last.url).toContain("/v27/");
    expect(last.headers["developer-token"]).toBe("dev");
    // The access token is cached: one token call for both requests.
    expect(g.calls.filter((c) => c.url.includes("oauth2")).length).toBe(1);
  });

  it("combined spend only adds the same currency", () => {
    expect(combinedAdSpend("INR", [{ currency: "INR", spend: 100 }, { currency: "USD", spend: 9 }], [{ currency: "inr", cost: 50 }], { meta: 30000, google: 15000 })).toEqual({ currency: "INR", meta: 100, google: 50, total: 150, blendedRoas: 3 });
    expect(combinedAdSpend("INR", [{ currency: "USD", spend: 9 }], [], { meta: 0, google: 0 })).toBeNull();
  });
});

describe("sync and reports", () => {
  let t: TestDb;
  let owner: string;
  let admin: string;
  let reporter: string;
  let agencyId: string;
  let subA: string;
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
  const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
  const NOW = new Date("2026-12-20T06:00:00Z");

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    admin = await t.createUser("admin@example.com");
    reporter = await t.createUser("reports@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
    await t.admin.execute(sql`update sub_accounts set management = 'self' where id = ${subA}::uuid`);
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: subA, agencyId, userId: reporter, role: "user", modules: ["reporting", "contacts", "payments", "calendars"] },
      { subAccountId: subA, agencyId, userId: admin, role: "admin" },
    ]);
    await t.admin.insert(googleAdsConnections).values({ agencyId, encryptedRefreshToken: encryptSecret("agency-refresh"), tokenHint: "resh", loginCustomerId: MCC, managerName: "ASR MCC" });
  });
  afterAll(async () => {
    await t?.cleanup();
  });
  beforeEach(() => clearGoogleAccessTokens());

  it("the agency links its MCC's client accounts; a client admin can't link through the MCC", async () => {
    const g = google();
    const usd = await as(owner, (tx) => linkGoogleAdsAccount(tx, { agencyId, subAccountId: subA, customerId: USD_ACC, source: "agency", userId: owner }, { fetch: g.fetch }));
    expect(usd).toMatchObject({ customerId: USD_ACC, accountName: "US Clinic", currency: "USD", loginCustomerId: MCC, source: "agency" });
    await as(owner, (tx) => linkGoogleAdsAccount(tx, { agencyId, subAccountId: subA, customerId: "444-555-6666", source: "agency", userId: owner }, { fetch: g.fetch }));
    await expect(as(owner, (tx) => linkGoogleAdsAccount(tx, { agencyId, subAccountId: subA, customerId: "1231231234", source: "agency", userId: owner }, { fetch: g.fetch }))).rejects.toThrow(/isn't under/);
    await expect(as(admin, (tx) => linkGoogleAdsAccount(tx, { agencyId, subAccountId: subA, customerId: USD_ACC, source: "agency", userId: admin }, { fetch: g.fetch }))).rejects.toThrow(/Connect Google Ads permission/);
    expect((await as(reporter, (tx) => listGoogleAdsLinkedAccounts(tx, subA))).length).toBe(0); // no Google Ads module
    expect((await as(admin, (tx) => listGoogleAdsLinkedAccounts(tx, subA))).map((a) => a.customerId).sort()).toEqual([USD_ACC, INR_ACC].sort());
  });

  it("syncs the recent days and one backfill step; Performance Max is stored per campaign", async () => {
    const g = google();
    const r = await runGoogleAdsInsightsSync(run, { fetch: g.fetch, now: NOW, limit: 10, backfillDays: 10 });
    expect(r).toMatchObject({ accounts: 2, failed: 0, rateLimited: false });
    const searches = g.calls.filter((c) => c.url.includes(":searchStream")).map((c) => (JSON.parse(c.body) as { query: string }).query.match(/BETWEEN '([\d-]+)' AND '([\d-]+)'/)!.slice(1).join(".."));
    expect(new Set(searches)).toEqual(new Set(["2026-12-18..2026-12-20", "2026-12-11..2026-12-17"]));
    const states = await t.admin.select().from(googleAdsInsightsSync);
    expect(states.every((s) => s.backfillDoneAt && s.backfilledFrom === "2026-12-11")).toBe(true);
    // Fresh now: nothing due.
    expect((await runGoogleAdsInsightsSync(run, { fetch: g.fetch, now: NOW })).accounts).toBe(0);
  });

  it("totals per currency, never added together, with YouTube spend and views", async () => {
    const range = { since: "2026-12-18", until: "2026-12-20" };
    const totals = await as(admin, (tx) => googleAdsTotals(tx, subA, range));
    const usd = totals.groups.find((x) => x.currency === "USD")!;
    const inr = totals.groups.find((x) => x.currency === "INR")!;
    expect(totals.groups).toHaveLength(2);
    expect(usd.cost).toBeCloseTo(3 * (10 + 5 + 7));
    expect(usd.videoCost).toBeCloseTo(15);
    expect(usd.videoViews).toBe(1500);
    expect(usd.viewRate).toBeCloseTo(25);
    expect(usd.cpv).toBeCloseTo(0.01);
    expect(usd.p25).toBeCloseTo(50);
    expect(inr.cost).toBeCloseTo(30);
    expect(inr.conversions).toBeCloseTo(7.5);
    expect(totals.syncedAt).not.toBeNull();
    // Reporting reads them too (the strip); without either module, nothing.
    expect((await as(reporter, (tx) => googleAdsTotals(tx, subA, range))).groups).toHaveLength(2);
    // The YouTube filter keeps only the video campaign.
    const video = await as(admin, (tx) => googleAdsTotals(tx, subA, range, { channel: "video" }));
    expect(video.groups.map((x) => [x.currency, x.cost])).toEqual([["USD", 15]]);
  });

  it("drills down campaign → ad group → ad", async () => {
    const range = { since: "2026-12-18", until: "2026-12-20" };
    const campaigns = await as(admin, (tx) => googleAdsBreakdown(tx, subA, range, { customerIds: [USD_ACC] }));
    expect(campaigns.map((c) => [c.campaignName, c.channelType, c.metrics.cost])).toEqual([
      ["Search Leads", "SEARCH", 30],
      ["PMax", "PERFORMANCE_MAX", 21],
      ["YouTube Awareness", "VIDEO", 15],
    ]);
    const groups = await as(admin, (tx) => googleAdsBreakdown(tx, subA, range, { level: "ad_group", campaignId: "41", customerIds: [USD_ACC] }));
    expect(groups.map((x) => [x.adGroupId, x.adGroupName])).toEqual([["42", "Viewers"]]);
    const ads = await as(admin, (tx) => googleAdsBreakdown(tx, subA, range, { level: "ad", campaignId: "41", adGroupId: "42" }));
    expect(ads).toHaveLength(1);
    expect(ads[0]).toMatchObject({ adId: "43", adName: "Clinic tour", status: "PAUSED" });
    expect(ads[0]!.metrics.views).toBe(1500);
    const pmaxAds = await as(admin, (tx) => googleAdsBreakdown(tx, subA, range, { level: "ad", campaignId: "31" }));
    expect(pmaxAds.map((a) => googleAdLabel(a))).toEqual(["Whole campaign (no ads reported)"]);
  });

  it("a revoked sign-in or Google's rate limit holds the account back; numbers already saved stay", async () => {
    await t.admin.update(googleAdsInsightsSync).set({ syncedAt: new Date("2026-12-01T00:00:00Z") });
    const limited = await runGoogleAdsInsightsSync(run, { fetch: google({ rateLimited: true }).fetch, now: NOW, limit: 10 });
    expect(limited).toMatchObject({ rateLimited: true, failed: 1 });
    clearGoogleAccessTokens();
    await t.admin.update(googleAdsInsightsSync).set({ retryAt: null });
    const revoked = await runGoogleAdsInsightsSync(run, { fetch: google({ revoked: true }).fetch, now: NOW, limit: 10 });
    expect(revoked.failed).toBe(2);
    const states = await t.admin.select().from(googleAdsInsightsSync);
    expect(states.every((s) => /expired or was revoked/.test(s.error ?? "") && s.retryAt! > new Date())).toBe(true);
    expect((await as(admin, (tx) => googleAdsTotals(tx, subA, { since: "2026-12-18", until: "2026-12-20" }))).groups).toHaveLength(2);
  });

  it("a client's own sign-in links its own accounts; a new sign-in unlinks what it no longer sees", async () => {
    const g = google();
    // The client's sign-in opens the MCC, so it sees the two client accounts under it.
    const seen = await as(admin, (tx) => saveClientGoogleAdsLogin(tx, { agencyId, subAccountId: subA, userId: admin }, { refreshToken: "client-refresh", email: "c@client.example" }, { fetch: g.fetch }));
    expect(seen).toBe(2);
    expect((await t.admin.select().from(googleAdsLinks))[0]).toMatchObject({ googleEmail: "c@client.example", tokenHint: "resh" });
    // Already linked through the agency: a duplicate is refused.
    await expect(as(admin, (tx) => linkGoogleAdsAccount(tx, { agencyId, subAccountId: subA, customerId: USD_ACC, source: "client", userId: admin }, { fetch: g.fetch }))).rejects.toThrow(/already linked/);
    await t.admin.delete(googleAdsAccounts).where(eq(googleAdsAccounts.customerId, INR_ACC));
    const own = await as(admin, (tx) => linkGoogleAdsAccount(tx, { agencyId, subAccountId: subA, customerId: INR_ACC, source: "client", userId: admin }, { fetch: g.fetch }));
    expect(own).toMatchObject({ source: "client", loginCustomerId: MCC });
  });

  it("CRM results from Google ads by touch, and the strip's costs in the orders' currency", async () => {
    const [p] = await t.admin.insert(products).values({ agencyId, subAccountId: subA, name: "Course", amount: 100000, currency: "INR" } as never).returning();
    const [fromGoogle] = await t.admin.insert(contacts).values({ agencyId, subAccountId: subA, firstName: "G", customFields: { first_gclid: "abc", gclid: "abc" }, createdAt: new Date("2026-12-19T06:00:00Z") } as never).returning();
    await t.admin.insert(contacts).values({ agencyId, subAccountId: subA, firstName: "YT", customFields: { first_utm_source: "YouTube" }, createdAt: new Date("2026-12-19T06:00:00Z") } as never);
    await t.admin.insert(contacts).values({ agencyId, subAccountId: subA, firstName: "Meta", customFields: { first_fbclid: "x" }, createdAt: new Date("2026-12-19T06:00:00Z") } as never);
    await t.admin.insert(orders).values({ id: randomUUID(), agencyId, subAccountId: subA, productId: p!.id, productName: "Course", contactId: fromGoogle!.id, amount: 300000, currency: "INR", provider: "razorpay", providerRef: "g1", status: "paid", paidAt: new Date("2026-12-19T07:00:00Z") } as never);
    const range = { since: "2026-12-18", until: "2026-12-20" };
    const crm = await as(reporter, (tx) => googleAdsCrm(tx, subA, range, "first", "INR"));
    expect(crm).toMatchObject({ leadsFromAds: 2, salesFromAds: 1, customersFromAds: 1, revenueFromAds: 300000 });
    // The INR account was linked again above (its numbers went with the unlink): sync everything once more.
    await t.admin.update(googleAdsInsightsSync).set({ retryAt: null, syncedAt: null });
    expect((await runGoogleAdsInsightsSync(run, { fetch: google().fetch, now: NOW, limit: 10, backfillDays: 3 })).failed).toBe(0);
    const totals = await as(reporter, (tx) => googleAdsTotals(tx, subA, range));
    const f = googleAdsFunnel(crm, totals.groups);
    expect(f.spend?.currency).toBe("INR");
    expect(f.otherSpend.map((x) => x.currency)).toEqual(["USD"]);
    expect(f.costPerLead).toBeCloseTo(15);
    expect(f.trueRoas).toBeCloseTo(3000 / 30);
  });
});
