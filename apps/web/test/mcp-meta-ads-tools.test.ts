import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The Meta Ads launcher's MCP tools, with the core functions that touch the database or Meta replaced
// (no real accounts, tokens or network).
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
const SUB = "11111111-2222-4333-8444-555555555555";
const LAUNCH = "22222222-2222-4333-8444-555555555555";
let launchStatus: "paused" | "processing" | "failed" = "paused";
let draftProblems: string[] = [];
/** app.can_client_meta for the person: false on a client account the agency manages (client-side people). */
let clientMeta = true;
let adProcessing = false;
const view = (status: string) => ({
  id: LAUNCH,
  name: "Spring sale",
  status,
  step: status === "paused" ? "done" : "media",
  adAccountId: "act_123456",
  payload: {},
  ids: { campaign: status === "paused" ? "c1" : null, adset: null, creative: null, ad: null, imageHash: null, video: null },
  effectivePlacements: null,
  error: status === "failed" ? "Meta said: Invalid targeting" : null,
  errorDetail: status === "failed" ? { title: null, userMessage: null, code: 100, subcode: null, fbtraceId: "trace1", transient: false, blame: [["targeting"]] } : null,
  launchedAt: null,
  activatedAt: null,
});
const link = { adAccountId: "act_123456", accountName: "Shop", tokenHint: "abcd", tokenSource: "facebook_login", pageId: "111", pageName: "Shop page", instagramUserId: null, instagramUsername: null };
const acc = (id: string, adAccountId: string, name: string, source: string, pageId: string | null) => ({
  id,
  agencyId: "a",
  subAccountId: "11111111-2222-4333-8444-555555555555",
  adAccountId,
  accountName: name,
  currency: "INR",
  source,
  resultType: "auto",
  resultEvents: [],
  campaignFilter: null,
  pageId,
  pageName: pageId ? `${name} page` : null,
  instagramUserId: null,
  instagramUsername: null,
  position: 0,
  updatedAt: new Date(),
});
const AGENCY = "33333333-2222-4333-8444-555555555555";
const appNumbers = { currency: "INR", leads: 10, leadsFromAds: 8, sales: 2, salesFromAds: 1, revenue: 500000, revenueFromAds: 200000 };
const summary = {
  range: { since: "2026-11-27", until: "2026-12-03" },
  clients: [
    {
      subAccountId: SUB,
      name: "Shop",
      state: "linked",
      accounts: [{ id: "r1", name: "Shop" }],
      meta: [{ currency: "INR", spend: 1000, results: 4, costPerResult: 250, impressions: 5000, resultType: "auto" }],
      errors: [],
      app: appNumbers,
      spendForOrders: 1000,
      roasFromAds: 2,
      roas: 5,
      costPerLeadFromAds: 125,
    },
  ],
  unlinked: [{ subAccountId: "s2", name: "New client" }],
  meta: [{ currency: "INR", spend: 1000, results: 4, costPerResult: 250, impressions: 5000, resultType: "auto" }],
  app: { leads: 10, leadsFromAds: 8, byCurrency: [{ currency: "INR", sales: 2, salesFromAds: 1, revenue: 500000, revenueFromAds: 200000, spend: 1000, roasFromAds: 2, roas: 5 }] },
};
// Two linked ad accounts: the client's own (Facebook Login) and one through the agency.
const accounts = [acc("r1", "act_123456", "Shop", "client", "111"), acc("r2", "act_777777", "Courses", "agency", "555")];

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getMetaLink: async () => link,
    assertClientMeta: async () => {
      if (!clientMeta) throw new real.UserFacingError(real.MANAGED_META_DENIED);
    },
    linkVisibleMetaAdAccount: async (_tx: unknown, _scope: unknown, input: { adAccountId: string }) => (calls.push(["link", input.adAccountId]), "row9"),
    listMetaAdAccounts: async () => accounts,
    metaAccountClient: async (_tx: unknown, _sub: string, source: string) => (calls.push(["client", source]), { fake: true }),
    metaClientForAdAccount: async () => ({ fake: true }),
    listAdAccounts: async () => [{ id: "act_123456", name: "Shop", currency: "INR" }],
    launchBuilderData: async () => ({ account: { id: "act_123456", name: "Shop", currency: "INR", timezone: null }, pages: [{ id: "111", name: "Shop page", instagram: null }], instagram: [], pixels: [] }),
    searchTargeting: async (_c: unknown, acct: string, q: string) => (calls.push(["search", acct, q]), [{ id: "6003", name: "Yoga", type: "interests", path: ["Yoga"], audience: 1000 }]),
    searchLocations: async () => [],
    checkPlacementsWithMeta: async (_c: unknown, acct: string, input: { adset: { optimizationGoal: string } }) =>
      (calls.push(["placements", acct, input]), input.adset.optimizationGoal === "REACH" ? null : { unavailable: ["Instagram: Reels"], recommendations: ["Use Advantage+ placements"] }),
    refreshMetaAssets: async (_tx: unknown, _sub: string, _c: unknown, id: string) => (calls.push(["refresh", id]), { accounts: [{ id: "act_123456", name: "Shop" }, { id: "act_999999", name: "New" }], linkedVisible: true, pages: [{ id: "222", name: "New page", instagram: null }], instagram: [] }),
    listMetaLaunches: async () => [view("draft")],
    getMetaLaunch: async () => view("paused"),
    metaLaunchLiveStatus: async () => ({ campaign: "PAUSED", adset: "PAUSED", ad: "PAUSED", review: [] }),
    saveMetaLaunchDraft: async (_tx: unknown, scope: unknown, input: unknown, _id: unknown, act: unknown) => (calls.push(["draft", scope, input, act]), { launch: view("draft"), problems: draftProblems }),
    launchMetaCampaign: async (_run: unknown, sub: string, id: string) => (calls.push(["launch", sub, id]), view(launchStatus)),
    setMetaLaunchActive: async (_run: unknown, sub: string, id: string, active: boolean) => (calls.push(["active", sub, id, active]), view(active ? "active" : "paused")),
    // Live objects (tools-meta-manage.ts): what core is asked for, as [name, account, …arguments].
    listLiveMetaCampaigns: async (_run: unknown, ...a: unknown[]) => (calls.push(["liveCampaigns", ...a]), { adAccountId: "act_123456", currency: "INR", rows: [{ id: "100", daily_budget: 500 }], nextCursor: "CUR" }),
    listLiveMetaAdsets: async (_run: unknown, ...a: unknown[]) => (calls.push(["liveAdsets", ...a]), { adAccountId: "act_123456", currency: "INR", rows: [], nextCursor: null }),
    listLiveMetaAds: async (_run: unknown, ...a: unknown[]) => (calls.push(["liveAds", ...a]), { adAccountId: "act_123456", currency: "INR", rows: [{ id: "300" }], nextCursor: null }),
    setMetaObjectStatus: async (_run: unknown, ...a: unknown[]) => (calls.push(["liveStatus", ...a]), { id: "300" }),
    updateMetaCampaign: async (_run: unknown, ...a: unknown[]) => (calls.push(["liveCampaign", ...a]), { updated: true }),
    updateMetaAdset: async (_run: unknown, ...a: unknown[]) => (calls.push(["liveAdset", ...a]), { updated: true }),
    createMetaAdset: async (_run: unknown, ...a: unknown[]) => (calls.push(["newAdset", ...a]), { adsetId: "250", status: "PAUSED" }),
    createMetaAd: async (_run: unknown, ...a: unknown[]) => (calls.push(["newAd", ...a]), adProcessing ? { status: "PROCESSING", videoId: "500" } : { status: "PAUSED", adId: "350" }),
    getAgencyAccess: async (_tx: unknown, _user: string, agencyId: string) => (agencyId === AGENCY ? { role: "owner" } : null),
    agencyMetaAdsSummary: async (_run: unknown, agencyId: string, selection: { preset: string }) => (calls.push(["summary", agencyId, selection.preset]), summary),
  };
});

const { metaAdsTools } = await import("../src/lib/mcp/tools-meta-ads");
const { toolRegistrar } = await import("../src/lib/mcp/context");

function setup(opts: { level?: string; modules?: string[]; permissions?: string[] } = {}) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: opts.level ?? "admin", modules: opts.modules ?? ["meta_ads"], permissions: opts.permissions ?? ["meta_ads.launch"], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  metaAdsTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

const input = {
  campaign: { name: "Spring sale", objective: "OUTCOME_TRAFFIC" },
  budget: { level: "campaign", type: "daily", amount: 500 },
  adset: { name: "India 25-45", optimizationGoal: "LANDING_PAGE_VIEWS", ageMin: 25, ageMax: 45, gender: "all", locations: { countries: ["IN"] }, placements: { mode: "automatic" } },
  ad: { name: "Ad 1", format: "image", mediaPath: `${SUB}/social/a.png`, primaryText: "Hello", url: "https://example.com", callToAction: "LEARN_MORE" },
};

describe("MCP Meta Ads launcher tools", () => {
  beforeEach(() => {
    calls.length = 0;
    launchStatus = "paused";
    draftProblems = [];
    clientMeta = true;
    adProcessing = false;
  });

  it("on an account the agency manages, the client's own admins can't link or unlink; self-managed ones can", async () => {
    clientMeta = false;
    const t = setup({ level: "admin" });
    await expect(t("link_meta_ad_account")({ sub_account_id: SUB, ad_account_id: "act_9", source: "client" })).rejects.toThrow("Your agency manages your Meta ad accounts. Ask them to link one.");
    await expect(t("unlink_meta_ad_account")({ sub_account_id: SUB, ad_account_id: "act_123456" })).rejects.toThrow(/agency manages/);
    await expect(t("list_linkable_meta_ad_accounts")({ sub_account_id: SUB })).rejects.toThrow(/agency manages/);
    expect(calls.some((c) => c[0] === "link")).toBe(false);
    // Reading the dashboard and accounts still works.
    expect(await t("list_meta_ad_accounts")({ sub_account_id: SUB })).toBeDefined();
    clientMeta = true;
    await t("link_meta_ad_account")({ sub_account_id: SUB, ad_account_id: "act_9", source: "client" });
    expect(calls).toContainEqual(["link", "act_9"]);
  });

  it("creates the campaign paused, with the account's saved identity, and says to ask before activating", async () => {
    const out = (await setup()("create_meta_campaign")({ sub_account_id: SUB, ...input, create_in_meta: true })) as Record<string, unknown>;
    const draft = calls.find((c) => c[0] === "draft")!;
    expect(draft[1]).toEqual({ agencyId: "a", subAccountId: SUB, userId: "u" });
    expect((draft[2] as { identity: unknown }).identity).toEqual({ pageId: "111", pageName: "Shop page", instagramUserId: null, instagramUsername: null });
    expect(draft[3]).toBe("act_123456"); // no ad_account_id: the first linked one
    expect(calls.find((c) => c[0] === "launch")).toEqual(["launch", SUB, LAUNCH]);
    expect(calls.some((c) => c[0] === "active")).toBe(false);
    expect(out).toMatchObject({ status: "paused", appUrl: `https://crm.example.test/s/${SUB}/meta-ads/launch/${LAUNCH}` });
    expect(String(out.adsManagerUrl)).toContain("selected_campaign_ids=c1");
    expect(String(out.next)).toMatch(/ask before calling set_meta_campaign_active/);
  });

  it("launches in the ad account asked for, with that account's identity; refuses one that isn't linked", async () => {
    const run = setup()("create_meta_campaign");
    await run({ sub_account_id: SUB, ad_account_id: "777777", ...input, create_in_meta: false });
    const draft = calls.find((c) => c[0] === "draft")!;
    expect(draft[3]).toBe("act_777777");
    expect((draft[2] as { identity: { pageId: string } }).identity.pageId).toBe("555");
    await expect(run({ sub_account_id: SUB, ad_account_id: "act_404", ...input })).rejects.toThrow(/isn't linked.*Shop \(act_123456\), Courses \(act_777777\)/);
    await setup()("search_meta_interests")({ sub_account_id: SUB, ad_account_id: "act_777777", q: "yoga" });
    expect(calls).toContainEqual(["search", "act_777777", "yoga"]);
    expect(calls).toContainEqual(["client", "agency"]);
  });

  it("only saves a draft when asked, or when the settings have problems", async () => {
    const run = setup()("create_meta_campaign");
    expect(await run({ sub_account_id: SUB, ...input, create_in_meta: false })).toMatchObject({ status: "draft" });
    draftProblems = ["Pick at least one placement"];
    expect(await run({ sub_account_id: SUB, ...input, create_in_meta: true })).toMatchObject({ problems: ["Pick at least one placement"] });
    expect(calls.some((c) => c[0] === "launch")).toBe(false);
  });

  it("explains a video still processing and Meta's refusal", async () => {
    launchStatus = "processing";
    expect(String(((await setup()("launch_meta_campaign")({ sub_account_id: SUB, launch_id: LAUNCH })) as { next: string }).next)).toMatch(/preparing the video/);
    launchStatus = "failed";
    const failed = (await setup()("launch_meta_campaign")({ sub_account_id: SUB, launch_id: LAUNCH })) as Record<string, unknown>;
    expect(failed).toMatchObject({ status: "failed", error: "Meta said: Invalid targeting", errorDetail: { fbtraceId: "trace1", blame: [["targeting"]] } });
  });

  it("activates and pauses; searches interests in the linked ad account", async () => {
    const run = setup()("set_meta_campaign_active");
    expect(await run({ sub_account_id: SUB, launch_id: LAUNCH, active: true })).toMatchObject({ status: "active" });
    expect(await run({ sub_account_id: SUB, launch_id: LAUNCH, active: false })).toMatchObject({ status: "paused" });
    expect(calls.filter((c) => c[0] === "active").map((c) => c[3])).toEqual([true, false]);
    expect(await setup()("search_meta_interests")({ sub_account_id: SUB, q: "yoga" })).toEqual([expect.objectContaining({ id: "6003", type: "interests" })]);
    expect(calls).toContainEqual(["search", "act_123456", "yoga"]);
  });

  it("checks placements with Meta in the ad account asked for, creating nothing", async () => {
    const run = setup()("check_meta_placements");
    expect(await run({ sub_account_id: SUB, ad_account_id: "act_777777", ...input })).toEqual({ checked: true, unavailable: ["Instagram: Reels"], recommendations: ["Use Advantage+ placements"] });
    const check = calls.find((c) => c[0] === "placements")!;
    expect(check[1]).toBe("act_777777");
    expect((check[2] as { identity: unknown }).identity).toEqual({ pageId: "555", pageName: "Courses page", instagramUserId: null, instagramUsername: null });
    expect(calls).toContainEqual(["client", "agency"]);
    expect(await run({ sub_account_id: SUB, ...input, adset: { ...input.adset, optimizationGoal: "REACH" } })).toEqual({ checked: false, unavailable: [], recommendations: [] });
    expect(calls.some((c) => c[0] === "draft" || c[0] === "launch")).toBe(false);
  });

  it("refreshes ad accounts, Pages and Instagram accounts past the cache when asked", async () => {
    const run = setup()("list_meta_ad_accounts");
    expect(await run({ sub_account_id: SUB, refresh: false })).toMatchObject({ accounts: [{ id: "act_123456" }] });
    expect(calls.some((c) => c[0] === "refresh")).toBe(false);
    const r = (await run({ sub_account_id: SUB, refresh: true })) as Record<string, unknown>;
    expect(r).toMatchObject({ linked: [{ id: "act_123456" }, { id: "act_777777" }], assetsFor: "act_123456", linkedVisible: true, pages: [{ id: "222" }] });
    expect((r.accounts as unknown[]).length).toBe(2);
    expect(calls).toContainEqual(["refresh", "r1"]);
    expect(await run({ sub_account_id: SUB, ad_account_id: "act_777777", refresh: true })).toMatchObject({ assetsFor: "act_777777" });
    expect(calls).toContainEqual(["refresh", "r2"]);
  });

  it("summarises every client's spend next to the app's sales, in rupees, for agency members only", async () => {
    const run = setup()("get_meta_agency_summary");
    const out = (await run({ agency_id: AGENCY, range: "last_7d" })) as { clients: unknown[]; app: { byCurrency: unknown[] } };
    expect(calls).toContainEqual(["summary", AGENCY, "last_7d"]);
    expect(out.clients[0]).toMatchObject({ name: "Shop", roasFromAds: 2, app: { revenue: 5000, revenueFromAds: 2000 }, appUrl: `https://crm.example.test/agency/${AGENCY}/meta-ads?client=${SUB}&range=last_7d` });
    expect(out.app.byCurrency[0]).toMatchObject({ revenue: 5000, spend: 1000 });
    expect(out).toMatchObject({ unlinked: [{ name: "New client" }], appUrl: `https://crm.example.test/agency/${AGENCY}/meta-ads?client=all&range=last_7d` });
    await expect(run({ agency_id: "44444444-2222-4333-8444-555555555555", range: "last_7d" })).rejects.toThrow(/not a member/);
  });

  it("needs the module to look and meta_ads.launch to create, activate or read the connection", async () => {
    const noLaunch = setup({ permissions: [] });
    expect(await noLaunch("list_meta_campaigns")({ sub_account_id: SUB })).toHaveLength(1);
    for (const [name, args] of [
      ["create_meta_campaign", { ...input, create_in_meta: true }],
      ["set_meta_campaign_active", { launch_id: LAUNCH, active: true }],
      ["launch_meta_campaign", { launch_id: LAUNCH }],
      ["list_meta_ad_accounts", {}],
      ["search_meta_interests", { q: "yoga" }],
      ["check_meta_placements", input],
    ] as const)
      await expect(noLaunch(name)({ sub_account_id: SUB, ...args })).rejects.toThrow(/permission/);
    await expect(setup({ modules: [] })("list_meta_campaigns")({ sub_account_id: SUB })).rejects.toThrow(/isn't turned on/);
    expect(calls.some((c) => c[0] === "launch" || c[0] === "active" || c[0] === "draft")).toBe(false);
  });

  it("lists live campaigns, ad sets and ads with the module only", async () => {
    const t = setup({ permissions: [] });
    expect(await t("list_live_meta_campaigns")({ sub_account_id: SUB, ad_account_id: "act_777777", status: ["ACTIVE"], limit: 10, after: "X" })).toEqual({ adAccountId: "act_123456", currency: "INR", campaigns: [{ id: "100", daily_budget: 500 }], nextCursor: "CUR" });
    expect(calls).toContainEqual(["liveCampaigns", SUB, { adAccountId: "act_777777", status: ["ACTIVE"], limit: 10, after: "X" }]);
    await t("list_live_meta_adsets")({ sub_account_id: SUB, campaign_id: "100", limit: 25 });
    expect(calls).toContainEqual(["liveAdsets", SUB, expect.objectContaining({ campaignId: "100" })]);
    expect(await t("list_live_meta_ads")({ sub_account_id: SUB, adset_id: "200", limit: 25 })).toMatchObject({ ads: [{ id: "300" }] });
    expect(calls).toContainEqual(["liveAds", SUB, expect.objectContaining({ adsetId: "200" })]);
    await expect(setup({ modules: [] })("list_live_meta_ads")({ sub_account_id: SUB })).rejects.toThrow(/isn't turned on/);
  });

  it("changes live objects, passing on only what was asked", async () => {
    const t = setup();
    await t("set_meta_object_status")({ sub_account_id: SUB, object_type: "ad", object_id: "300", status: "ACTIVE" });
    expect(calls).toContainEqual(["liveStatus", SUB, { kind: "ad", id: "300", status: "ACTIVE", adAccountId: undefined }]);
    await t("update_meta_campaign")({ sub_account_id: SUB, campaign_id: "100", daily_budget: 750, spend_cap: null });
    expect(calls).toContainEqual(["liveCampaign", SUB, "100", { dailyBudget: 750, spendCap: null }, { adAccountId: undefined }]);
    await t("update_meta_adset")({ sub_account_id: SUB, ad_account_id: "act_777777", adset_id: "200", bid_amount: 20, end_time: null, targeting: { ageMin: 30 } });
    expect(calls).toContainEqual(["liveAdset", SUB, "200", { bidAmount: 20, endTime: null, targeting: { ageMin: 30 } }, { adAccountId: "act_777777" }]);
  });

  it("adds ad sets and ads to existing campaigns, paused, and says to ask before activating", async () => {
    const t = setup();
    const set = (await t("create_meta_adset")({ sub_account_id: SUB, campaign_id: "100", adset: input.adset, budget: { type: "daily", amount: 300 } })) as { next: string };
    expect(calls).toContainEqual(["newAdset", SUB, "100", { adset: input.adset, budget: { type: "daily", amount: 300 } }, { adAccountId: undefined }]);
    expect(set.next).toMatch(/adset_id 250.*ask before calling set_meta_object_status/);
    const ad = () => t("create_meta_ad")({ sub_account_id: SUB, adset_id: "200", ad: input.ad }) as Promise<{ next: string }>;
    expect(await ad()).toMatchObject({ status: "PAUSED", next: expect.stringMatching(/ask before/) });
    adProcessing = true;
    expect(await ad()).toMatchObject({ status: "PROCESSING", next: expect.stringMatching(/call create_meta_ad again/) });
  });

  it("needs meta_ads.launch for every live change", async () => {
    const noLaunch = setup({ permissions: ["meta_ads.view", "meta_ads.manage"] });
    for (const name of ["set_meta_object_status", "update_meta_campaign", "update_meta_adset", "create_meta_adset", "create_meta_ad"]) await expect(noLaunch(name)({ sub_account_id: SUB })).rejects.toThrow(/permission/);
    expect(calls).toEqual([]);
  });

  it("registers schemas an MCP client can list, and never returns the token", async () => {
    const server = new McpServer({ name: "t", version: "1" });
    const ctx = {
      userId: "u",
      origin: "https://crm.example.test",
      as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
      service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
      account: async () => ({ level: "admin", modules: ["meta_ads"], permissions: ["meta_ads.launch"], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
    };
    metaAdsTools(toolRegistrar(server), ctx as never);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "c", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const { tools } = await client.listTools();
    const create = tools.find((t) => t.name === "create_meta_campaign")!;
    expect(Object.keys(create.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["campaign", "budget", "adset", "ad", "identity", "create_in_meta"]));
    expect(tools.find((t) => t.name === "set_meta_campaign_active")!.annotations).toMatchObject({ destructiveHint: true });
    for (const name of ["set_meta_object_status", "update_meta_campaign", "update_meta_adset"]) {
      const live = tools.find((t) => t.name === name)!;
      expect(live.annotations).toMatchObject({ destructiveHint: true });
      expect(live.description).toMatch(/Always ask the user before setting ACTIVE/);
    }
    for (const name of ["list_live_meta_campaigns", "list_live_meta_adsets", "list_live_meta_ads"]) expect(tools.find((t) => t.name === name)!.annotations).toMatchObject({ readOnlyHint: true });
    // A misspelled setting is refused, not dropped; so is a status Meta has but nobody should set here.
    for (const args of [{ campaign_id: "100", dailyBudget: 5 }, { campaign_id: "100", status: "DELETED" }, { campaign_id: "100/adsets", name: "x" }]) {
      const bad = await client.callTool({ name: "update_meta_campaign", arguments: { sub_account_id: SUB, ...args } });
      expect(bad.isError).toBe(true);
    }
    expect(calls.some((c) => c[0] === "liveCampaign")).toBe(false);
    // Advantage+ creative is off unless asked for, and the ids go in the link.
    await client.callTool({ name: "create_meta_ad", arguments: { sub_account_id: SUB, adset_id: "200", ad: input.ad } });
    expect(calls.find((c) => c[0] === "newAd")![3]).toMatchObject({ ad: { advantageCreative: { enabled: false, features: {}, music: false }, utm: { ids: true } } });
    const res = await client.callTool({ name: "list_meta_ad_accounts", arguments: { sub_account_id: SUB } });
    const text = (res.content as { text: string }[])[0]!.text;
    expect(JSON.parse(text)).toMatchObject({
      linked: [
        { id: "act_123456", name: "Shop", connection: "facebook_login" },
        { id: "act_777777", name: "Courses", connection: "agency" },
      ],
    });
    expect(Object.keys(create.inputSchema.properties ?? {})).toContain("ad_account_id");
    expect(text).not.toContain("abcd");
    await client.close();
  });
});
