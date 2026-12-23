import { mediaAssets, metaAdAccounts, metaAdLaunches, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMetaAdAccount,
  adsetUpdateParams,
  campaignUpdateParams,
  createAgency,
  createMetaAd,
  createMetaAdset,
  createSubAccount,
  fromMinorUnits,
  libraryVideoTitle,
  listLiveMetaAds,
  listLiveMetaAdsets,
  listLiveMetaCampaigns,
  mergeTargeting,
  metaAdsetCreateInput,
  metaTargetingUpdateInput,
  newAdsetParams,
  saveMetaConnection,
  setMetaObjectStatus,
  toMinorUnits,
  updateMetaAdset,
  updateMetaCampaign,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://proj.supabase.test";

const TOKEN = "EAAB" + "m".repeat(60);
const ACT = "act_1234567";
const ACT2 = "act_2222222";
const FOREIGN = "act_9999999"; // the same agency's token sees it, but it's linked to another client account

type Call = { method: string; path: string; params: Record<string, string> };
let calls: Call[] = [];
type Handler = (c: Call) => { status?: number; body: unknown };
/** A fake Graph API (and media storage): handlers keyed "METHOD path". */
function graph(handlers: Record<string, Handler | unknown>) {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host !== "graph.facebook.com") return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    const method = init?.method ?? "GET";
    const params = Object.fromEntries(method === "GET" ? url.searchParams : new URLSearchParams(String(init?.body ?? "")));
    const c: Call = { method, path: url.pathname.replace(/^\/v[\d.]+\//, ""), params };
    calls.push(c);
    const h = handlers[`${method} ${c.path}`];
    if (h === undefined) return Response.json({ error: { message: `Unsupported get request for ${c.path}`, code: 100, error_subcode: 33 } }, { status: 400 });
    const r = typeof h === "function" ? (h as Handler)(c) : { body: h };
    return Response.json(r.body, { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
}
const posts = () => calls.filter((c) => c.method === "POST");
const post = (path: string) => posts().find((c) => c.path === path)!.params;
const refuse = (code: number, message: string): Handler => () => ({ status: 400, body: { error: { code, message } } });

const cbo = { id: "100", account_id: "1234567", name: "Made in Ads Manager", objective: "OUTCOME_TRAFFIC", status: "PAUSED", effective_status: "PAUSED", daily_budget: "50000", budget_remaining: "12345", spend_cap: "922337203685478", bid_strategy: "LOWEST_COST_WITHOUT_CAP", buying_type: "AUCTION", special_ad_categories: [] };
const abo = { ...cbo, id: "101", daily_budget: undefined, bid_strategy: undefined };
const TARGETING = {
  geo_locations: { countries: ["IN"], location_types: ["home", "recent"] },
  excluded_geo_locations: { regions: [{ key: "1" }] },
  custom_audiences: [{ id: "77", name: "Buyers" }],
  age_min: 25,
  age_max: 50,
  age_range: [25, 50],
  genders: [2],
  publisher_platforms: ["facebook", "audience_network"],
  facebook_positions: ["feed"],
  audience_network_positions: ["classic"],
  targeting_automation: { advantage_audience: 0 },
};
const cboSet = { id: "200", account_id: "1234567", campaign_id: "100", name: "Women", status: "PAUSED", effective_status: "PAUSED", daily_budget: "0", lifetime_budget: "0", optimization_goal: "LINK_CLICKS", billing_event: "IMPRESSIONS", targeting: TARGETING, campaign: cbo };
const aboSet = { ...cboSet, id: "201", campaign_id: "101", daily_budget: "30000", bid_strategy: "LOWEST_COST_WITHOUT_CAP", campaign: abo };
const liveAd = {
  id: "300",
  account_id: "1234567",
  adset_id: "200",
  campaign_id: "100",
  name: "Reel 1",
  status: "PAUSED",
  effective_status: "DISAPPROVED",
  issues_info: [{ level: "AD", error_code: 1, error_summary: "Rejected", error_message: "Text problem" }],
  tracking_specs: [{ "action.type": ["offsite_conversion"], fb_pixel: ["9"] }],
  creative: { id: "400", thumbnail_url: "https://t.example/1.jpg", object_story_spec: { page_id: "111", instagram_user_id: "222", link_data: { link: "https://x.example", message: "Hi", name: "Head", call_to_action: { type: "SIGN_UP" } } } },
};
const base = (extra: Record<string, unknown> = {}) =>
  graph({
    [`GET ${ACT}`]: { currency: "INR" },
    [`GET ${ACT2}`]: { currency: "JPY" },
    "GET 100": cbo,
    "GET 101": abo,
    "GET 200": cboSet,
    "GET 201": aboSet,
    "GET 300": liveAd,
    // Another client's, readable with the agency's token.
    "GET 900": { ...cbo, id: "900", account_id: "9999999" },
    "GET 901": { ...cboSet, id: "901", account_id: "9999999" },
    "GET 902": { ...liveAd, id: "902", account_id: "9999999" },
    ...Object.fromEntries(["100", "101", "200", "201", "300", "900", "901", "902"].map((id) => [`POST ${id}`, { success: true }])),
    [`POST ${ACT}/adimages`]: { images: { bytes: { hash: "HASH1" } } },
    [`POST ${ACT}/adsets`]: { id: "250" },
    [`POST ${ACT}/adcreatives`]: { id: "450" },
    [`POST ${ACT}/ads`]: { id: "350" },
    ...extra,
  });

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let sub: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => as(owner, fn);
const runMember = <T>(fn: (tx: UserTx) => Promise<T>) => as(member, fn);
const image = () => `${sub}/social/photo.jpg`;
const video = () => `${sub}/social/clip.mp4`;
const adInput = () => ({ name: "New ad", format: "image" as const, mediaPath: image(), primaryText: "Book now", headline: "Free consult", url: "https://drmehta.example/consult" });
const adsetInput = { name: "Men 30+", optimizationGoal: "LINK_CLICKS", locations: { countries: ["IN"] }, ageMin: 30, gender: "male" as const, placements: { mode: "automatic" as const } };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-live" }));
  sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dr Mehta" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: sub, agencyId, userId: member, role: "user", modules: ["meta_ads"] });
  const accounts = { data: [ACT, ACT2, FOREIGN].map((id) => ({ id, name: id, currency: "INR", account_status: 1 })) };
  await run((tx) => saveMetaConnection(tx, { agencyId, userId: owner }, { token: TOKEN, appSecret: "" }, graph({ "GET me/adaccounts": accounts })));
  const link = (subAccountId: string, adAccountId: string, currency: string) => run((tx) => addMetaAdAccount(tx, { agencyId, subAccountId, userId: owner }, { adAccountId, accountName: adAccountId, currency, source: "agency" }));
  await link(sub, ACT, "INR");
  await link(sub, ACT2, "JPY");
  await link(otherSub, FOREIGN, "INR");
  await t.admin.update(metaAdAccounts).set({ pageId: "111", pageName: "Dr Mehta", instagramUserId: "222" }).where(eq(metaAdAccounts.adAccountId, ACT));
  await t.admin.insert(mediaAssets).values([
    { agencyId, subAccountId: sub, folder: "social", name: "photo.jpg", path: image(), mime: "image/jpeg", sizeBytes: 1000 },
    { agencyId, subAccountId: sub, folder: "social", name: "clip.mp4", path: video(), mime: "video/mp4", sizeBytes: 5000 },
  ]);
});
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(() => {
  calls = [];
});

describe("currency", () => {
  it("converts to Meta's minor units and back, whole units for currencies without cents", () => {
    for (const [amount, currency, minor] of [[750.5, "INR", 75050], [19.99, "USD", 1999], [1000, "JPY", 1000], [50000, "IDR", 50000]] as const) {
      expect(toMinorUnits(amount, currency)).toBe(minor);
      expect(fromMinorUnits(minor, currency)).toBe(amount);
    }
  });

  it("sends a budget in the units of the ad account the campaign is in", async () => {
    await updateMetaCampaign(run, sub, "100", { dailyBudget: 750.5 }, {}, { fetch: base() });
    expect(post("100")).toEqual({ daily_budget: "75050" });
    calls = [];
    await updateMetaCampaign(run, sub, "110", { lifetimeBudget: 9000, spendCap: null }, {}, { fetch: base({ "GET 110": { ...cbo, id: "110", account_id: "2222222" }, "POST 110": { success: true } }) });
    expect(post("110")).toEqual({ lifetime_budget: "9000", spend_cap: "922337203685478" });
  });

  it("falls back to the saved currency, and never guesses one", async () => {
    const noCurrency = base({ [`GET ${ACT}`]: {} });
    await t.admin.update(metaAdAccounts).set({ currency: "JPY" }).where(eq(metaAdAccounts.adAccountId, ACT));
    await updateMetaCampaign(run, sub, "100", { dailyBudget: 700 }, {}, { fetch: noCurrency });
    expect(post("100").daily_budget).toBe("700");
    calls = [];
    await t.admin.update(metaAdAccounts).set({ currency: null }).where(eq(metaAdAccounts.adAccountId, ACT));
    await expect(updateMetaCampaign(run, sub, "100", { dailyBudget: 700 }, {}, { fetch: noCurrency })).rejects.toThrow("currency");
    expect(posts()).toEqual([]);
    await t.admin.update(metaAdAccounts).set({ currency: "INR" }).where(eq(metaAdAccounts.adAccountId, ACT));
  });
});

describe("live lists", () => {
  it("lists campaigns made in Ads Manager with amounts in the account's currency, filtered and paged", async () => {
    const f = base({ [`GET ${ACT}/campaigns`]: { data: [cbo, { ...abo, issues_info: [{ level: "CAMPAIGN", error_message: "No payment method" }] }], paging: { cursors: { after: "CUR" }, next: `https://graph.facebook.com/x?access_token=${TOKEN}` } } });
    const page = await listLiveMetaCampaigns(runMember, sub, { status: ["ACTIVE", "PAUSED"], limit: 2, after: "PREV" }, { fetch: f });
    expect(page).toMatchObject({ adAccountId: ACT, currency: "INR", nextCursor: "CUR" });
    expect(page.rows[0]).toMatchObject({ id: "100", budget_level: "campaign", daily_budget: 500, lifetime_budget: null, budget_remaining: 123.45, spend_cap: null });
    expect(page.rows[1]).toMatchObject({ budget_level: "adset", daily_budget: null, issues_info: [{ message: "No payment method" }] });
    expect(calls.find((c) => c.path === `${ACT}/campaigns`)!.params).toMatchObject({ effective_status: '["ACTIVE","PAUSED"]', limit: "2", after: "PREV" });
    expect(JSON.stringify(page)).not.toContain(TOKEN);
  });

  it("lists a campaign's ad sets and an ad set's ads", async () => {
    const f = base({ "GET 100/adsets": { data: [cboSet] }, "GET 200/ads": { data: [liveAd] } });
    const sets = await listLiveMetaAdsets(run, sub, { campaignId: "100" }, { fetch: f });
    expect(sets.rows[0]).toMatchObject({ id: "200", campaign_id: "100", budget_level: "campaign", daily_budget: null, targeting: TARGETING });
    expect(sets.nextCursor).toBeNull();
    const ads = await listLiveMetaAds(run, sub, { adsetId: "200" }, { fetch: f });
    expect(ads.rows[0]).toMatchObject({
      id: "300",
      adset_id: "200",
      effective_status: "DISAPPROVED",
      creative: { id: "400", title: "Head", body: "Hi", page_id: "111", instagram_user_id: "222", link: "https://x.example", call_to_action: "SIGN_UP" },
      issues_info: [{ message: "Text problem" }],
    });
    await expect(listLiveMetaAds(run, sub, { adsetId: "200", campaignId: "100" }, { fetch: f })).rejects.toThrow("not both");
  });
});

describe("ownership and permissions", () => {
  it("refuses another client's objects even though the agency's token can read them", async () => {
    const deps = { fetch: base({ "GET 900/adsets": { data: [cboSet] }, "GET 901/ads": { data: [liveAd] } }) };
    const attempts = [
      () => setMetaObjectStatus(run, sub, { kind: "campaign", id: "900", status: "ACTIVE" }, deps),
      () => setMetaObjectStatus(run, sub, { kind: "adset", id: "901", status: "ACTIVE" }, deps),
      () => setMetaObjectStatus(run, sub, { kind: "ad", id: "902", status: "PAUSED" }, deps),
      () => updateMetaCampaign(run, sub, "900", { dailyBudget: 1 }, {}, deps),
      () => updateMetaAdset(run, sub, "901", { name: "x" }, {}, deps),
      () => createMetaAdset(run, sub, "900", { adset: adsetInput }, {}, deps),
      () => createMetaAd(run, sub, "901", { ad: adInput() }, {}, deps),
      () => listLiveMetaAdsets(run, sub, { campaignId: "900" }, deps),
      () => listLiveMetaAds(run, sub, { adsetId: "901" }, deps),
    ];
    for (const attempt of attempts) await expect(attempt()).rejects.toThrow(/No (campaign|ad set|ad) with id 90\d was found in the ad accounts linked/);
    expect(posts()).toEqual([]);
    expect(calls.some((c) => /\/(adsets|ads)$/.test(c.path))).toBe(false);
    // It is that other client account's own.
    await setMetaObjectStatus(run, otherSub, { kind: "campaign", id: "900", status: "PAUSED" }, deps);
    expect(post("900")).toEqual({ status: "PAUSED" });
  });

  it("refuses an ad account that isn't linked, or an object of another linked one than asked for", async () => {
    await expect(updateMetaCampaign(run, sub, "900", { name: "x" }, { adAccountId: FOREIGN }, { fetch: base() })).rejects.toThrow("isn't linked");
    expect(calls).toEqual([]);
    await expect(updateMetaCampaign(run, sub, "100", { name: "x" }, { adAccountId: ACT2 }, { fetch: base() })).rejects.toThrow(`was found in ad account ${ACT2}`);
    expect(posts()).toEqual([]);
  });

  it("refuses ids that aren't numbers before calling Meta", async () => {
    for (const id of ["100/adsets", "../me", "me", ACT]) await expect(setMetaObjectStatus(run, sub, { kind: "campaign", id, status: "PAUSED" }, { fetch: base() })).rejects.toThrow("Not a Meta id");
    expect(calls).toEqual([]);
  });

  it("changes need meta_ads.launch in the database; the module is enough to look", async () => {
    const deps = { fetch: base({ [`GET ${ACT}/adsets`]: { data: [aboSet] } }) };
    expect((await listLiveMetaAdsets(runMember, sub, {}, deps)).rows).toHaveLength(1);
    calls = [];
    await expect(setMetaObjectStatus(runMember, sub, { kind: "ad", id: "300", status: "ACTIVE" }, deps)).rejects.toThrow("permission");
    await expect(updateMetaCampaign(runMember, sub, "100", { dailyBudget: 1 }, {}, deps)).rejects.toThrow("permission");
    await expect(createMetaAd(runMember, sub, "200", { ad: adInput() }, {}, deps)).rejects.toThrow("permission");
    expect(calls).toEqual([]);
  });
});

describe("status", () => {
  it("changes only the object asked for and says when a parent is still paused", async () => {
    let on = false;
    const f = base({ "GET 300": () => ({ body: { ...liveAd, effective_status: on ? "ADSET_PAUSED" : "PAUSED" } }), "POST 300": () => ((on = true), { body: { success: true } }) });
    const r = await setMetaObjectStatus(run, sub, { kind: "ad", id: "300", status: "ACTIVE" }, { fetch: f });
    expect(posts().map((c) => [c.path, c.params])).toEqual([["300", { status: "ACTIVE" }]]);
    expect(r).toMatchObject({ type: "ad", previousStatus: "PAUSED", effectiveStatus: "ADSET_PAUSED", adAccountId: ACT });
    expect(r.note).toContain("ad set is paused");
  });

  it("doesn't touch archived objects", async () => {
    await expect(setMetaObjectStatus(run, sub, { kind: "campaign", id: "100", status: "ACTIVE" }, { fetch: base({ "GET 100": { ...cbo, effective_status: "ARCHIVED" } }) })).rejects.toThrow("archived");
    expect(posts()).toEqual([]);
  });

  it("keeps the launcher's record in step, and leaves other launches alone", async () => {
    const row = (campaignId: string | null, status: string) => ({ agencyId, subAccountId: sub, createdBy: owner, name: status, payload: {}, adAccountId: ACT, campaignId, status });
    const [mine, failed] = await t.admin.insert(metaAdLaunches).values([row("100", "paused"), row("101", "failed")]).returning({ id: metaAdLaunches.id });
    const read = async (id: string) => (await t.admin.select().from(metaAdLaunches).where(eq(metaAdLaunches.id, id)))[0]!;
    await setMetaObjectStatus(run, sub, { kind: "campaign", id: "100", status: "ACTIVE" }, { fetch: base() });
    const active = await read(mine!.id);
    expect(active.status).toBe("active");
    expect(active.activatedAt).toBeInstanceOf(Date);
    await updateMetaCampaign(run, sub, "100", { status: "PAUSED" }, {}, { fetch: base() });
    expect((await read(mine!.id)).status).toBe("paused");
    await setMetaObjectStatus(run, sub, { kind: "campaign", id: "101", status: "ACTIVE" }, { fetch: base() });
    expect((await read(failed!.id)).status).toBe("failed");
    await t.admin.delete(metaAdLaunches).where(sql`true`);
  });
});

describe("updates", () => {
  it("explains where the budget is on ABO campaigns and CBO ad sets", async () => {
    await expect(updateMetaCampaign(run, sub, "101", { dailyBudget: 500 }, {}, { fetch: base() })).rejects.toThrow(/ad set budgets \(ABO\).*update_meta_adset/);
    await expect(updateMetaAdset(run, sub, "200", { dailyBudget: 500 }, {}, { fetch: base() })).rejects.toThrow(/campaign budget.*update_meta_campaign with campaign_id 100/);
    expect(posts()).toEqual([]);
    await updateMetaAdset(run, sub, "201", { dailyBudget: 450, name: "New name" }, {}, { fetch: base() });
    expect(post("201")).toEqual({ name: "New name", daily_budget: "45000" });
  });

  it("refuses empty and contradictory changes", () => {
    expect(() => campaignUpdateParams(cbo, {}, "INR")).toThrow("at least one");
    expect(() => campaignUpdateParams(cbo, { dailyBudget: 1, lifetimeBudget: 2 }, "INR")).toThrow("not both");
    expect(() => adsetUpdateParams(aboSet, { targeting: {} }, "INR")).toThrow("at least one");
    expect(() => adsetUpdateParams(aboSet, { lifetimeBudget: 5000 }, "INR")).toThrow("needs an end date");
    expect(() => adsetUpdateParams(aboSet, { endTime: "2020-01-01T00:00:00Z" }, "INR")).toThrow("future");
    expect(() => adsetUpdateParams(aboSet, { optimizationGoal: "VALUE" }, "INR")).toThrow("isn't a goal for OUTCOME_TRAFFIC");
    expect(() => adsetUpdateParams(aboSet, { targeting: metaTargetingUpdateInput.parse({ locations: { countries: ["DE"] } }) }, "INR")).toThrow("Paid for by");
    expect(adsetUpdateParams(aboSet, { endTime: null }, "INR")).toEqual({ end_time: "0" });
  });

  it("sets a bid cap where the bid strategy allows it", () => {
    expect(adsetUpdateParams(aboSet, { bidAmount: 20 }, "INR")).toEqual({ bid_amount: 2000, bid_strategy: "LOWEST_COST_WITH_BID_CAP" });
    expect(adsetUpdateParams({ ...aboSet, bid_strategy: "COST_CAP" }, { bidAmount: 20 }, "INR")).toEqual({ bid_amount: 2000 });
    expect(() => adsetUpdateParams(cboSet, { bidAmount: 20 }, "INR")).toThrow("bid strategy");
    expect(adsetUpdateParams({ ...cboSet, campaign: { ...cbo, bid_strategy: "COST_CAP" } }, { bidAmount: 20 }, "INR")).toEqual({ bid_amount: 2000 });
  });

  it("replaces only the targeting parts passed and keeps the rest", () => {
    const u = (v: unknown) => metaTargetingUpdateInput.parse(v);
    // Leaving parts out never brings the builder's defaults in.
    expect(u({ gender: "all" })).toEqual({ gender: "all" });
    const { age_range: _r, genders: _g, ...rest } = TARGETING;
    expect(mergeTargeting(TARGETING, u({ gender: "all", ageMax: 60 }))).toEqual({ ...rest, age_max: 60 });
    const placed = mergeTargeting(TARGETING, u({ placements: { mode: "manual", positions: { facebook: ["feed", "facebook_reels"], instagram: ["stream", "story", "reels"] }, devices: ["mobile"] } }));
    expect(placed).toMatchObject({
      publisher_platforms: ["facebook", "instagram"],
      facebook_positions: ["feed", "facebook_reels"],
      instagram_positions: ["stream", "story", "reels"],
      device_platforms: ["mobile"],
      custom_audiences: TARGETING.custom_audiences,
      genders: [2],
      targeting_automation: { advantage_audience: 0, individual_setting: { device: 0 } },
    });
    expect(placed).not.toHaveProperty("audience_network_positions");
    const auto = mergeTargeting(placed, u({ placements: { mode: "automatic" } }));
    for (const f of ["publisher_platforms", "facebook_positions", "instagram_positions", "device_platforms"]) expect(auto).not.toHaveProperty(f);
    expect(auto.targeting_automation).toEqual({ advantage_audience: 0 });
    const moved = mergeTargeting(TARGETING, u({ locations: { cities: [{ key: "55", name: "Pune", radiusKm: 25 }] }, interests: [{ id: "6003", name: "Yoga" }] }));
    expect(moved.geo_locations).toEqual({ cities: [{ key: "55", radius: 25, distance_unit: "kilometer" }], location_types: ["home", "recent"] });
    expect(moved.flexible_spec).toEqual([{ interests: [{ id: "6003", name: "Yoga" }] }]);
    expect(moved.excluded_geo_locations).toEqual(TARGETING.excluded_geo_locations);
    expect(() => mergeTargeting(TARGETING, u({ locations: {} }))).toThrow("at least one location");
    expect(() => mergeTargeting(TARGETING, u({ ageMin: 55 }))).toThrow("above the maximum");
    expect(() => mergeTargeting(TARGETING, u({ advantageAudience: true }))).toThrow("Advantage+ audience");
    expect(() => mergeTargeting(TARGETING, u({ placements: { mode: "manual", positions: { threads: ["threads_stream"] } } }))).toThrow("Threads needs Instagram Feed.");
  });
});

describe("new ad sets", () => {
  it("adds a PAUSED ad set to a campaign made in Ads Manager, with manual placements and Advantage+ audience off", async () => {
    const r = await createMetaAdset(run, sub, "100", { adset: { ...adsetInput, placements: { mode: "manual", positions: { facebook: ["feed"], instagram: ["stream", "reels"] } } } }, {}, { fetch: base() });
    expect(r).toMatchObject({ adsetId: "250", campaignId: "100", status: "PAUSED", adAccountId: ACT });
    const p = post(`${ACT}/adsets`);
    expect(p).toMatchObject({ campaign_id: "100", status: "PAUSED", optimization_goal: "LINK_CLICKS", destination_type: "WEBSITE" });
    expect(p).not.toHaveProperty("daily_budget");
    expect(JSON.parse(p.targeting!)).toEqual({
      geo_locations: { countries: ["IN"], location_types: ["home", "recent"] },
      age_min: 30,
      age_max: 65,
      genders: [1],
      targeting_automation: { advantage_audience: 0 },
      facebook_positions: ["feed"],
      instagram_positions: ["stream", "reels"],
      publisher_platforms: ["facebook", "instagram"],
      device_platforms: ["mobile", "desktop"],
    });
  });

  it("needs a budget on ABO campaigns, and refuses one on CBO campaigns", () => {
    const make = (campaign: object, over: object = {}) => newAdsetParams(campaign, metaAdsetCreateInput.parse({ adset: adsetInput, ...over }), { pageId: "111", pageName: "", instagramUserId: null, instagramUsername: null }, "INR");
    expect(() => make(abo)).toThrow("needs one: pass budget");
    expect(make(abo, { budget: { type: "daily", amount: 300 } })).toMatchObject({ daily_budget: 30000, bid_strategy: "LOWEST_COST_WITHOUT_CAP", status: "PAUSED" });
    expect(make(abo, { budget: { amount: 300 }, bidAmount: 15 })).toMatchObject({ bid_amount: 1500, bid_strategy: "LOWEST_COST_WITH_BID_CAP" });
    expect(() => make(abo, { budget: { type: "lifetime", amount: 300 } })).toThrow("needs an end date");
    expect(() => make(cbo, { budget: { amount: 300 } })).toThrow("has a campaign budget");
    expect(() => make({ ...cbo, bid_strategy: "COST_CAP" })).toThrow("needs a bid_amount");
    // Meta's rules for the campaign it goes in.
    expect(() => make({ ...cbo, special_ad_categories: ["HOUSING"] })).toThrow("must target all genders");
    expect(make({ ...cbo, special_ad_categories: ["NONE"] })).toBeTruthy();
    expect(() => make({ ...cbo, objective: "OUTCOME_SALES" })).toThrow("isn't a goal for sales");
    expect(() => make({ ...cbo, objective: "OUTCOME_APP_PROMOTION" })).toThrow("OUTCOME_APP_PROMOTION");
  });

  it("only takes a pixel the ad account can use", async () => {
    const sales = { ...cbo, objective: "OUTCOME_SALES" };
    const f = base({ "GET 100": sales, [`GET ${ACT}/adspixels`]: { data: [{ id: "9" }] } });
    const adset = { ...adsetInput, optimizationGoal: "OFFSITE_CONVERSIONS", conversionEvent: "PURCHASE" };
    await expect(createMetaAdset(run, sub, "100", { adset: { ...adset, pixelId: "8" } }, {}, { fetch: f })).rejects.toThrow("pixel");
    expect(posts()).toEqual([]);
    await createMetaAdset(run, sub, "100", { adset: { ...adset, pixelId: "9" } }, {}, { fetch: f });
    expect(JSON.parse(post(`${ACT}/adsets`).promoted_object!)).toEqual({ pixel_id: "9", custom_event_type: "PURCHASE" });
  });
});

describe("new ads", () => {
  it("creates a PAUSED ad from the Library with the saved identity, ids in the link and every enhancement off", async () => {
    const r = await createMetaAd(run, sub, "200", { ad: { ...adInput(), utm: { source: "facebook", medium: "paid", campaign: "", content: "", term: "", extra: [{ key: "offer", value: "a b" }] } } }, {}, { fetch: base() });
    expect(r).toMatchObject({ status: "PAUSED", adId: "350", creativeId: "450", adsetId: "200" });
    expect(posts().map((c) => c.path)).toEqual([`${ACT}/adimages`, `${ACT}/adcreatives`, `${ACT}/ads`]);
    const c = post(`${ACT}/adcreatives`);
    expect(JSON.parse(c.object_story_spec!)).toMatchObject({ page_id: "111", instagram_user_id: "222", link_data: { image_hash: "HASH1", message: "Book now", name: "Free consult", link: "https://drmehta.example/consult" } });
    const features = Object.values(JSON.parse(c.degrees_of_freedom_spec!).creative_features_spec as Record<string, { enroll_status: string }>);
    expect(features.length).toBeGreaterThan(10);
    expect(features.every((f) => f.enroll_status === "OPT_OUT")).toBe(true);
    expect(JSON.parse(c.asset_feed_spec!)).toEqual({ audios: [] });
    expect(c.url_tags).toContain("offer=a%20b&utm_id={{campaign.id}}");
    expect(c.url_tags).toContain("utm_ad_id={{ad.id}}");
    expect(post(`${ACT}/ads`)).toEqual({ name: "New ad", adset_id: "200", creative: '{"creative_id":"450"}', status: "PAUSED" });
  });

  it("only uses this account's Library and Pages this ad account can advertise as", async () => {
    await expect(createMetaAd(run, sub, "200", { ad: { ...adInput(), mediaPath: `${otherSub}/social/x.jpg` } }, {}, { fetch: base() })).rejects.toThrow("Library");
    const f = base({ [`GET ${ACT}/promote_pages`]: { data: [{ id: "111", name: "Dr Mehta" }, { id: "112", name: "Second" }] } });
    await expect(createMetaAd(run, sub, "200", { ad: adInput(), identity: { pageId: "666" } }, {}, { fetch: f })).rejects.toThrow("Page isn't one");
    await expect(createMetaAd(run, sub, "200", { ad: adInput(), identity: { pageId: "112", instagramUserId: "667" } }, {}, { fetch: f })).rejects.toThrow("Instagram account isn't one");
    expect(posts()).toEqual([]);
    await createMetaAd(run, sub, "200", { ad: adInput(), identity: { pageId: "112" } }, {}, { fetch: f });
    expect(JSON.parse(post(`${ACT}/adcreatives`).object_story_spec!)).toMatchObject({ page_id: "112" });
  });

  it("uploads a video once: a second call carries on with the same upload", async () => {
    const title = libraryVideoTitle("clip.mp4", video());
    let uploaded = false;
    let ready = false;
    const f = base({
      [`GET ${ACT}/advideos`]: () => ({ body: { data: uploaded ? [{ id: "500", title, status: { video_status: "processing" } }] : [] } }),
      [`POST ${ACT}/advideos`]: () => ((uploaded = true), { body: { id: "500" } }),
      "GET 500": () => ({ body: { status: { video_status: ready ? "ready" : "processing" } } }),
      "GET 500/thumbnails": { data: [{ uri: "https://t.example/v.jpg" }] },
    });
    const input = { ad: { ...adInput(), format: "video" as const, mediaPath: video() } };
    // Can't tell whether it's there already: nothing is uploaded.
    await expect(createMetaAd(run, sub, "200", input, {}, { fetch: base({ [`GET ${ACT}/advideos`]: refuse(2, "Service unavailable"), [`POST ${ACT}/advideos`]: { id: "501" } }) })).rejects.toThrow("Service unavailable");
    expect(posts()).toEqual([]);
    expect(await createMetaAd(run, sub, "200", input, {}, { fetch: f, videoWaitMs: 0 })).toEqual({ status: "PROCESSING", adAccountId: ACT, adsetId: "200", videoId: "500" });
    expect(posts().map((c) => c.path)).toEqual([`${ACT}/advideos`]);
    ready = true;
    calls = [];
    expect((await createMetaAd(run, sub, "200", input, {}, { fetch: f, videoWaitMs: 0 })).status).toBe("PAUSED");
    expect(posts().map((c) => c.path)).toEqual([`${ACT}/adcreatives`, `${ACT}/ads`]);
    expect(JSON.parse(post(`${ACT}/adcreatives`).object_story_spec!).video_data).toMatchObject({ video_id: "500", image_url: "https://t.example/v.jpg" });
  });
});

describe("Meta's refusals", () => {
  it("says to reconnect in ASR CRM when ads_management is missing", async () => {
    for (const h of [refuse(200, "Permissions error"), refuse(294, "Managing advertisements requires the extended permission ads_management"), refuse(3, "Application does not have the capability"), refuse(10, "Permission denied")]) {
      const f = base({ "POST 100": h, [`POST ${ACT}/adsets`]: h, [`POST ${ACT}/adimages`]: h });
      for (const attempt of [
        () => setMetaObjectStatus(run, sub, { kind: "campaign", id: "100", status: "PAUSED" }, { fetch: f }),
        () => createMetaAdset(run, sub, "100", { adset: adsetInput }, {}, { fetch: f }),
        () => createMetaAd(run, sub, "200", { ad: adInput() }, {}, { fetch: f }),
      ])
        await expect(attempt()).rejects.toThrow(/missing the ads_management permission.*Reconnect Meta in ASR CRM \(your agency's Meta Ads page.*includes ads_management/);
    }
  });

  it("passes on Meta's own words for anything else, and warns when there was no answer", async () => {
    const low: Handler = () => ({ status: 400, body: { error: { code: 100, message: "Invalid parameter", error_user_title: "Budget too low", error_user_msg: "At least ₹89." } } });
    await expect(updateMetaCampaign(run, sub, "100", { dailyBudget: 1 }, {}, { fetch: base({ "POST 100": low }) })).rejects.toThrow("Meta refused changing the campaign: Budget too low. At least ₹89.");
    await expect(updateMetaCampaign(run, sub, "100", { dailyBudget: 1 }, {}, { fetch: base({ "POST 100": refuse(190, "Expired") }) })).rejects.toThrow("Reconnect Meta in ASR CRM");
    const f = base();
    const dropped = ((url: string | URL, init?: RequestInit) => (init?.method === "POST" ? Promise.reject(new Error("timeout")) : f(url, init))) as typeof fetch;
    await expect(createMetaAdset(run, sub, "100", { adset: adsetInput }, {}, { fetch: dropped })).rejects.toThrow(/may still have finished creating the ad set/);
  });
});
