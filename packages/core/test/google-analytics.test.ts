import { gaConnections, gaDailyMetrics, gaLinks, gaSync, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  buildTrackingParts,
  CLIENT_GA_DENIED,
  createAgency,
  createSubAccount,
  encryptSecret,
  exchangeGaCode,
  fetchGaDays,
  formatDuration,
  ga4Snippet,
  gaAuthorizeUrl,
  GaClient,
  gaClientAccess,
  GaError,
  gaPropertyDetails,
  gaRates,
  gaReport,
  gaReportRequests,
  gaRowsFromReports,
  gaSelection,
  getGaLink,
  getSiteGa4MeasurementId,
  linkGaProperty,
  listGaProperties,
  MANAGED_GA_DENIED,
  runGaSync,
  setSiteGa4MeasurementId,
  signGaState,
  unlinkGaProperty,
  verifyGaState,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const env = { GOOGLE_MARKETING_OAUTH_CLIENT_ID: "client-id.apps.googleusercontent.com", GOOGLE_MARKETING_OAUTH_CLIENT_SECRET: "shh" };
Object.assign(process.env, env);

const NOW = new Date("2026-12-20T06:00:00Z"); // 11:30 in India
const days = (since: string, until: string) => {
  const out: string[] = [];
  for (let d = new Date(`${since}T00:00:00Z`); d <= new Date(`${until}T00:00:00Z`); d = new Date(d.getTime() + 86_400_000)) out.push(d.toISOString().slice(0, 10));
  return out;
};
const metric = (...v: number[]) => v.map((value) => ({ value: String(value) }));

/**
 * A fake Google: the token endpoint, the Admin API (two properties, one a roll-up) and the Data API (one row a day per
 * breakdown). `legacy`: an older property that only knows `conversions`. `fail`: every Data API call answers that status.
 */
function google(opts: { legacy?: boolean; fail?: number } = {}) {
  const calls: string[] = [];
  const ranges: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "access-token" });
    if (url.pathname.endsWith("/accountSummaries")) {
      if (!url.searchParams.get("pageToken"))
        return Response.json({
          accountSummaries: [{ account: "accounts/1", displayName: "Smile Dental", propertySummaries: [{ property: "properties/123456", displayName: "Website", propertyType: "PROPERTY_TYPE_ORDINARY" }, { property: "properties/999", displayName: "Roll-up", propertyType: "PROPERTY_TYPE_ROLLUP" }] }],
          nextPageToken: "p2",
        });
      return Response.json({ accountSummaries: [{ account: "accounts/2", displayName: "Another", propertySummaries: [{ property: "properties/777", displayName: "Shop" }] }] });
    }
    if (url.pathname.endsWith("/properties/123456")) return Response.json({ displayName: "Website (GA4)", timeZone: "Asia/Kolkata", currencyCode: "INR" });
    if (url.pathname.endsWith("/properties/123456/dataStreams"))
      return Response.json({ dataStreams: [{ type: "ANDROID_APP_DATA_STREAM" }, { type: "WEB_DATA_STREAM", webStreamData: { measurementId: "G-TEST12345" } }] });
    if (url.pathname.endsWith(":batchRunReports")) {
      if (opts.fail) return Response.json({ error: { status: opts.fail === 429 ? "RESOURCE_EXHAUSTED" : "PERMISSION_DENIED", message: "no" } }, { status: opts.fail });
      const body = JSON.parse(String(init?.body)) as { requests: { dateRanges: { startDate: string; endDate: string }[]; dimensions: { name: string }[]; metrics: { name: string }[] }[] };
      if (opts.legacy && body.requests[0]!.metrics.some((m) => m.name === "keyEvents"))
        return Response.json({ error: { status: "INVALID_ARGUMENT", message: "Field keyEvents is not a valid metric." } }, { status: 400 });
      const { startDate, endDate } = body.requests[0]!.dateRanges[0]!;
      ranges.push(`${startDate}..${endDate}`);
      const dims: Record<string, string[]> = { country: ["India"], region: ["Maharashtra"], city: ["Mumbai"], sessionSource: ["google"], sessionMedium: ["cpc"], sessionCampaignName: ["diwali_offer"], landingPage: ["/offer"], deviceCategory: ["mobile"] };
      return Response.json({
        reports: body.requests.map((r) => ({
          rows: days(startDate, endDate).map((d) => ({
            dimensionValues: [{ value: d.replaceAll("-", "") }, ...r.dimensions.slice(1).map((x) => ({ value: dims[x.name]![0] }))],
            // sessions, totalUsers, newUsers, activeUsers, engagedSessions, userEngagementDuration, keyEvents
            metricValues: metric(100, 80, 30, 75, 60, 4500, 2),
          })),
        })),
      });
    }
    return Response.json({ error: { message: "unexpected" } }, { status: 404 });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls, ranges };
}

describe("Google OAuth", () => {
  it("signs the state for one target and person, for 10 minutes; tampering or expiry fails", () => {
    const s = signGaState({ subAccountId: "11111111-1111-1111-1111-111111111111", userId: "u1" }, 1_000);
    expect(verifyGaState(s, 2_000)).toMatchObject({ subAccountId: "11111111-1111-1111-1111-111111111111", userId: "u1" });
    expect(verifyGaState(s, 1_000 + 11 * 60_000)).toBeNull();
    const [body, sig] = s.split(".");
    const forged = Buffer.from(JSON.stringify({ agencyId: "a", userId: "u1", exp: 9e15, n: "x" })).toString("base64url");
    expect(verifyGaState(`${forged}.${sig}`, 2_000)).toBeNull();
    expect(verifyGaState(`${body}.${sig}x`, 2_000)).toBeNull();
    expect(verifyGaState("junk", 2_000)).toBeNull();
    expect(verifyGaState(signGaState({ agencyId: "a1", userId: "u1" }, 1_000), 2_000)).toMatchObject({ agencyId: "a1" });
  });

  it("asks Google for read-only Analytics with a refresh token", () => {
    const url = new URL(gaAuthorizeUrl("https://app.example.com/api/google-analytics/callback", "st", env));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: env.GOOGLE_MARKETING_OAUTH_CLIENT_ID,
      redirect_uri: "https://app.example.com/api/google-analytics/callback",
      scope: "openid email https://www.googleapis.com/auth/analytics.readonly",
      access_type: "offline",
      prompt: "consent",
      state: "st",
    });
    expect(() => gaAuthorizeUrl("x", "st", {})).toThrow("isn't set up");
  });

  it("swaps the code for tokens; needs the Analytics scope and a refresh token", async () => {
    const idToken = `x.${Buffer.from(JSON.stringify({ email: "me@example.com", sub: "1234567890" })).toString("base64url")}.y`;
    const answer = (body: object, status = 200) => (async () => Response.json(body, { status })) as unknown as typeof fetch;
    const scope = "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/analytics.readonly";
    expect(await exchangeGaCode("c", "r", { env, fetch: answer({ access_token: "a", refresh_token: "r1", scope, id_token: idToken }) })).toEqual({
      accessToken: "a",
      refreshToken: "r1",
      email: "me@example.com",
      googleUserId: "1234567890",
    });
    await expect(exchangeGaCode("c", "r", { env, fetch: answer({ access_token: "a", refresh_token: "r1", scope: "openid email" }) })).rejects.toThrow("See your Google Analytics data");
    await expect(exchangeGaCode("c", "r", { env, fetch: answer({ access_token: "a", scope }) })).rejects.toThrow("lasting connection");
    await expect(exchangeGaCode("c", "r", { env, fetch: answer({ error: "invalid_grant", error_description: "Bad Request" }, 400) })).rejects.toThrow("Google said: Bad Request");
  });

  it("maps Google's errors", async () => {
    const answer = (status: number, err: object) => new GaClient("t", (async () => Response.json({ error: err }, { status })) as unknown as typeof fetch);
    const code = (p: Promise<unknown>) => p.then(() => "ok", (e: unknown) => (e instanceof GaError ? e.code : "other-error"));
    expect(await code(answer(429, { status: "RESOURCE_EXHAUSTED" }).request("https://x"))).toBe("rate_limited");
    expect(await code(answer(401, { status: "UNAUTHENTICATED" }).request("https://x"))).toBe("token");
    expect(await code(answer(403, { status: "PERMISSION_DENIED" }).request("https://x"))).toBe("no_access");
    expect(await code(answer(400, { status: "INVALID_ARGUMENT", message: "bad" }).request("https://x"))).toBe("invalid");
    expect(await code(answer(500, { message: "oops" }).request("https://x"))).toBe("other");
  });

  it("lists ordinary GA4 properties over every page, and reads a property's web stream", async () => {
    const g = google();
    const client = new GaClient("t", g.fetch);
    expect(await listGaProperties(client)).toEqual([
      { propertyId: "777", propertyName: "Shop", accountName: "Another", accountId: "2" },
      { propertyId: "123456", propertyName: "Website", accountName: "Smile Dental", accountId: "1" },
    ]);
    expect(await gaPropertyDetails(client, "123456")).toEqual({ displayName: "Website (GA4)", timeZone: "Asia/Kolkata", currency: "INR", measurementId: "G-TEST12345" });
    // A property without a web stream (or one Google won't describe) just has no Measurement ID.
    expect(await gaPropertyDetails(client, "777")).toEqual({ displayName: null, timeZone: null, currency: null, measurementId: null });
  });
});

describe("GA4 reports", () => {
  it("asks for every breakdown in one batch, and reads the answer as stored rows", () => {
    const requests = gaReportRequests("2026-12-01", "2026-12-03");
    expect(requests).toHaveLength(5);
    expect(requests.map((r) => r.dimensions.map((d: { name: string }) => d.name))).toEqual([
      ["date"],
      ["date", "country", "region", "city"],
      ["date", "sessionSource", "sessionMedium", "sessionCampaignName"],
      ["date", "landingPage"],
      ["date", "deviceCategory"],
    ]);
    expect(requests[0]!.metrics.map((m: { name: string }) => m.name)).toContain("keyEvents");
    expect(gaReportRequests("2026-12-01", "2026-12-03", { conversions: true })[0]!.metrics.map((m: { name: string }) => m.name)).toContain("conversions");
    const rows = gaRowsFromReports([
      { rows: [{ dimensionValues: [{ value: "20261201" }], metricValues: metric(10, 8, 3, 7, 6, 300.5, 1.5) }, { dimensionValues: [{ value: "bad" }], metricValues: metric(1) }] },
      { rows: [{ dimensionValues: [{ value: "20261201" }, { value: "India" }, { value: "Goa" }, { value: "Panaji" }], metricValues: metric(4, 4, 1, 4, 2, 60, 0) }] },
    ]);
    expect(rows).toEqual([
      { date: "2026-12-01", kind: "total", dim1: "", dim2: "", dim3: "", sessions: 10, total_users: 8, new_users: 3, active_users: 7, engaged_sessions: 6, engagement_seconds: 300.5, key_events: 1.5 },
      { date: "2026-12-01", kind: "location", dim1: "India", dim2: "Goa", dim3: "Panaji", sessions: 4, total_users: 4, new_users: 1, active_users: 4, engaged_sessions: 2, engagement_seconds: 60, key_events: 0 },
    ]);
  });

  it("falls back to `conversions` on older properties", async () => {
    const g = google({ legacy: true });
    const rows = await fetchGaDays(new GaClient("t", g.fetch), "123456", "2026-12-01", "2026-12-01");
    expect(rows.filter((r) => r.kind === "total")).toEqual([expect.objectContaining({ date: "2026-12-01", sessions: 100, key_events: 2 })]);
    expect(g.ranges).toEqual(["2026-12-01..2026-12-01"]);
  });

  it("rates, durations and date ranges", () => {
    const totals = { sessions: 200, totalUsers: 150, newUsers: 50, activeUsers: 120, engagedSessions: 130, engagementSeconds: 9000, keyEvents: 4 };
    expect(gaRates(totals)).toMatchObject({ engagementRate: 0.65, bounceRate: 0.35, avgEngagementSeconds: 75 });
    expect(gaRates({ ...totals, sessions: 0, activeUsers: 0 })).toMatchObject({ engagementRate: null, bounceRate: null, avgEngagementSeconds: null });
    expect(formatDuration(75)).toBe("1m 15s");
    expect(formatDuration(9)).toBe("9s");
    expect(formatDuration(null)).toBe("—");
    expect(gaSelection({}, NOW)).toEqual({ preset: "last_30d", since: "2026-11-20", until: "2026-12-19" });
    expect(gaSelection({ range: "last_7d" }, NOW)).toEqual({ preset: "last_7d", since: "2026-12-13", until: "2026-12-19" });
    expect(gaSelection({ range: "last_90d" }, NOW)).toMatchObject({ since: "2026-09-21", until: "2026-12-19" });
    expect(gaSelection({ range: "custom", since: "2026-12-01", until: "2026-12-05" }, NOW)).toEqual({ preset: "custom", since: "2026-12-01", until: "2026-12-05" });
    expect(gaSelection({ range: "custom", since: "2026-12-05", until: "2026-12-01" }, NOW).preset).toBe("last_30d");
    expect(gaSelection({ range: "custom", since: "2024-01-01", until: "2026-12-01" }, NOW).preset).toBe("last_30d");
  });
});

describe("GA4 tag on published pages", () => {
  const tr = { pixelId: null, siteHead: "<!--site-->", siteBody: "", funnelHead: "", funnelBody: "", ga4Id: "G-TEST12345" };
  it("loads gtag.js on the client's own domains, never on the app's addresses", () => {
    expect(ga4Snippet("G-TEST12345")).toContain('src="https://www.googletagmanager.com/gtag/js?id=G-TEST12345"');
    expect(ga4Snippet("G-TEST12345")).toContain("gtag('config','G-TEST12345')");
    expect(ga4Snippet("G-x');alert(1)//")).toBe("");
    const own = buildTrackingParts(tr);
    expect(own.head).toContain("gtag/js?id=G-TEST12345");
    expect(own.head.indexOf("gtag/js")).toBeLessThan(own.head.indexOf("<!--site-->"));
    expect(buildTrackingParts(tr, {}, [], { pixelOnly: true }).head).toBe("");
    expect(buildTrackingParts(tr, {}, [], { ga4: false }).head).not.toContain("gtag");
    expect(buildTrackingParts({ ...tr, ga4Id: "UA-123-1" }).head).not.toContain("gtag");
  });

  it("doesn't load it twice when the head code already does", () => {
    const head = `<script async src="https://www.googletagmanager.com/gtag/js?id=G-TEST12345"></script>`;
    const parts = buildTrackingParts({ ...tr, siteHead: head });
    expect(parts.head.split("gtag/js?id=G-TEST12345")).toHaveLength(2);
  });
});

describe("GA4 linking, sync and reading (database)", () => {
  let t: TestDb;
  let owner: string;
  let clientAdmin: string;
  let reporter: string;
  let agencyId: string;
  let sub: string;
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
  const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
  const scope = (userId: string) => ({ agencyId, subAccountId: sub, userId });

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    clientAdmin = await t.createUser("admin@example.com");
    reporter = await t.createUser("reports@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: sub, agencyId, userId: clientAdmin, role: "admin" },
      { subAccountId: sub, agencyId, userId: reporter, role: "user", modules: ["reporting"] },
    ]);
    await t.admin.insert(gaConnections).values({ agencyId, encryptedRefreshToken: encryptSecret("agency-refresh"), googleEmail: "agency@example.com" });
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it("a managed account's admins can't link; the agency links a property it can see and reads its Measurement ID", async () => {
    const g = google();
    expect(await as(clientAdmin, (tx) => gaClientAccess(tx, sub))).toEqual({ allowed: false, managed: true });
    await expect(as(clientAdmin, (tx) => linkGaProperty(tx, scope(clientAdmin), { propertyId: "123456", source: "agency" }, new GaClient("t", g.fetch)))).rejects.toThrow(MANAGED_GA_DENIED);
    await expect(as(owner, (tx) => linkGaProperty(tx, scope(owner), { propertyId: "555", source: "agency" }, new GaClient("t", g.fetch)))).rejects.toThrow("can't see that GA4 property");
    await expect(as(owner, (tx) => linkGaProperty(tx, scope(owner), { propertyId: "123456", source: "client" }, new GaClient("t", g.fetch)))).rejects.toThrow("Connect Google Analytics first");
    const link = await as(owner, (tx) => linkGaProperty(tx, scope(owner), { propertyId: "properties/123456", source: "agency" }, new GaClient("t", g.fetch)));
    expect(link).toMatchObject({ source: "agency", propertyId: "123456", propertyName: "Website (GA4)", accountName: "Smile Dental", timeZone: "Asia/Kolkata", currency: "INR", measurementId: "G-TEST12345" });
    expect(await as(reporter, (tx) => getGaLink(tx, sub))).toMatchObject({ propertyId: "123456" });
    // The site's own ID (Pages → Tracking) overrides it; admins set it without the custom-code permission.
    await as(clientAdmin, (tx) => setSiteGa4MeasurementId(tx, scope(clientAdmin), " g-site4567 "));
    expect(await as(clientAdmin, (tx) => getSiteGa4MeasurementId(tx, sub))).toBe("G-SITE4567");
    await expect(as(clientAdmin, (tx) => setSiteGa4MeasurementId(tx, scope(clientAdmin), "UA-12345-1"))).rejects.toThrow("G-XXXXXXXXXX");
    await expect(as(reporter, (tx) => setSiteGa4MeasurementId(tx, scope(reporter), "G-OTHER123"))).rejects.toThrow();
    await as(clientAdmin, (tx) => setSiteGa4MeasurementId(tx, scope(clientAdmin), ""));
    expect(await as(clientAdmin, (tx) => getSiteGa4MeasurementId(tx, sub))).toBeNull();
  });

  it("syncs recent days, then backfills, with the agency's token; Reporting reads totals and breakdowns", async () => {
    const g = google();
    const first = await runGaSync(run, { fetch: g.fetch, now: NOW, backfillDays: 10 });
    expect(first).toMatchObject({ accounts: 1, failed: 0, rateLimited: false });
    expect(g.ranges).toEqual(["2026-12-18..2026-12-20", "2026-12-11..2026-12-17"]);
    const [state] = await t.admin.select().from(gaSync).where(eq(gaSync.subAccountId, sub));
    expect(state).toMatchObject({ propertyId: "123456", error: null });
    expect(state!.backfillDoneAt).not.toBeNull();
    // Just synced and backfilled: nothing is due.
    expect(await runGaSync(run, { fetch: g.fetch, now: NOW, backfillDays: 10 })).toMatchObject({ accounts: 0 });

    const report = await as(reporter, (tx) => gaReport(tx, sub, "123456", { since: "2026-12-11", until: "2026-12-20" }));
    expect(report.totals).toMatchObject({ sessions: 1000, totalUsers: 800, newUsers: 300, activeUsers: 750, engagedSessions: 600, keyEvents: 20, engagementRate: 0.6 });
    expect(report.totals.bounceRate).toBeCloseTo(0.4);
    expect(report.totals.avgEngagementSeconds).toBe(60);
    expect(report.previous.sessions).toBe(0);
    expect(report.days).toHaveLength(10);
    expect(report.days[0]).toEqual({ day: "2026-12-11", sessions: 100, users: 80, keyEvents: 2 });
    expect(report.countries).toEqual([expect.objectContaining({ dim1: "India", sessions: 1000 })]);
    expect(report.cities).toEqual([expect.objectContaining({ dim1: "India", dim2: "Maharashtra", dim3: "Mumbai" })]);
    expect(report.sources).toEqual([expect.objectContaining({ dim1: "google", dim2: "cpc" })]);
    expect(report.campaigns).toEqual([expect.objectContaining({ dim3: "diwali_offer", keyEvents: 20 })]);
    expect(report.landingPages).toEqual([expect.objectContaining({ dim1: "/offer" })]);
    expect(report.devices).toEqual([expect.objectContaining({ dim1: "mobile" })]);
    expect(report.sync.syncedAt).toBeInstanceOf(Date);
    // Without Reporting: nothing.
    expect((await as(clientAdmin, (tx) => gaReport(tx, sub, "123456", { since: "2026-12-11", until: "2026-12-20" }))).totals.sessions).toBe(1000); // admins have every module
    const outsider = await t.createUser("outsider@example.com");
    expect((await as(outsider, (tx) => gaReport(tx, sub, "123456", { since: "2026-12-11", until: "2026-12-20" }))).totals.sessions).toBe(0);
  });

  it("a refused property keeps its numbers and waits; a quota error stops the run", async () => {
    await t.admin.update(gaSync).set({ syncedAt: new Date(Date.now() - 2 * 3_600_000) }).where(eq(gaSync.subAccountId, sub));
    const denied = await runGaSync(run, { fetch: google({ fail: 403 }).fetch, now: NOW, backfillDays: 10 });
    expect(denied).toMatchObject({ accounts: 0, failed: 1, rateLimited: false });
    const [state] = await t.admin.select().from(gaSync).where(eq(gaSync.subAccountId, sub));
    expect(state!.error).toContain("Viewer access");
    expect(state!.retryAt!.getTime()).toBeGreaterThan(Date.now() + 5 * 3_600_000);
    expect((await t.admin.select({ n: sql<number>`count(*)::int` }).from(gaDailyMetrics).where(eq(gaDailyMetrics.subAccountId, sub)))[0]!.n).toBeGreaterThan(0);

    await t.admin.update(gaSync).set({ retryAt: null }).where(eq(gaSync.subAccountId, sub));
    const limited = await runGaSync(run, { fetch: google({ fail: 429 }).fetch, now: NOW, backfillDays: 10 });
    expect(limited).toMatchObject({ failed: 1, rateLimited: true });

    // Without the agency's connection there's nothing to sync with.
    await t.admin.update(gaSync).set({ retryAt: null }).where(eq(gaSync.subAccountId, sub));
    await t.admin.delete(gaConnections).where(eq(gaConnections.agencyId, agencyId));
    const g = google();
    expect(await runGaSync(run, { fetch: g.fetch, now: NOW, backfillDays: 10 })).toMatchObject({ failed: 1 });
    expect(g.calls).toEqual([]);
    expect((await t.admin.select({ e: gaSync.error }).from(gaSync).where(eq(gaSync.subAccountId, sub)))[0]!.e).toContain("isn't connected");
  });

  it("only the listed accounts sync on a page open; unlinking forgets the numbers", async () => {
    expect(await runGaSync(run, { subAccountIds: [] })).toEqual({ accounts: 0, rows: 0, failed: 0, rateLimited: false });
    await expect(as(reporter, (tx) => unlinkGaProperty(tx, sub))).rejects.toThrow(MANAGED_GA_DENIED);
    await t.admin.execute(sql`update sub_accounts set management = 'self' where id = ${sub}::uuid`);
    await expect(as(reporter, (tx) => unlinkGaProperty(tx, sub))).rejects.toThrow(CLIENT_GA_DENIED);
    await as(clientAdmin, (tx) => unlinkGaProperty(tx, sub));
    expect(await t.admin.select().from(gaLinks).where(eq(gaLinks.subAccountId, sub))).toEqual([]);
    expect(await t.admin.select().from(gaDailyMetrics).where(eq(gaDailyMetrics.subAccountId, sub))).toEqual([]);
    expect(await t.admin.select().from(gaSync).where(eq(gaSync.subAccountId, sub))).toEqual([]);
  });
});
