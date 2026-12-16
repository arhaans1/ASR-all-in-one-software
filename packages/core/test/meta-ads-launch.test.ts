import { mediaAssets, metaAdAccounts, metaAdLaunches, metaAdLinks, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  adsetParams,
  buildUrlTags,
  DEFAULT_UTM,
  campaignParams,
  checkLaunchInput,
  createAgency,
  createSubAccount,
  creativeFeaturesSpec,
  creativeParams,
  defaultLaunchInput,
  deleteMetaLaunchDraft,
  agencyMetaClient,
  AGENCY_META_DENIED,
  disconnectMetaUser,
  metaConnectionStatus,
  exchangeMetaAdsCode,
  getMetaLink,
  launchMetaCampaign,
  launchProblems,
  listAdAccounts,
  metaAdsAuthorizeUrl,
  refreshMetaAssets,
  metaClientFor,
  metaLaunchInput,
  placementProblems,
  placementTargeting,
  saveAgencyMetaLogin,
  saveMetaAdsLogin,
  saveMetaConnection,
  saveMetaLaunchDraft,
  saveMetaLink,
  searchTargeting,
  setMetaLaunchActive,
  signMetaAdsState,
  toMinorUnits,
  verifyMetaAdsState,
  MetaClient,
  type MetaLaunchInput,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://proj.supabase.test";

const TOKEN = "EAAB" + "x".repeat(60);
const act = "act_1234567";

type Call = { method: string; path: string; params: Record<string, string>; auth: string | null };
let calls: Call[] = [];
type Handler = (c: Call) => { status?: number; body: unknown };
/** A fake Graph API (and media storage): handlers keyed "METHOD path". */
function graph(handlers: Record<string, Handler | unknown>) {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host === "proj.supabase.test") return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    const method = init?.method ?? "GET";
    const params = Object.fromEntries(method === "GET" ? url.searchParams : new URLSearchParams(String(init?.body ?? "")));
    const p = url.pathname.replace(/^\/v[\d.]+\//, "");
    const c: Call = { method, path: p, params, auth: new Headers(init?.headers ?? {}).get("authorization") };
    calls.push(c);
    const h = handlers[`${method} ${p}`];
    if (h === undefined) return Response.json({ error: { message: `no handler for ${method} ${p}`, code: 100 } }, { status: 400 });
    const r = typeof h === "function" ? (h as Handler)(c) : { body: h };
    return Response.json(r.body, { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
}
const posts = () => calls.filter((c) => c.method === "POST").map((c) => c.path);

let t: TestDb;
let owner: string;
let clientAdmin: string;
let member: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const runAs = (userId: string) => <T>(fn: (tx: UserTx) => Promise<T>) => as(userId, fn);
const imagePath = () => `${subAccountId}/social/photo.jpg`;
const videoPath = () => `${subAccountId}/social/clip.mp4`;

function input(over: (i: MetaLaunchInput) => void = () => {}): MetaLaunchInput {
  const i = defaultLaunchInput({ pageId: "111", pageName: "Dr Mehta", instagramUserId: "222", country: "IN" });
  i.campaign.name = "Spring offer";
  i.ad.mediaPath = imagePath();
  i.ad.primaryText = "Book your free consult";
  i.ad.headline = "Free consult";
  i.ad.url = "https://drmehta.example/consult";
  over(i);
  return i;
}

const okGraph = (extra: Record<string, Handler | unknown> = {}) =>
  graph({
    "GET me/adaccounts": { data: [{ id: act, name: "Dr Mehta Ads", currency: "INR", account_status: 1 }] },
    [`GET ${act}`]: { currency: "INR", name: "Dr Mehta Ads" },
    [`POST ${act}/adimages`]: { images: { bytes: { hash: "HASH1" } } },
    [`POST ${act}/campaigns`]: { id: "c1" },
    [`POST ${act}/adsets`]: { id: "s1" },
    "GET s1": { targeting: { effective_publisher_platforms: ["facebook", "instagram"], effective_facebook_positions: ["feed"], effective_instagram_positions: ["stream", "story"] } },
    [`POST ${act}/adcreatives`]: { id: "cr1" },
    [`POST ${act}/ads`]: { id: "ad1" },
    ...extra,
  });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  clientAdmin = await t.createUser("client-admin@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dr Mehta" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  // Client admins connect Meta and link ad accounts only on self-managed accounts (docs/META_ADS.md "Managed accounts").
  await t.admin.execute(sql`update sub_accounts set management = 'self' where agency_id = ${agencyId}::uuid`);
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: clientAdmin, role: "admin" },
    { subAccountId, agencyId, userId: member, role: "user", modules: ["meta_ads"] },
  ]);
  await as(owner, (tx) => saveMetaConnection(tx, { agencyId, userId: owner }, { token: TOKEN, appSecret: "" }, okGraph()));
  await as(owner, (tx) => saveMetaLink(tx, { agencyId, subAccountId, userId: owner }, { adAccountId: act, accountName: "Dr Mehta Ads", resultType: "auto", resultEvents: [], campaignFilter: "" }));
  await t.admin.insert(mediaAssets).values([
    { agencyId, subAccountId, folder: "social", name: "photo.jpg", path: imagePath(), mime: "image/jpeg", sizeBytes: 1000 },
    { agencyId, subAccountId, folder: "social", name: "clip.mp4", path: videoPath(), mime: "video/mp4", sizeBytes: 5000 },
    { agencyId, subAccountId: otherSub, folder: "social", name: "x.jpg", path: `${otherSub}/social/x.jpg`, mime: "image/jpeg", sizeBytes: 1000 },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("the builder's rules and Meta payloads", () => {
  it("enforces placement pairing rules and leaves video-only positions out of image ads", () => {
    const manual = (positions: Record<string, string[]>, devices: ("mobile" | "desktop")[] = ["mobile", "desktop"]) => ({ mode: "manual" as const, positions, devices });
    expect(placementProblems({ mode: "automatic", positions: {}, devices: [] })).toEqual([]);
    expect(placementProblems(manual({ audience_network: ["classic"] }))).toContain("Audience Network can't run on its own: add Facebook Feed.");
    expect(placementProblems(manual({ audience_network: ["classic"], facebook: ["feed"] }))).toEqual([]);
    expect(placementProblems(manual({ threads: ["threads_stream"] }))).toContain("Threads needs Instagram Feed.");
    expect(placementProblems(manual({ facebook: ["story"] }))).toContain("Facebook Stories needs Facebook Feed or Instagram Stories.");
    expect(placementProblems(manual({ facebook: ["story"], instagram: ["story"] }, ["desktop"]))).toContain("Facebook Stories needs mobile devices.");
    expect(placementProblems(manual({ messenger: ["sponsored_messages"], facebook: ["feed"] }))).toContain("Sponsored messages can't be combined with other placements.");
    expect(placementProblems(manual({ facebook: ["feed", "instream_video"] }), "image")).toContain("Facebook In-stream videos only shows video ads.");
    expect(placementProblems(manual({ whatsapp: ["status"], instagram: ["story"] }))[0]).toContain("Click-to-WhatsApp");
    expect(placementProblems(manual({ facebook: ["video_feeds"] }))[0]).toContain("isn't a facebook position");
    expect(placementTargeting(manual({ facebook: ["feed", "instream_video"], instagram: ["stream", "reels"], threads: ["threads_stream"] }, ["mobile"]), "image")).toEqual({
      facebook_positions: ["feed"],
      instagram_positions: ["stream", "reels"],
      threads_positions: ["threads_stream"],
      publisher_platforms: ["facebook", "instagram", "threads"],
      device_platforms: ["mobile"],
    });
  });

  it("sends every Advantage+ creative feature explicitly, and generative ones only when picked", () => {
    const off = creativeFeaturesSpec({ enabled: false, features: { inline_comment: true }, music: false }, "image");
    expect(Object.values(off).every((v) => v.enroll_status === "OPT_OUT")).toBe(true);
    expect(off.product_extensions).toEqual({ enroll_status: "OPT_OUT", action_metadata: { type: "MANUAL" } });
    expect(off.video_auto_crop).toBeUndefined();
    const on = creativeFeaturesSpec({ enabled: true, features: { inline_comment: false, image_animation: true }, music: true }, "image");
    expect(on.adapt_to_placement).toEqual({ enroll_status: "OPT_IN" });
    expect(on.inline_comment).toEqual({ enroll_status: "OPT_OUT" });
    expect(on.image_animation).toEqual({ enroll_status: "OPT_IN" });
    expect(on.image_background_gen).toEqual({ enroll_status: "OPT_OUT" });
    expect(creativeFeaturesSpec({ enabled: true, features: {}, music: false }, "video").video_auto_crop).toEqual({ enroll_status: "OPT_IN" });
  });

  it("builds url_tags with Meta's macros kept as they are", () => {
    expect(buildUrlTags({ source: "facebook", medium: "paid social", campaign: "{{campaign.name}}", content: "{{ad.id}}-v2", term: "", ids: false, extra: [{ key: "ref", value: "asr&co" }] })).toBe(
      "utm_source=facebook&utm_medium=paid%20social&utm_campaign={{campaign.name}}&utm_content={{ad.id}}-v2&ref=asr%26co",
    );
  });

  it("adds the campaign, ad set and ad ids and names, placement and site source by default (the tracker's keys)", () => {
    const ids = "utm_id={{campaign.id}}&utm_campaign_id={{campaign.id}}&utm_adset={{adset.name}}&utm_adset_id={{adset.id}}&utm_ad={{ad.name}}&utm_ad_id={{ad.id}}&placement={{placement}}&site_source_name={{site_source_name}}";
    expect(buildUrlTags(DEFAULT_UTM)).toBe(`utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.name}}&utm_content={{ad.name}}&utm_term={{adset.name}}&${ids}`);
    // Drafts saved before `ids` existed get them too; an extra parameter with the same key wins.
    const { ids: _off, ...old } = DEFAULT_UTM;
    expect(buildUrlTags({ ...old, extra: [{ key: "Placement", value: "x" }] })).toBe(
      `utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.name}}&utm_content={{ad.name}}&utm_term={{adset.name}}&Placement=x&${ids.replace("&placement={{placement}}", "")}`,
    );
  });

  it("checks Meta's rules before launching", () => {
    const parse = (i: MetaLaunchInput) => metaLaunchInput.parse(i);
    expect(launchProblems(parse(input()))).toEqual([]);
    expect(launchProblems(parse(input((i) => (i.budget.type = "lifetime"))))).toContain("A lifetime budget needs an end date.");
    expect(launchProblems(parse(input((i) => ((i.campaign.objective = "OUTCOME_SALES"), (i.adset.optimizationGoal = "OFFSITE_CONVERSIONS")))))).toEqual([
      "Pick the Meta pixel (dataset) that counts the conversions.",
      "Pick the conversion event to optimise for.",
    ]);
    const housing = launchProblems(parse(input((i) => ((i.campaign.specialAdCategories = ["HOUSING"]), (i.adset.gender = "female"), (i.adset.ageMin = 25)))));
    expect(housing).toContain("Special ad categories need the countries the ads run in.");
    expect(housing).toContain("Housing, employment and financial ads must target all genders.");
    expect(housing).toContain("Housing, employment and financial ads must target ages 18 to 65+.");
    expect(launchProblems(parse(input((i) => (i.adset.locations.countries = ["DE"]))))).toEqual([]); // default DSA names = Page name
    expect(launchProblems(parse(input((i) => ((i.adset.locations.countries = ["DE"]), (i.adset.dsaPayor = "")))))).toContain("Ads shown in the EU need “Paid for by” and “Beneficiary” names.");
    expect(checkLaunchInput({ nope: true }).ok).toBe(false);
  });

  it("builds PAUSED campaign, ad set, creative and ad payloads", () => {
    const l = metaLaunchInput.parse(input((i) => ((i.budget = { level: "campaign", type: "daily", amount: 750.5 }), (i.adset.interests = [{ id: "6003", name: "Dentistry", type: "interests" }]))));
    expect(toMinorUnits(750.5, "INR")).toBe(75050);
    expect(toMinorUnits(1000, "JPY")).toBe(1000);
    expect(campaignParams(l, "INR")).toEqual({ name: "Spring offer", objective: "OUTCOME_TRAFFIC", status: "PAUSED", buying_type: "AUCTION", special_ad_categories: [], daily_budget: 75050, bid_strategy: "LOWEST_COST_WITHOUT_CAP" });
    const abo = metaLaunchInput.parse(input((i) => (i.budget = { level: "adset", type: "daily", amount: 300 })));
    expect(campaignParams(abo, "INR")).toMatchObject({ is_adset_budget_sharing_enabled: false });
    expect(campaignParams(abo, "INR")).not.toHaveProperty("daily_budget");
    expect(adsetParams(abo, "c1", "INR")).toMatchObject({ daily_budget: 30000, bid_strategy: "LOWEST_COST_WITHOUT_CAP" });
    const s = adsetParams(l, "c1", "INR");
    expect(s).toMatchObject({ campaign_id: "c1", status: "PAUSED", optimization_goal: "LANDING_PAGE_VIEWS", billing_event: "IMPRESSIONS", destination_type: "WEBSITE" });
    expect(s).not.toHaveProperty("daily_budget");
    expect(s.targeting).toEqual({
      geo_locations: { countries: ["IN"], location_types: ["home", "recent"] },
      age_min: 18,
      age_max: 65,
      flexible_spec: [{ interests: [{ id: "6003", name: "Dentistry" }] }],
      targeting_automation: { advantage_audience: 0 },
    });
    const cr = creativeParams(l, { kind: "image", imageHash: "HASH1" });
    expect(cr.object_story_spec).toEqual({
      page_id: "111",
      instagram_user_id: "222",
      link_data: { link: "https://drmehta.example/consult", message: "Book your free consult", image_hash: "HASH1", name: "Free consult", call_to_action: { type: "LEARN_MORE", value: { link: "https://drmehta.example/consult" } } },
    });
    expect(cr.url_tags).toBe("utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.name}}&utm_content={{ad.name}}&utm_term={{adset.name}}&utm_id={{campaign.id}}&utm_campaign_id={{campaign.id}}&utm_adset={{adset.name}}&utm_adset_id={{adset.id}}&utm_ad={{ad.name}}&utm_ad_id={{ad.id}}&placement={{placement}}&site_source_name={{site_source_name}}");
    expect(cr.asset_feed_spec).toEqual({ audios: [] });
  });
});

describe("drafts and launching", () => {
  it("only people with meta_ads.launch save drafts, with media from this account", async () => {
    await expect(as(member, (tx) => saveMetaLaunchDraft(tx, { agencyId, subAccountId, userId: member }, input()))).rejects.toThrow();
    await expect(as(clientAdmin, (tx) => saveMetaLaunchDraft(tx, { agencyId, subAccountId, userId: clientAdmin }, input((i) => (i.ad.mediaPath = `${otherSub}/social/x.jpg`))))).rejects.toThrow("Library");
    await expect(as(clientAdmin, (tx) => saveMetaLaunchDraft(tx, { agencyId, subAccountId, userId: clientAdmin }, input((i) => (i.ad.format = "video"))))).rejects.toThrow("Pick a video");
    const { launch, problems } = await as(clientAdmin, (tx) => saveMetaLaunchDraft(tx, { agencyId, subAccountId, userId: clientAdmin }, input((i) => (i.budget.type = "lifetime"))));
    expect(launch).toMatchObject({ status: "draft", adAccountId: act, name: "Spring offer" });
    expect(problems).toContain("A lifetime budget needs an end date.");
    // Members with the module see it; they can't delete it.
    expect((await as(member, (tx) => tx.select().from(metaAdLaunches))).length).toBe(1);
    await expect(as(member, (tx) => deleteMetaLaunchDraft(tx, subAccountId, launch.id))).rejects.toThrow();
    await as(clientAdmin, (tx) => deleteMetaLaunchDraft(tx, subAccountId, launch.id));
  });

  it("creates everything PAUSED in order, saving each Meta id, and reads the effective placements", async () => {
    const { launch } = await as(clientAdmin, (tx) => saveMetaLaunchDraft(tx, { agencyId, subAccountId, userId: clientAdmin }, input()));
    calls = [];
    const done = await launchMetaCampaign(runAs(clientAdmin), subAccountId, launch.id, { fetch: okGraph() });
    expect(done).toMatchObject({ status: "paused", step: "done", ids: { campaign: "c1", adset: "s1", creative: "cr1", ad: "ad1", imageHash: "HASH1" }, error: null });
    expect(done.effectivePlacements).toMatchObject({ facebook_positions: ["feed"], instagram_positions: ["stream", "story"] });
    expect(done.managerUrl).toContain("act=1234567&selected_campaign_ids=c1");
    expect(posts()).toEqual([`${act}/adimages`, `${act}/campaigns`, `${act}/adsets`, `${act}/adcreatives`, `${act}/ads`]);
    for (const c of calls.filter((c) => c.method === "POST" && c.path !== `${act}/adimages` && c.path !== `${act}/adcreatives`)) expect(c.params.status).toBe("PAUSED");
    expect(calls.every((c) => c.auth === `Bearer ${TOKEN}` && !c.params.access_token)).toBe(true);
    expect(JSON.parse(calls.find((c) => c.path === `${act}/adcreatives`)!.params.degrees_of_freedom_spec!).creative_features_spec.inline_comment).toEqual({ enroll_status: "OPT_OUT" });
    // Launching again does nothing.
    calls = [];
    expect((await launchMetaCampaign(runAs(clientAdmin), subAccountId, launch.id, { fetch: okGraph() })).status).toBe("paused");
    expect(posts()).toEqual([]);
    await expect(as(clientAdmin, (tx) => deleteMetaLaunchDraft(tx, subAccountId, launch.id))).rejects.toThrow("Only drafts");
  });

  it("saves Meta's error on failure and carries on from the failed step on retry (no duplicate campaign)", async () => {
    const { launch } = await as(clientAdmin, (tx) => saveMetaLaunchDraft(tx, { agencyId, subAccountId, userId: clientAdmin }, input((i) => (i.campaign.name = "Retry me"))));
    const failing = okGraph({
      [`POST ${act}/adsets`]: () => ({ status: 400, body: { error: { code: 100, error_subcode: 1885272, message: "Invalid parameter", error_user_title: "Budget too low", error_user_msg: "Your budget must be at least ₹89.", fbtrace_id: "TRACE1", error_data: { blame_field_specs: [["daily_budget"]] } } } }),
    });
    const failed = await launchMetaCampaign(runAs(clientAdmin), subAccountId, launch.id, { fetch: failing });
    expect(failed).toMatchObject({ status: "failed", step: "adset", ids: { campaign: "c1", adset: null } });
    expect(failed.error).toBe("Meta refused creating the ad set: Budget too low. Your budget must be at least ₹89.");
    expect(failed.errorDetail).toMatchObject({ code: 100, subcode: 1885272, fbtraceId: "TRACE1", blame: [["daily_budget"]] });
    calls = [];
    const retried = await launchMetaCampaign(runAs(clientAdmin), subAccountId, launch.id, { fetch: okGraph({ "GET c1/adsets": { data: [] } }) });
    expect(retried.status).toBe("paused");
    expect(posts()).toEqual([`${act}/adsets`, `${act}/adcreatives`, `${act}/ads`]);
    expect(calls.some((c) => c.path === "c1/adsets" && c.method === "GET")).toBe(true);
  });

  it("adopts an ad Meta created before the app could record it", async () => {
    const { launch } = await as(clientAdmin, (tx) => saveMetaLaunchDraft(tx, { agencyId, subAccountId, userId: clientAdmin }, input((i) => (i.campaign.name = "Adopt"))));
    await launchMetaCampaign(runAs(clientAdmin), subAccountId, launch.id, { fetch: okGraph({ [`POST ${act}/ads`]: () => ({ status: 500, body: { error: { code: 2, message: "Service temporarily unavailable", is_transient: true } } }) }) });
    calls = [];
    const r = await launchMetaCampaign(runAs(clientAdmin), subAccountId, launch.id, { fetch: okGraph({ "GET s1/ads": { data: [{ id: "ad-existing", name: "Ad 1", created_time: new Date().toISOString() }] } }) });
    expect(r).toMatchObject({ status: "paused", ids: { ad: "ad-existing" } });
    expect(posts()).toEqual([]);
  });

  it("waits for Meta to prepare a video, handing back 'processing' until it's ready", async () => {
    const { launch } = await as(clientAdmin, (tx) => saveMetaLaunchDraft(tx, { agencyId, subAccountId, userId: clientAdmin }, input((i) => ((i.campaign.name = "Video"), (i.ad.format = "video"), (i.ad.mediaPath = videoPath())))));
    let ready = false;
    const g = () =>
      okGraph({
        [`POST ${act}/advideos`]: { id: "v1" },
        "GET v1": () => ({ body: { status: { video_status: ready ? "ready" : "processing" } } }),
        "GET v1/thumbnails": { data: [{ uri: "https://scontent.example/t1.jpg", is_preferred: true }] },
      });
    const first = await launchMetaCampaign(runAs(clientAdmin), subAccountId, launch.id, { fetch: g(), videoWaitMs: 0, sleep: async () => {} });
    expect(first).toMatchObject({ status: "processing", step: "media", ids: { video: "v1", campaign: null } });
    ready = true;
    calls = [];
    const second = await launchMetaCampaign(runAs(clientAdmin), subAccountId, launch.id, { fetch: g(), videoWaitMs: 0 });
    expect(second.status).toBe("paused");
    expect(posts()).toEqual([`${act}/campaigns`, `${act}/adsets`, `${act}/adcreatives`, `${act}/ads`]);
    const story = JSON.parse(calls.find((c) => c.path === `${act}/adcreatives`)!.params.object_story_spec!);
    expect(story.video_data).toMatchObject({ video_id: "v1", image_url: "https://scontent.example/t1.jpg", title: "Free consult" });
  });

  it("refuses a second launch while one is running", async () => {
    const { launch } = await as(clientAdmin, (tx) => saveMetaLaunchDraft(tx, { agencyId, subAccountId, userId: clientAdmin }, input((i) => (i.campaign.name = "Busy"))));
    await t.admin.update(metaAdLaunches).set({ status: "launching", lockedUntil: sql`now() + interval '5 minutes'` }).where(eq(metaAdLaunches.id, launch.id));
    await expect(launchMetaCampaign(runAs(clientAdmin), subAccountId, launch.id, { fetch: okGraph() })).rejects.toThrow("being created right now");
  });

  it("activates (ad, ad set, campaign ACTIVE) and pauses; members without the permission can't", async () => {
    const { launch } = await as(clientAdmin, (tx) => saveMetaLaunchDraft(tx, { agencyId, subAccountId, userId: clientAdmin }, input((i) => (i.campaign.name = "Go live"))));
    await launchMetaCampaign(runAs(clientAdmin), subAccountId, launch.id, { fetch: okGraph() });
    const statusGraph = () => okGraph({ "POST ad1": { success: true }, "POST s1": { success: true }, "POST c1": { success: true } });
    await expect(setMetaLaunchActive(runAs(member), subAccountId, launch.id, true, { fetch: statusGraph() })).rejects.toThrow("permission");
    calls = [];
    const on = await setMetaLaunchActive(runAs(clientAdmin), subAccountId, launch.id, true, { fetch: statusGraph() });
    expect(on.status).toBe("active");
    expect(calls.map((c) => `${c.path}=${c.params.status}`)).toEqual(["ad1=ACTIVE", "s1=ACTIVE", "c1=ACTIVE"]);
    calls = [];
    expect((await setMetaLaunchActive(runAs(clientAdmin), subAccountId, launch.id, false, { fetch: statusGraph() })).status).toBe("paused");
    expect(calls.map((c) => `${c.path}=${c.params.status}`)).toEqual(["c1=PAUSED"]);
  });

  it("searches detailed targeting with targetingsearch", async () => {
    const client = new MetaClient(TOKEN, null, graph({ [`GET ${act}/targetingsearch`]: { data: [{ id: "6003", name: "Dentistry", type: "interests", path: ["Interests", "Health"], audience_size_upper_bound: 5000000 }] } }));
    expect(await searchTargeting(client, act, "dent")).toEqual([{ id: "6003", name: "Dentistry", type: "interests", path: ["Interests", "Health"], audience: 5000000 }]);
    expect(await searchTargeting(client, act, "d")).toEqual([]);
  });
});

describe("Refresh accounts", () => {
  it("lists ad accounts again past the cache, with the linked account's Pages and Instagram accounts, and updates its name", async () => {
    const account = (id: string, name: string) => ({ id, name, currency: "INR", account_status: 1 });
    // Prime the 5-minute cache with what the token saw before.
    await listAdAccounts(new MetaClient(TOKEN, null, graph({ "GET me/adaccounts": { data: [account(act, "Dr Mehta Ads")] } })));
    const fresh = graph({
      "GET me/adaccounts": { data: [account(act, "Dr Mehta Clinic Ads"), account("act_7654321", "New portfolio account")] },
      [`GET ${act}`]: { name: "Dr Mehta Clinic Ads", currency: "INR", timezone_name: "Asia/Kolkata" },
      [`GET ${act}/promote_pages`]: { data: [{ id: "111", name: "Dr Mehta", instagram_business_account: { id: "222", username: "drmehta" } }, { id: "333", name: "New Page" }] },
      [`GET ${act}/instagram_accounts`]: { data: [{ id: "444", username: "newig" }] },
      [`GET ${act}/adspixels`]: { data: [] },
    });
    const r = await as(clientAdmin, (tx) => refreshMetaAssets(tx, subAccountId, new MetaClient(TOKEN, null, fresh)));
    expect(r.accounts.map((a) => a.id)).toEqual([act, "act_7654321"]);
    expect(r.linkedVisible).toBe(true);
    expect(r.pages).toEqual([{ id: "111", name: "Dr Mehta", instagram: { id: "222", username: "drmehta" } }, { id: "333", name: "New Page", instagram: null }]);
    expect(r.instagram).toEqual([{ id: "444", username: "newig" }]);
    const [row] = await t.admin.select({ accountName: metaAdAccounts.accountName }).from(metaAdAccounts).where(eq(metaAdAccounts.subAccountId, subAccountId));
    expect(row!.accountName).toBe("Dr Mehta Clinic Ads");

    // The linked ad account was taken away from the token: say so, and don't look up its Pages.
    calls = [];
    const gone = await as(clientAdmin, (tx) => refreshMetaAssets(tx, subAccountId, new MetaClient(TOKEN, null, graph({ "GET me/adaccounts": { data: [account("act_7654321", "New portfolio account")] } }))));
    expect(gone).toMatchObject({ linkedVisible: false, pages: [], instagram: [] });
    expect(calls.map((c) => c.path)).toEqual(["me/adaccounts"]);
  });

  it("re-opens the Facebook Login picker", () => {
    const env = { SOCIAL_META_APP_ID: "777", SOCIAL_META_APP_SECRET: "app-secret", META_ADS_LOGIN_CONFIG_ID: "123456" };
    expect(new URL(metaAdsAuthorizeUrl("https://app.test/api/meta-ads/callback", "st", env, { refresh: true })).searchParams.get("auth_type")).toBe("reauthorize");
    expect(new URL(metaAdsAuthorizeUrl("https://app.test/api/meta-ads/callback", "st", env)).searchParams.get("auth_type")).toBeNull();
  });
});

describe("Facebook Login for Business", () => {
  const env = { SOCIAL_META_APP_ID: "777", SOCIAL_META_APP_SECRET: "app-secret", META_GRAPH_VERSION: "v27.0" };

  it("builds the login link with a configuration id, or the permission list", () => {
    const withConfig = new URL(metaAdsAuthorizeUrl("https://app.test/api/meta-ads/callback", "st", { ...env, META_ADS_LOGIN_CONFIG_ID: "123456" }));
    expect(withConfig.pathname).toBe("/v27.0/dialog/oauth");
    expect(Object.fromEntries(withConfig.searchParams)).toMatchObject({ client_id: "777", config_id: "123456", response_type: "code", override_default_response_type: "true", state: "st" });
    expect(withConfig.searchParams.get("scope")).toBeNull();
    const classic = new URL(metaAdsAuthorizeUrl("https://app.test/api/meta-ads/callback", "st", env));
    expect(classic.searchParams.get("scope")).toBe("ads_management,ads_read,pages_show_list,pages_read_engagement,instagram_basic,business_management");
    const state = signMetaAdsState({ subAccountId, userId: clientAdmin });
    expect(verifyMetaAdsState(state)).toMatchObject({ subAccountId, userId: clientAdmin });
    expect(verifyMetaAdsState(state, Date.now() + 11 * 60_000)).toBeNull();
    // The agency's own connection: the state names the agency instead; never both, never neither.
    expect(verifyMetaAdsState(signMetaAdsState({ agencyId, userId: owner }))).toMatchObject({ agencyId, userId: owner });
    expect(verifyMetaAdsState(signMetaAdsState({ agencyId, subAccountId, userId: owner } as never))).toBeNull();
    expect(verifyMetaAdsState(signMetaAdsState({ userId: owner } as never))).toBeNull();
  });

  it("makes user tokens long-lived and keeps business system-user tokens as they are", async () => {
    const now = new Date("2026-12-05T00:00:00Z");
    const user = await exchangeMetaAdsCode("code", "https://app.test/cb", {
      env,
      now,
      fetch: graph({ "GET oauth/access_token": (c: Call) => ({ body: c.params.grant_type === "fb_exchange_token" ? { access_token: "LONG" + "z".repeat(50), expires_in: 5184000 } : { access_token: "SHORT", expires_in: 3600 } }), "GET me": { id: "9001" } }),
    });
    expect(user).toEqual({ token: "LONG" + "z".repeat(50), expiresAt: new Date(now.getTime() + 5184000_000), metaUserId: "9001" });
    calls = [];
    const system = await exchangeMetaAdsCode("code", "https://app.test/cb", { env, now, fetch: graph({ "GET oauth/access_token": { access_token: "SYS" + "s".repeat(50) }, "GET me": { id: "9002" } }) });
    expect(system).toMatchObject({ expiresAt: null, metaUserId: "9002" });
    expect(calls.filter((c) => c.path === "oauth/access_token")).toHaveLength(1);
  });

  it("saves the login as the account's own token, proves it with the app secret, and data deletion clears it", async () => {
    const prev = { id: process.env.SOCIAL_META_APP_ID, secret: process.env.SOCIAL_META_APP_SECRET };
    process.env.SOCIAL_META_APP_ID = "777";
    process.env.SOCIAL_META_APP_SECRET = "app-secret";
    try {
      const LOGIN = "EAAL" + "q".repeat(60);
      await expect(as(member, (tx) => saveMetaAdsLogin(tx, { agencyId, subAccountId, userId: member }, { token: LOGIN, expiresAt: null, metaUserId: "9003" }, { fetch: okGraph() }))).rejects.toThrow("Only admins");
      expect(await as(clientAdmin, (tx) => saveMetaAdsLogin(tx, { agencyId, subAccountId, userId: clientAdmin }, { token: LOGIN, expiresAt: new Date("2027-02-01T00:00:00Z"), metaUserId: "9003" }, { fetch: okGraph() }))).toBe(1);
      const link = (await as(clientAdmin, (tx) => getMetaLink(tx, subAccountId)))!;
      expect(link).toMatchObject({ tokenSource: "facebook_login", tokenHint: "qqqq", adAccountId: act }); // still visible → kept
      await expect(as(clientAdmin, (tx) => tx.execute(sql`select meta_user_id from meta_ad_links`))).rejects.toThrow();
      calls = [];
      const mc = (await as(clientAdmin, (tx) => metaClientFor(tx, subAccountId, okGraph())))!;
      await mc.graph(act, { fields: "currency" });
      expect(calls[0]!.auth).toBe(`Bearer ${LOGIN}`);
      expect(calls[0]!.params.appsecret_proof).toMatch(/^[0-9a-f]{64}$/);
      expect(await disconnectMetaUser((fn) => withService(t.admin, fn), "9003")).toBe(1);
      const [row] = await t.admin.select().from(metaAdLinks).where(eq(metaAdLinks.subAccountId, subAccountId));
      expect(row).toMatchObject({ encryptedToken: null, tokenSource: null, metaUserId: null, adAccountId: null });
    } finally {
      process.env.SOCIAL_META_APP_ID = prev.id;
      process.env.SOCIAL_META_APP_SECRET = prev.secret;
      if (prev.id === undefined) delete process.env.SOCIAL_META_APP_ID;
      if (prev.secret === undefined) delete process.env.SOCIAL_META_APP_SECRET;
    }
  });

  it("Connect with Facebook for the agency: people who can connect Meta save it, it's proven with the app secret, and data deletion clears it", async () => {
    const prev = { id: process.env.SOCIAL_META_APP_ID, secret: process.env.SOCIAL_META_APP_SECRET };
    process.env.SOCIAL_META_APP_ID = "777";
    process.env.SOCIAL_META_APP_SECRET = "app-secret";
    try {
      const LOGIN = "EAAL" + "w".repeat(60);
      const grant = { token: LOGIN, expiresAt: new Date("2027-02-14T00:00:00Z"), metaUserId: "9004" };
      // Not one of the agency's owners (or a role with the permission): refused with the agency's message.
      await expect(as(clientAdmin, (tx) => saveAgencyMetaLogin(tx, { agencyId, userId: clientAdmin }, grant, { fetch: okGraph() }))).rejects.toThrow(AGENCY_META_DENIED);
      expect(await as(owner, (tx) => saveAgencyMetaLogin(tx, { agencyId, userId: owner }, grant, { fetch: okGraph() }))).toBe(1);
      expect(await as(owner, (tx) => metaConnectionStatus(tx, agencyId))).toMatchObject({ tokenHint: "wwww", tokenSource: "facebook_login", tokenExpiresAt: grant.expiresAt });
      calls = [];
      const mc = (await as(owner, (tx) => agencyMetaClient(tx, agencyId, okGraph())))!;
      await mc.graph(act, { fields: "currency" });
      expect(calls[0]!.auth).toBe(`Bearer ${LOGIN}`);
      expect(calls[0]!.params.appsecret_proof).toMatch(/^[0-9a-f]{64}$/);
      expect(await disconnectMetaUser((fn) => withService(t.admin, fn), "9004")).toBe(1);
      expect(await as(owner, (tx) => metaConnectionStatus(tx, agencyId))).toBeNull();
      // A system user token afterwards clears where the last one came from.
      await as(owner, (tx) => saveMetaConnection(tx, { agencyId, userId: owner }, { token: TOKEN, appSecret: "" }, okGraph()));
      expect(await as(owner, (tx) => metaConnectionStatus(tx, agencyId))).toMatchObject({ tokenSource: null, tokenExpiresAt: null });
    } finally {
      process.env.SOCIAL_META_APP_ID = prev.id;
      process.env.SOCIAL_META_APP_SECRET = prev.secret;
      if (prev.id === undefined) delete process.env.SOCIAL_META_APP_ID;
      if (prev.secret === undefined) delete process.env.SOCIAL_META_APP_SECRET;
    }
  });
});
