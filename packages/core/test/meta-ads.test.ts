import { metaConnections, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  AdsError,
  buildAdsReport,
  clearMetaCache,
  configFromLink,
  createAgency,
  createSubAccount,
  detectResultEvents,
  getMetaLink,
  listAdAccounts,
  MetaClient,
  metaClientFor,
  metaConnectionStatus,
  normalizeAccountId,
  presetRange,
  agencyMetaClient,
  listAgencyMetaLinks,
  removeClientMetaToken,
  saveClientMetaToken,
  MANAGED_META_DENIED,
  clientMetaAccess,
  saveMetaConnection,
  saveMetaLink,
  selectionFrom,
  type AdsConfig,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const TOKEN = "EAAB" + "x".repeat(60);
const act = "act_1234567";
const a = (type: string, value: number) => ({ action_type: type, value: String(value) });

/** A tiny fake of the Graph API: three ad sets (purchase, custom conversion, landing page views). */
function fakeGraph(log: string[] = []): typeof fetch {
  const adsets = [
    { id: "as1", optimization_goal: "OFFSITE_CONVERSIONS", promoted_object: { custom_event_type: "PURCHASE" } },
    { id: "as2", optimization_goal: "OFFSITE_CONVERSIONS", promoted_object: { custom_conversion_id: "999" } },
    { id: "as3", optimization_goal: "LANDING_PAGE_VIEWS" },
  ];
  const adsetRow = (id: string, spend: number, actions: object[], values: object[] = []) => ({ adset_id: id, campaign_id: id === "as3" ? "c2" : "c1", spend: String(spend), actions, action_values: values });
  const current = [adsetRow("as1", 1000, [a("purchase", 4), a("landing_page_view", 50)], [a("purchase", 8000)]), adsetRow("as2", 500, [a("offsite_conversion.custom.999", 3)], [a("offsite_conversion.custom.999", 3000)]), adsetRow("as3", 200, [a("landing_page_view", 40)])];
  const previous = [adsetRow("as1", 800, [a("purchase", 2)], [a("purchase", 4000)])];
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v[\d.]+\//, "");
    const p = (k: string) => url.searchParams.get(k);
    log.push(`${path}?level=${p("level") ?? ""}&filtering=${p("filtering") ?? ""}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url.searchParams.get("access_token") || !String(url).startsWith("https://graph.facebook.com/")) return json({ error: { message: "bad" } }, 400);
    if (path === "me/adaccounts") return json({ data: [{ id: act, name: "Dr Mehta Ads", currency: "INR", account_status: 1, business: { name: "Dr Mehta" } }] });
    if (path === act) return json({ name: "Dr Mehta Ads", currency: "INR", timezone_name: "Asia/Kolkata" });
    if (path === `${act}/adsets`) return json({ data: adsets });
    if (path === `${act}/customconversions`) return json({ data: [{ id: "999", name: "Webinar sale", custom_event_type: "PURCHASE" }] });
    if (path === `${act}/insights`) {
      const range = JSON.parse(p("time_range") ?? "{}") as { since?: string };
      const isPrev = range.since === "2025-11-01";
      const rows = isPrev ? previous : current;
      const filter = JSON.parse(p("filtering") ?? "[]") as { field: string; value: string[] }[];
      const ids = filter.find((f) => f.field === "adset.id")?.value;
      const scoped = ids ? rows.filter((r) => ids.includes(r.adset_id)) : rows;
      const sum = (k: "spend") => scoped.reduce((s, r) => s + Number(r[k]), 0);
      const lpv = scoped.reduce((s, r) => s + Number((r.actions as { action_type: string; value: string }[]).find((x) => x.action_type === "landing_page_view")?.value ?? 0), 0);
      const accountRow = { spend: String(sum("spend")), impressions: "10000", reach: "8000", cpm: "170", inline_link_clicks: "300", actions: [a("landing_page_view", lpv)], date_start: range.since };
      switch (p("level")) {
        case "adset":
          return json({ data: p("time_increment") ? scoped.map((r) => ({ ...r, date_start: range.since })) : scoped });
        case "account":
          return json({ data: [accountRow] });
        case "campaign":
          return json({ data: [{ campaign_id: "c1", campaign_name: "Sales", ...accountRow }] });
        case "ad":
          return json({ data: [{ ad_id: "ad1", ad_name: "Video 1", adset_id: "as1", adset_name: "Broad", campaign_name: "Sales", spend: "1000", actions: [a("purchase", 4)], action_values: [a("purchase", 8000)] }] });
      }
    }
    if (path === "ad1") return json({ creative: { id: "cr1" }, preview_shareable_link: "https://fb.me/p" });
    if (path === "cr1") return json({ image_url: "https://img.example/1.jpg", object_type: "VIDEO", video_id: "v1" });
    return json({ error: { code: 100, message: `unknown ${path}` } }, 400);
  }) as typeof fetch;
}

const base: AdsConfig = { accountId: act, mode: "auto", standard: true, customConversions: [], campaignFilter: null };
const sel = { preset: "custom" as const, since: "2025-12-01", until: "2025-12-30" };

beforeEach(() => clearMetaCache());

describe("meta ads report", () => {
  it("normalises ad account ids and date selections", () => {
    expect(normalizeAccountId(" act_1234567 ")).toBe(act);
    expect(normalizeAccountId("1234567")).toBe(act);
    expect(normalizeAccountId("act_12")).toBeNull();
    const now = new Date("2025-12-15T20:00:00Z"); // 16 Dec, 1:30am in India
    expect(presetRange("last_7d", now)).toEqual({ preset: "last_7d", since: "2025-12-09", until: "2025-12-15" });
    expect(presetRange("last_month", now)).toEqual({ preset: "last_month", since: "2025-11-01", until: "2025-11-30" });
    expect(selectionFrom({ since: "2025-12-10", until: "2025-12-01" }, now).preset).toBe("last_30d");
  });

  it("matches Ads Manager: each ad set counts its own result", async () => {
    const r = await buildAdsReport(new MetaClient(TOKEN, null, fakeGraph()), base, sel, "team");
    expect(r.totals).toMatchObject({ spend: 1700, results: 4 + 3 + 40, revenue: 11000, lpv: 90, cpm: 170 });
    expect(r.showRoas).toBe(true);
    expect(r.breakdown.map((b) => [b.label, b.count])).toEqual([["Landing page views", 40], ["Purchases", 4], ["Webinar sale", 3]]);
    expect(r.previousRange).toEqual({ since: "2025-11-01", until: "2025-11-30" });
    expect(r.previous).toMatchObject({ spend: 800, results: 2, revenue: 4000 });
    expect(r.daily).toHaveLength(30);
    expect(r.ads![0]).toMatchObject({ name: "Video 1", results: 4, thumbnail: "https://img.example/1.jpg", isVideo: true });
    expect(r.ads![0]!.managerUrl).toContain("act=1234567");
    expect(r.campaignCount).toBe(2);
  });

  it("two renders of the same report at once share one set of Meta requests", async () => {
    const log: string[] = [];
    const client = new MetaClient(TOKEN, null, fakeGraph(log));
    const [one, two] = await Promise.all([buildAdsReport(client, base, sel, "team"), buildAdsReport(client, base, sel, "team")]);
    expect(two).toBe(one);
    const once = log.length;
    clearMetaCache();
    log.length = 0;
    await buildAdsReport(client, base, sel, "team");
    expect(log.length).toBe(once);
    // A failed load isn't kept: the next render asks Meta again.
    clearMetaCache();
    let fail = true;
    const flaky = new MetaClient(TOKEN, null, (async (input: string | URL | Request, init?: RequestInit) => {
      if (fail) return new Response(JSON.stringify({ error: { message: "Temporary", code: 2 } }), { status: 500 });
      return fakeGraph()(input, init);
    }) as typeof fetch);
    await expect(buildAdsReport(flaky, base, sel, "team")).rejects.toThrow();
    fail = false;
    await expect(buildAdsReport(flaky, base, sel, "team")).resolves.toMatchObject({ totals: { spend: 1700 } });
  });

  it("Sales mode counts only purchase ad sets (plus chosen custom conversions) and asks Meta for just those", async () => {
    const log: string[] = [];
    const client = new MetaClient(TOKEN, null, fakeGraph(log));
    let r = await buildAdsReport(client, { ...base, mode: "purchase" }, sel, "team");
    expect(r.totals).toMatchObject({ spend: 1000, results: 4, revenue: 8000, roas: 8 });
    expect(log.some((l) => l.includes("level=account") && l.includes("as1") && !l.includes("as2"))).toBe(true);
    r = await buildAdsReport(client, { ...base, mode: "purchase", customConversions: ["999"] }, sel, "team");
    expect(r.totals).toMatchObject({ spend: 1500, results: 7, revenue: 11000 });
    // Appointments with no booking ad sets → zero, no ROAS.
    r = await buildAdsReport(client, { ...base, mode: "schedule" }, sel, "team");
    expect(r.totals).toMatchObject({ spend: 0, results: 0, roas: null });
  });

  it("hides media-buying detail from clients", async () => {
    const r = await buildAdsReport(new MetaClient(TOKEN, null, fakeGraph()), { ...base, campaignFilter: "Sales" }, sel, "client");
    expect(r.totals.cpm).toBeNull();
    expect(r.totals.reach).toBe(0);
    expect(r.campaignFilter).toBeNull();
    expect(r.ads![0]!.managerUrl).toBe("");
  });

  it("detects what the account optimises for, and maps Meta errors to plain messages", async () => {
    const found = await detectResultEvents(new MetaClient(TOKEN, null, fakeGraph()), act, null, new Date("2025-12-31T06:00:00Z"));
    expect(found.map((f) => f.key)).toEqual(["std:PURCHASE", "cc:999", "goal:LANDING_PAGE_VIEWS"]);
    const expired = (async () => new Response(JSON.stringify({ error: { code: 190, message: "expired" } }), { status: 400 })) as unknown as typeof fetch;
    const err = await listAdAccounts(new MetaClient(TOKEN, null, expired), true).catch((e) => e);
    expect(err).toBeInstanceOf(AdsError);
    expect(err.code).toBe("token");
  });

  it("keeps each agency's cached data separate", async () => {
    const one = await listAdAccounts(new MetaClient(TOKEN, null, fakeGraph()));
    const other = (async () => new Response(JSON.stringify({ data: [] }))) as unknown as typeof fetch;
    expect(one).toHaveLength(1);
    expect(await listAdAccounts(new MetaClient(TOKEN + "y", null, other))).toEqual([]);
  });
});

// ── Stored token and links ─────────────────────────────────────────────────────────────

let t: TestDb;
let owner: string;
let staff: string;
let client: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  client = await t.createUser("client@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dr Mehta" }));
  // Client admins connect Meta and link ad accounts only on self-managed accounts (docs/META_ADS.md "Managed accounts").
  await t.admin.execute(sql`update sub_accounts set management = 'self' where id = ${subAccountId}::uuid`);
  const { agencyMembers } = await import("@asr/db");
  await t.admin.insert(agencyMembers).values({ agencyId, userId: staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: client, role: "user", modules: ["onboarding", "meta_ads"] },
    { subAccountId, agencyId, userId: outsider, role: "user", modules: ["contacts"] },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("meta connection and links", () => {
  it("owners save the token after Meta accepts it; it is encrypted and never readable through the API", async () => {
    await expect(as(staff, (tx) => saveMetaConnection(tx, { agencyId, userId: staff }, { token: TOKEN, appSecret: "" }, fakeGraph()))).rejects.toThrow("Ask your agency owner for the Connect Meta permission");
    expect(await as(owner, (tx) => saveMetaConnection(tx, { agencyId, userId: owner }, { token: TOKEN, appSecret: "" }, fakeGraph()))).toBe(1);
    expect(await as(staff, (tx) => metaConnectionStatus(tx, agencyId))).toMatchObject({ tokenHint: "xxxx" });
    const [stored] = await t.admin.select().from(metaConnections);
    expect(stored!.encryptedToken).not.toContain("EAAB");
    await expect(as(owner, (tx) => tx.execute(sql`select encrypted_token from meta_connections`))).rejects.toThrow();
  });

  it("people with the Meta Ads module get a client for their account's ad results; others don't", async () => {
    expect(await as(client, (tx) => metaClientFor(tx, subAccountId, fakeGraph()))).toBeInstanceOf(MetaClient);
    await expect(as(outsider, (tx) => metaClientFor(tx, subAccountId, fakeGraph()))).rejects.toThrow();
    await as(owner, (tx) => saveMetaLink(tx, { agencyId, subAccountId, userId: owner }, { adAccountId: "1234567", accountName: "Dr Mehta Ads", resultType: "purchase", resultEvents: ["standard", "cc:999"], campaignFilter: "" }));
    await expect(as(client, (tx) => saveMetaLink(tx, { agencyId, subAccountId, userId: client }, { adAccountId: "7654321", accountName: "", resultType: "auto", resultEvents: [], campaignFilter: "" }))).rejects.toThrow("Only admins");
    const link = (await as(client, (tx) => getMetaLink(tx, subAccountId)))!;
    expect(configFromLink(link)).toEqual({ accountId: act, mode: "purchase", standard: true, customConversions: ["999"], campaignFilter: null });
    expect(await as(outsider, (tx) => getMetaLink(tx, subAccountId))).toBeNull();
    const mc = (await as(client, (tx) => metaClientFor(tx, subAccountId, fakeGraph())))!;
    const r = await buildAdsReport(mc, configFromLink(link)!, sel, "client");
    expect(r.totals.results).toBe(7);
  });

  it("a client can connect their own Meta token; their dashboard then uses it instead of the agency's", async () => {
    const clientAdmin = await t.createUser("client-admin@example.com");
    await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: clientAdmin, role: "admin" });
    const seen: string[] = [];
    const spy = (inner: typeof fetch) => (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("authorization") ?? "");
      return inner(input, init);
    }) as typeof fetch;
    const CLIENT_TOKEN = "EAAC" + "y".repeat(60);
    await expect(as(client, (tx) => saveClientMetaToken(tx, { agencyId, subAccountId, userId: client }, CLIENT_TOKEN, fakeGraph()))).rejects.toThrow("Only admins");
    expect(await as(clientAdmin, (tx) => saveClientMetaToken(tx, { agencyId, subAccountId, userId: clientAdmin }, CLIENT_TOKEN, fakeGraph()))).toBe(1);
    const link = (await as(clientAdmin, (tx) => getMetaLink(tx, subAccountId)))!;
    // The ad account linked with the agency's connection stays linked (a client account can have several).
    expect(link).toMatchObject({ tokenHint: "yyyy", adAccountId: act });
    await expect(as(clientAdmin, (tx) => tx.execute(sql`select encrypted_token from meta_ad_links`))).rejects.toThrow();

    const mc = (await as(client, (tx) => metaClientFor(tx, subAccountId, spy(fakeGraph()))))!;
    await listAdAccounts(mc, true);
    expect(seen.at(-1)).toBe(`Bearer ${CLIENT_TOKEN}`);
    // The agency page still lists with the agency's own token.
    const ac = (await as(staff, (tx) => agencyMetaClient(tx, agencyId, spy(fakeGraph()))))!;
    await listAdAccounts(ac, true);
    expect(seen.at(-1)).toBe(`Bearer ${TOKEN}`);
    await expect(as(client, (tx) => agencyMetaClient(tx, agencyId, fakeGraph()))).rejects.toThrow();
    expect((await as(staff, (tx) => listAgencyMetaLinks(tx, agencyId))).map((l) => l.subAccountId)).toEqual([subAccountId]);

    // Disconnecting goes back to the agency's token.
    await as(clientAdmin, (tx) => removeClientMetaToken(tx, subAccountId));
    const back = (await as(client, (tx) => metaClientFor(tx, subAccountId, spy(fakeGraph()))))!;
    await listAdAccounts(back, true);
    expect(seen.at(-1)).toBe(`Bearer ${TOKEN}`);
  });

  it("on an account the agency manages, only the agency changes Meta; the client's existing connection is kept", async () => {
    const clientAdmin = (await t.admin.execute<{ id: string }>(sql`select id from auth.users where email = 'client-admin@example.com'`))[0]!.id;
    // The client connected their own Meta while the account was self-managed.
    expect(await as(clientAdmin, (tx) => saveClientMetaToken(tx, { agencyId, subAccountId, userId: clientAdmin }, "EAAC" + "y".repeat(60), fakeGraph()))).toBe(1);
    await t.admin.execute(sql`update sub_accounts set management = 'managed' where id = ${subAccountId}::uuid`);
    try {
      const TOKEN2 = "EAAC" + "z".repeat(60);
      await expect(as(clientAdmin, (tx) => saveClientMetaToken(tx, { agencyId, subAccountId, userId: clientAdmin }, TOKEN2, fakeGraph()))).rejects.toThrow(MANAGED_META_DENIED);
      expect(await as(clientAdmin, (tx) => clientMetaAccess(tx, subAccountId))).toEqual({ managed: true, allowed: false });
      expect(await as(owner, (tx) => clientMetaAccess(tx, subAccountId))).toEqual({ managed: true, allowed: true });
      // Nothing was removed: the client's own connection still reports.
      expect((await as(clientAdmin, (tx) => getMetaLink(tx, subAccountId)))!.tokenHint).toBe("yyyy");
      await expect(as(clientAdmin, (tx) => removeClientMetaToken(tx, subAccountId))).rejects.toThrow(MANAGED_META_DENIED);
      // The agency removes it ("Disconnect client's Meta").
      await as(owner, (tx) => removeClientMetaToken(tx, subAccountId));
      expect((await as(owner, (tx) => getMetaLink(tx, subAccountId)))!.tokenHint).toBeNull();
    } finally {
      await t.admin.execute(sql`update sub_accounts set management = 'self' where id = ${subAccountId}::uuid`);
    }
  });
});

describe("meta client network errors", () => {
  it("says Meta couldn't be reached instead of a raw error", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(listAdAccounts(new MetaClient(TOKEN, null, down), true)).rejects.toThrow("Couldn't reach Meta");
  });
});
