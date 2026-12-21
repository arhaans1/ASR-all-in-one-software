import { claritySettings, claritySnapshots, pages, subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  buildTrackingParts,
  CLARITY_DAILY_CAP,
  ClarityError,
  clarityHeatmapsUrl,
  clarityMetricsFrom,
  clarityProjectUrl,
  clarityRecordingsUrl,
  clarityReport,
  clarityRetryMinutes,
  claritySnippet,
  createAgency,
  createSubAccount,
  decryptSecret,
  disconnectClarity,
  fetchClarityInsights,
  getClaritySettings,
  parseClarityInsights,
  publishedPageTracking,
  runClaritySync,
  saveClaritySettings,
  syncClarityAccount,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const PROJECT = "abcd1234ef";
const TOKEN = "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.test-token-WXYZ";

/** An answer shaped like Clarity's project-live-insights (numbers as strings, as it sends them). */
const SAMPLE = [
  { metricName: "Traffic", information: [{ totalSessionCount: "1200", totalBotSessionCount: "40", distantUserCount: "950", PagesPerSessionPercentage: 2.5 }] },
  { metricName: "ScrollDepth", information: [{ averageScrollDepth: 63.2 }] },
  { metricName: "EngagementTime", information: [{ totalTime: "180", activeTime: "75" }] },
  { metricName: "DeadClickCount", information: [{ sessionsCount: "1200", sessionsWithMetricPercentage: 12.5, subTotal: "310" }] },
  { metricName: "RageClickCount", information: [{ sessionsCount: "1200", sessionsWithMetricPercentage: 3.1, subTotal: "52" }] },
  { metricName: "QuickbackClick", information: [{ sessionsCount: "1200", sessionsWithMetricPercentage: 7, subTotal: "90" }] },
  { metricName: "ExcessiveScroll", information: [{ sessionsCount: "1200", sessionsWithMetricPercentage: 1.2, subTotal: "15" }] },
  { metricName: "ScriptErrorCount", information: [{ sessionsCount: "1200", sessionsWithMetricPercentage: 0.5, subTotal: "8" }] },
  { metricName: "ErrorClickCount", information: [{ sessionsCount: "1200", sessionsWithMetricPercentage: 0.2, subTotal: "3" }] },
  { metricName: "PopularPages", information: [{ url: "https://smile.example/offer", visitsCount: "700" }, { url: "https://smile.example/", visitsCount: "900" }] },
  { metricName: "Device", information: [{ name: "Mobile", sessionsCount: "800" }, { name: "PC", sessionsCount: "380" }, { name: "Tablet", sessionsCount: "20" }] },
  { metricName: "Browser", information: [{ name: "Chrome", sessionsCount: "1000" }] },
  { metricName: "OS", information: [{ name: "Android", sessionsCount: "700" }] },
  { metricName: "Country", information: [{ name: "India", sessionsCount: "1100" }] },
  { metricName: "SomethingNew", information: [{ x: 1 }] },
];

describe("the Clarity script", () => {
  it("is Microsoft's snippet for a project id of letters and digits; anything else gives nothing", () => {
    const s = claritySnippet(PROJECT);
    expect(s).toContain(`"clarity","script","${PROJECT}"`);
    expect(s).toContain("https://www.clarity.ms/tag/");
    for (const bad of ["", "abc", "abcd1234ef\"><script>alert(1)</script>", "abcd-1234", "abcd 1234", "a".repeat(25), "abcd1234é", null, undefined]) expect(claritySnippet(bad as string)).toBe("");
    expect(clarityProjectUrl(PROJECT)).toBe(`https://clarity.microsoft.com/projects/view/${PROJECT}`);
    expect(clarityHeatmapsUrl(PROJECT)).toBe(`https://clarity.microsoft.com/projects/view/${PROJECT}/heatmaps`);
    expect(clarityRecordingsUrl(PROJECT)).toBe(`https://clarity.microsoft.com/projects/view/${PROJECT}/impressions`);
    expect(clarityProjectUrl("x/../../evil")).toBe("https://clarity.microsoft.com/");
  });

  it("goes into the <head> on the client's own domains, after the pixel and GA4, once, never on the app's addresses", () => {
    const tr = { pixelId: "123456789012", ga4Id: "G-TEST12345", clarityId: PROJECT, siteHead: "<!--site-->", siteBody: "", funnelHead: "", funnelBody: "" };
    const { head } = buildTrackingParts(tr, { headCode: "<!--page-->" });
    const at = (s: string) => head.indexOf(s);
    expect(at(`"clarity","script","${PROJECT}"`)).toBeGreaterThan(at("G-TEST12345"));
    expect(at("<!--site-->")).toBeGreaterThan(at(`"clarity","script","${PROJECT}"`));
    expect(at("<!--page-->")).toBeGreaterThan(at("<!--site-->"));
    // App addresses (/p/...) where people are signed in: the pixel only. Website pages off a client domain: no Clarity.
    expect(buildTrackingParts(tr, {}, [], { pixelOnly: true }).head).not.toContain("clarity");
    expect(buildTrackingParts(tr, {}, [], { clarity: false }).head).not.toContain("clarity");
    // Pasted by hand already (either spacing): not twice.
    for (const pasted of [`<script>(...)(window,document,"clarity","script","${PROJECT}");</script>`, `<script>(...)(window, document, "clarity", "script", "${PROJECT}");</script>`]) {
      const h = buildTrackingParts({ ...tr, siteHead: pasted }).head;
      expect(h.split(PROJECT).length - 1).toBe(1);
    }
    // A bad id never reaches the page, even if the database handed one over.
    expect(buildTrackingParts({ ...tr, clarityId: 'x"></script><script>alert(1)' }).head).not.toContain("alert(1)");
    expect(buildTrackingParts({ ...tr, clarityId: 'x"></script><script>alert(1)' }).head).not.toContain("clarity");
  });
});

describe("Clarity's export API", () => {
  it("reads an answer: strings as numbers, either users field, shares averaged, top pages and devices sorted", () => {
    const m = parseClarityInsights(SAMPLE);
    expect(m).toMatchObject({ sessions: 1200, botSessions: 40, users: 950, pagesPerSession: 2.5, scrollDepth: 63.2, totalTime: 180, activeTime: 75 });
    expect(m.deadClicks).toEqual({ count: 310, sessions: 1200, percent: 12.5 });
    expect(m.rageClicks.percent).toBe(3.1);
    expect(m.quickBacks).toEqual({ count: 90, sessions: 1200, percent: 7 });
    expect(m.excessiveScroll.count).toBe(15);
    expect(m.scriptErrors.count).toBe(8);
    expect(m.pages).toEqual([
      { url: "https://smile.example/", visits: 900 },
      { url: "https://smile.example/offer", visits: 700 },
    ]);
    expect(m.devices.map((d) => d.name)).toEqual(["Mobile", "PC", "Tablet"]);
    expect(m.countries).toEqual([{ name: "India", sessions: 1100 }]);
    // The field Clarity's docs spell distinctUserCount.
    expect(parseClarityInsights([{ metricName: "Traffic", information: [{ totalSessionCount: 5, distinctUserCount: 4 }] }]).users).toBe(4);
    // Missing metrics: counts are 0, averages unknown.
    const empty = parseClarityInsights([]);
    expect(empty).toMatchObject({ sessions: 0, users: 0, pagesPerSession: null, scrollDepth: null, deadClicks: { count: 0, sessions: 0, percent: null }, pages: [] });
    for (const bad of [null, {}, "[]", 42]) expect(() => parseClarityInsights(bad)).toThrow(ClarityError);
    // Junk inside: no negative counts, no control characters in names.
    const junk = parseClarityInsights([{ metricName: "Device", information: [{ name: "Mo\u0000bile", sessionsCount: "-5" }, "x", null] }]);
    expect(junk.devices).toEqual([{ name: "Mobile", sessions: 0 }]);
  });

  it("reads a stored snapshot back, filling what an older one lacks", () => {
    const m = parseClarityInsights(SAMPLE);
    expect(clarityMetricsFrom(JSON.parse(JSON.stringify(m)))).toEqual(m);
    expect(clarityMetricsFrom({ sessions: 3 })).toMatchObject({ sessions: 3, users: 0, rageClicks: { count: 0, sessions: 0, percent: null }, devices: [] });
    expect(clarityMetricsFrom(null).sessions).toBe(0);
  });

  it("calls project-live-insights with the Bearer token and tells a refused token from Clarity's own limit", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const answer = (status: number, body: unknown = SAMPLE) =>
      (async (input: string | URL | Request, init?: RequestInit) => {
        seen.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
        return Response.json(body, { status });
      }) as typeof fetch;
    expect(await fetchClarityInsights(TOKEN, { fetch: answer(200), numOfDays: 2 })).toEqual(SAMPLE);
    expect(seen[0]).toEqual({ url: "https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=2", auth: `Bearer ${TOKEN}` });
    const code = (p: Promise<unknown>) => p.then(() => "ok", (e: ClarityError) => e.code);
    expect(await code(fetchClarityInsights(TOKEN, { fetch: answer(401) }))).toBe("token");
    expect(await code(fetchClarityInsights(TOKEN, { fetch: answer(403) }))).toBe("token");
    expect(await code(fetchClarityInsights(TOKEN, { fetch: answer(429) }))).toBe("rate_limited");
    expect(await code(fetchClarityInsights(TOKEN, { fetch: answer(503) }))).toBe("network");
    expect(await code(fetchClarityInsights(TOKEN, { fetch: answer(400) }))).toBe("invalid");
    expect(await code(fetchClarityInsights(TOKEN, { fetch: (async () => Promise.reject(new Error("down"))) as typeof fetch }))).toBe("network");
    expect(await fetchClarityInsights(TOKEN, { fetch: answer(200), base: "http://mock.test/clarity/" })).toEqual(SAMPLE);
    expect(seen.at(-1)!.url).toBe("http://mock.test/clarity/project-live-insights?numOfDays=1");
  });

  it("waits a day after a refused token, until past midnight UTC after Clarity's limit, a few hours otherwise", () => {
    const now = new Date("2026-12-21T20:00:00Z");
    expect(clarityRetryMinutes(new ClarityError("x", "token"), now)).toBe(1440);
    expect(clarityRetryMinutes(new ClarityError("x", "rate_limited"), now)).toBe(4 * 60 + 15);
    expect(clarityRetryMinutes(new ClarityError("x", "rate_limited"), new Date("2026-12-21T23:59:00Z"))).toBe(60);
    expect(clarityRetryMinutes(new ClarityError("x", "invalid"), now)).toBe(360);
    expect(clarityRetryMinutes(new ClarityError("x", "network"), now)).toBe(180);
  });
});

describe("Clarity settings, sync and report (database)", () => {
  let t: TestDb;
  let owner: string;
  let clientAdmin: string;
  let reporter: string;
  let outsider: string;
  let agencyId: string;
  let sub: string;
  let sub2: string;
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
  const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
  const scope = (userId: string, s = sub) => ({ agencyId, subAccountId: s, userId });
  let calls = 0;
  let status = 200;
  const fake = (async () => {
    calls += 1;
    return Response.json(status === 200 ? SAMPLE : { error: "no" }, { status });
  }) as typeof fetch;
  const settingsRow = (s = sub) => t.admin.select().from(claritySettings).where(eq(claritySettings.subAccountId, s)).then((r) => r[0]);
  /** Moves the account's sync clocks back, as if time had passed. */
  const age = (hours: number, s = sub) =>
    t.admin.execute(
      sql`update clarity_settings set synced_at = synced_at - make_interval(hours => ${hours}), last_attempt_at = last_attempt_at - make_interval(hours => ${hours}), last_manual_at = last_manual_at - make_interval(hours => ${hours}), retry_at = null where sub_account_id = ${s}::uuid`,
    );

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    clientAdmin = await t.createUser("admin@example.com");
    reporter = await t.createUser("reports@example.com");
    outsider = await t.createUser("other@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
    sub2 = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Second clinic" }));
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: sub, agencyId, userId: clientAdmin, role: "admin" },
      { subAccountId: sub, agencyId, userId: reporter, role: "user", modules: ["reporting"] },
      { subAccountId: sub, agencyId, userId: outsider, role: "user", modules: ["contacts"] },
    ]);
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it("admins save the project; the token is stored encrypted with its hint and hash, and nobody can read it back", async () => {
    await expect(as(clientAdmin, (tx) => saveClaritySettings(tx, scope(clientAdmin), { projectId: "abc" }))).rejects.toThrow(/6 to 24 letters/);
    await expect(as(clientAdmin, (tx) => saveClaritySettings(tx, scope(clientAdmin), { projectId: 'abcd1234"><script>' }))).rejects.toThrow(/6 to 24 letters/);
    await expect(as(clientAdmin, (tx) => saveClaritySettings(tx, scope(clientAdmin), { projectId: PROJECT, token: "short" }))).rejects.toThrow(/doesn't look like/);
    await expect(as(reporter, (tx) => saveClaritySettings(tx, scope(reporter), { projectId: PROJECT, token: TOKEN }))).rejects.toThrow(/Only admins/);

    const saved = await as(clientAdmin, (tx) => saveClaritySettings(tx, scope(clientAdmin), { projectId: PROJECT, token: TOKEN }));
    expect(saved).toMatchObject({ projectId: PROJECT, enabled: true, tokenHint: "WXYZ", syncedAt: null });
    expect(saved).not.toHaveProperty("encryptedToken");
    const row = (await settingsRow())!;
    expect(row.encryptedToken).not.toContain(TOKEN);
    expect(decryptSecret(row.encryptedToken!)).toBe(TOKEN);
    expect(row.tokenKey).toBe(createHash("sha256").update(TOKEN).digest("hex"));
    expect(row.createdBy).toBe(clientAdmin);
    // The token columns can't be selected by anyone signed in, even the admin who saved them.
    for (const who of [clientAdmin, owner, reporter]) {
      expect(await as(who, (tx) => tx.execute(sql`select encrypted_token from clarity_settings`)).catch((e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code)).toBe("42501");
      expect(await as(who, (tx) => tx.execute(sql`select token_key from clarity_settings`)).catch((e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code)).toBe("42501");
    }
    // Reporting reads the settings (no token); people without it, or outside the account, see nothing.
    expect(await as(reporter, (tx) => getClaritySettings(tx, sub))).toMatchObject({ projectId: PROJECT, tokenHint: "WXYZ" });
    expect(await as(outsider, (tx) => getClaritySettings(tx, sub))).toBeNull();
    expect(await as(clientAdmin, (tx) => getClaritySettings(tx, sub2))).toBeNull();
    // A save without a token keeps the saved one.
    await as(owner, (tx) => saveClaritySettings(tx, scope(owner), { projectId: PROJECT, enabled: true }));
    expect(decryptSecret((await settingsRow())!.encryptedToken!)).toBe(TOKEN);
    // Nobody signed in reaches the sync functions or the call counts.
    for (const q of [sql`select * from app.clarity_sync_due(5)`, sql`select * from app.clarity_sync_claim(${sub}::uuid, true)`, sql`select app.clarity_sync_save(${sub}::uuid, ${PROJECT}, '{}'::jsonb)`, sql`select * from clarity_api_usage`])
      expect(await as(clientAdmin, (tx) => tx.execute(q)).catch((e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code)).toBe("42501");
  });

  it("the sync reads Clarity once, saves today's snapshot, and the daily run then leaves it alone", async () => {
    expect((await run((tx) => tx.execute<{ sub_account_id: string }>(sql`select * from app.clarity_sync_due(10)`))).map((r) => r.sub_account_id)).toEqual([sub]);
    expect(await runClaritySync(run, { fetch: fake })).toEqual({ accounts: 1, failed: 0 });
    expect(calls).toBe(1);
    const report = await as(reporter, (tx) => clarityReport(tx, sub, PROJECT));
    expect(report.latest?.metrics).toMatchObject({ sessions: 1200, users: 950, deadClicks: { percent: 12.5 } });
    expect(report.history).toHaveLength(1);
    expect((await settingsRow())!.syncedAt).not.toBeNull();
    // Fresh: the daily run asks nothing more today.
    expect(await runClaritySync(run, { fetch: fake })).toEqual({ accounts: 0, failed: 0 });
    expect(await syncClarityAccount(run, sub, { fetch: fake })).toEqual({ status: "fresh" });
    expect(calls).toBe(1);
    // Snapshots: Reporting reads them, nobody else; nobody signed in writes them.
    expect(await as(outsider, (tx) => tx.select().from(claritySnapshots))).toEqual([]);
    expect(await as(owner, (tx) => tx.insert(claritySnapshots).values({ agencyId, subAccountId: sub, projectId: PROJECT, day: "2026-01-01", metrics: {} })).catch((e: { cause?: { code?: string } }) => e.cause?.code)).toBe("42501");
  });

  it("a person's Refresh: once an hour per account, and never more than the daily cap per token", async () => {
    expect(await syncClarityAccount(run, sub, { manual: true, fetch: fake })).toEqual({ status: "ok" });
    expect(calls).toBe(2);
    const cool = await syncClarityAccount(run, sub, { manual: true, fetch: fake });
    expect(cool.status).toBe("cooldown");
    expect(cool.status === "cooldown" && cool.waitSeconds).toBeGreaterThan(3000);
    expect(calls).toBe(2);
    // The same snapshot day is replaced, not added.
    expect(await t.admin.select().from(claritySnapshots).where(eq(claritySnapshots.subAccountId, sub))).toHaveLength(1);

    // The cap counts the token's calls, across accounts: a second account with the same token shares it.
    await as(owner, (tx) => saveClaritySettings(tx, scope(owner, sub2), { projectId: "zz99yy88xx", token: TOKEN }));
    for (let i = 2; i < CLARITY_DAILY_CAP; i++) {
      await age(2);
      expect(await syncClarityAccount(run, sub, { manual: true, fetch: fake })).toEqual({ status: "ok" });
    }
    expect(calls).toBe(CLARITY_DAILY_CAP);
    await age(2);
    const quota = await syncClarityAccount(run, sub, { manual: true, fetch: fake });
    expect(quota.status).toBe("quota");
    expect(await syncClarityAccount(run, sub2, { fetch: fake })).toMatchObject({ status: "quota" });
    expect(calls).toBe(CLARITY_DAILY_CAP);
    // Saving the same token again doesn't start a new count.
    await as(owner, (tx) => saveClaritySettings(tx, scope(owner, sub2), { projectId: "zz99yy88xx", token: TOKEN }));
    expect(await syncClarityAccount(run, sub2, { fetch: fake })).toMatchObject({ status: "quota" });
    expect(Number((await t.admin.execute<{ calls: number }>(sql`select calls from clarity_api_usage`))[0]!.calls)).toBe(CLARITY_DAILY_CAP);
    // A new token (say, the old one was wrong) is tested at once: its own count, and no hour to wait.
    await as(clientAdmin, (tx) => saveClaritySettings(tx, scope(clientAdmin), { projectId: PROJECT, token: `${TOKEN}-new` }));
    expect(await syncClarityAccount(run, sub, { manual: true, fetch: fake })).toEqual({ status: "ok" });
    expect(calls).toBe(CLARITY_DAILY_CAP + 1);
    expect((await syncClarityAccount(run, sub, { manual: true, fetch: fake })).status).toBe("cooldown");
  });

  it("a failure keeps the numbers, shows the error and waits; a new project starts over and forgets the old numbers", async () => {
    await t.admin.execute(sql`delete from clarity_api_usage`);
    status = 401;
    await age(30, sub2);
    expect(await syncClarityAccount(run, sub2, { fetch: fake })).toMatchObject({ status: "error", message: expect.stringMatching(/refused the API token/) });
    const failed = (await settingsRow(sub2))!;
    expect(failed.error).toMatch(/refused the API token/);
    expect(failed.retryAt!.getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
    expect((await run((tx) => tx.execute<{ sub_account_id: string }>(sql`select * from app.clarity_sync_due(10)`))).map((r) => r.sub_account_id)).not.toContain(sub2);
    status = 200;

    // Another project on the first account: the old project's numbers go, and the sync starts over.
    expect(await t.admin.select().from(claritySnapshots).where(eq(claritySnapshots.subAccountId, sub))).toHaveLength(1);
    await as(clientAdmin, (tx) => saveClaritySettings(tx, scope(clientAdmin), { projectId: "newproj123" }));
    expect(await t.admin.select().from(claritySnapshots).where(eq(claritySnapshots.subAccountId, sub))).toEqual([]);
    expect((await settingsRow())!).toMatchObject({ syncedAt: null, error: null, retryAt: null });
    // A save for a project the account no longer has is dropped.
    expect((await run((tx) => tx.execute<{ ok: boolean }>(sql`select app.clarity_sync_save(${sub}::uuid, ${PROJECT}, '{"sessions":1}'::jsonb) as ok`)))[0]!.ok).toBe(false);
    expect(await run((tx) => tx.execute(sql`select app.clarity_sync_save(${sub}::uuid, 'newproj123', '[1]'::jsonb)`)).catch((e: { cause?: { code?: string } }) => e.cause?.code)).toBe("22023");
  });

  it("published pages get the Clarity id only while it's on; disconnecting removes the token and the numbers", async () => {
    const content = { theme: { primaryColor: "#000000", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [] };
    const [page] = await as(owner, (tx) => tx.insert(pages).values({ agencyId, subAccountId: sub, title: "Offer", slug: "offer", content, publishedContent: content, publishedAt: new Date() }).returning());
    const tracking = () => withAnon(t.admin, (tx) => publishedPageTracking(tx, page!.id));
    expect((await tracking())?.clarityId).toBe("newproj123");
    await as(clientAdmin, (tx) => saveClaritySettings(tx, scope(clientAdmin), { projectId: "newproj123", enabled: false }));
    expect((await tracking())?.clarityId).toBeUndefined();
    await as(clientAdmin, (tx) => saveClaritySettings(tx, scope(clientAdmin), { projectId: "newproj123", enabled: true }));
    // The column's check stops a bad id even past the app's own check.
    expect(await t.admin.execute(sql`update clarity_settings set project_id = 'x"><script>' where sub_account_id = ${sub}::uuid`).catch((e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code)).toBe("23514");

    await run((tx) => tx.execute(sql`select app.clarity_sync_save(${sub}::uuid, 'newproj123', '{"sessions":5}'::jsonb)`));
    await expect(as(reporter, (tx) => disconnectClarity(tx, sub))).rejects.toThrow();
    await as(clientAdmin, (tx) => disconnectClarity(tx, sub));
    expect(await settingsRow()).toBeUndefined();
    expect(await t.admin.select().from(claritySnapshots).where(eq(claritySnapshots.subAccountId, sub))).toEqual([]);
    expect((await tracking())?.clarityId).toBeUndefined();
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'clarity_settings'`);
    expect(audited[0]!.n).toBeGreaterThan(2);
  });
});
