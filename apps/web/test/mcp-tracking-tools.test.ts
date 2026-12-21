import { beforeEach, describe, expect, it, vi } from "vitest";

// save_meta_dataset / send_meta_test_event / get_tracking / set_tracking with the core functions replaced: the token is
// write-only (never in a reply), datasets are idempotent by pixel id, set_tracking changes only what's passed, admin-only.
vi.mock("server-only", () => ({}));
const SUB = "33333333-2222-4333-8444-555555555555";
const FUNNEL = "11111111-1111-4111-8111-111111111111";
const D1 = "22222222-2222-4222-8222-222222222222";
const TOKEN = "EAAGsecretTOKENvalue1234567890abcd";
const calls: unknown[][] = [];
type Dataset = { id: string; name: string; pixelId: string; tokenHint: string | null; hasToken: boolean; testEventCode: string | null; enabled: boolean; lastTestAt: null; lastTestStatus: string | null };
let datasets: Dataset[] = [];
let site = { metaDatasetId: "", headCode: "", bodyCode: "", autoEvents: {} as Record<string, unknown> };
let funnel = { metaDatasetId: D1, headCode: "<script>clarity()</script>", bodyCode: "", autoEvents: { purchase: false } as Record<string, unknown> };
let ga4: string | null = null;
let testResult: unknown = { ok: true, eventsReceived: 1, testEventCode: "TEST1", fbtraceId: "abc" };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listMetaDatasets: async () => datasets,
    saveMetaDataset: async (_tx: unknown, _scope: unknown, input: Record<string, string>, id?: string) => {
      calls.push(["dataset", input, id]);
      const row = { id: id ?? D1, name: input.name!, pixelId: input.pixelId!, tokenHint: input.token ? input.token.slice(-4) : (datasets.find((d) => d.id === id)?.tokenHint ?? null), testEventCode: input.testEventCode || null, enabled: true, lastTestAt: null, lastTestStatus: null };
      datasets = [...datasets.filter((d) => d.id !== row.id), { ...row, hasToken: row.tokenHint != null }];
      return row.id;
    },
    setMetaDatasetEnabled: async (_tx: unknown, _s: string, id: string, enabled: boolean) => void calls.push(["enabled", id, enabled]),
    sendMetaTestEvent: async () => testResult,
    getSiteTracking: async () => site,
    getSiteGa4MeasurementId: async () => ga4,
    setSiteGa4MeasurementId: async (_tx: unknown, _scope: unknown, value: string) => (calls.push(["ga4", value]), (ga4 = value.trim().toUpperCase() || null)),
    getFunnel: async (_tx: unknown, _s: string, id: string) => (id === FUNNEL ? { id, settings: funnel } : null),
    saveSiteTracking: async (_tx: unknown, _scope: unknown, input: typeof site) => (calls.push(["site", input]), (site = input)),
    saveFunnelTracking: async (_tx: unknown, _s: string, id: string, input: typeof funnel) => (calls.push(["funnel", id, input]), (funnel = input)),
    trackingCoverage: async (_tx: unknown, _s: string, days: number) => {
      const zero = { leads: 0, fromMeta: 0, campaign: 0, adset: 0, ad: 0, campaignId: 0, adsetId: 0, adId: 0, placement: 0, fbc: 0, fbp: 0, email: 0, phone: 0 };
      calls.push(["coverage", days]);
      return { timeZone: "Asia/Kolkata", totals: { ...zero, leads: 2 }, days: [{ day: "2026-12-15", ...zero, leads: 2 }] };
    },
  };
});

const { trackingTools } = await import("../src/lib/mcp/tools-tracking");

function setup(level: string, modules = ["funnels"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  trackingTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP tracking tools", () => {
  beforeEach(() => {
    calls.length = 0;
    datasets = [];
    site = { metaDatasetId: "", headCode: "", bodyCode: "", autoEvents: {} };
    funnel = { metaDatasetId: D1, headCode: "<script>clarity()</script>", bodyCode: "", autoEvents: { purchase: false } };
    ga4 = null;
  });

  it("adds a dataset with its token, which is never in the reply", async () => {
    const out = await setup("admin")("save_meta_dataset")({ sub_account_id: SUB, pixel_id: "123456789012345", conversions_api_token: TOKEN, test_event_code: "TEST1" });
    expect(calls[0]).toEqual(["dataset", { name: "Meta pixel 123456789012345", pixelId: "123456789012345", token: TOKEN, testEventCode: "TEST1" }, undefined]);
    expect(out).toMatchObject({ created: true, id: D1, pixel_id: "123456789012345", has_token: true, test_event_code: "TEST1", url: `https://crm.example.test/s/${SUB}/pages/tracking` });
    expect(JSON.stringify(out)).not.toContain(TOKEN.slice(0, 12));
  });

  it("the same pixel is updated: the saved token and test code stay unless passed", async () => {
    const run = setup("admin");
    await run("save_meta_dataset")({ pixel_id: "123456789012345", name: "Main pixel", conversions_api_token: TOKEN, test_event_code: "TEST1" });
    calls.length = 0;
    const out = await run("save_meta_dataset")({ pixel_id: "123456789012345", enabled: false });
    expect(calls).toEqual([["dataset", { name: "Main pixel", pixelId: "123456789012345", token: "", testEventCode: "TEST1" }, D1], ["enabled", D1, false]]);
    expect(out).toMatchObject({ created: false, has_token: true });
  });

  it("send_meta_test_event reports Meta's answer", async () => {
    expect(await setup("admin")("send_meta_test_event")({ dataset_id: D1 })).toEqual({ ok: true, events_received: 1, test_event_code: "TEST1", fbtrace_id: "abc" });
    testResult = { ok: false, error: "Invalid OAuth access token", fbtraceId: "x" };
    expect(await setup("admin")("send_meta_test_event")({ dataset_id: D1 })).toEqual({ ok: false, error: "Meta didn't accept the test event: Invalid OAuth access token", fbtrace_id: "x" });
  });

  it("set_tracking on the site changes only what's passed, with automatic events merged", async () => {
    datasets = [{ id: D1, name: "Main", pixelId: "123456789012345", tokenHint: "abcd", hasToken: true, testEventCode: null, enabled: true, lastTestAt: null, lastTestStatus: null }];
    site = { metaDatasetId: "", headCode: "<!-- ga -->", bodyCode: "", autoEvents: { lead: false, names: { Purchase: "Bought" } } };
    const out = await setup("admin")("set_tracking")({ meta_dataset_id: D1, auto_events: { view_content: true, names: { Schedule: "CallBooked" } } });
    expect(calls).toEqual([["site", { metaDatasetId: D1, headCode: "<!-- ga -->", bodyCode: "", autoEvents: { lead: false, viewContent: true, names: { Purchase: "Bought", Schedule: "CallBooked" } } }]]);
    expect(out).toMatchObject({ site: { meta_dataset: { id: D1, pixel_id: "123456789012345" }, head_code: "<!-- ga -->" } });
  });

  it("set_tracking sets the site's own GA4 Measurement ID (site-wide only); get_tracking shows it", async () => {
    const out = await setup("admin")("set_tracking")({ ga4_measurement_id: "g-site1234" });
    expect(calls[0]).toEqual(["ga4", "g-site1234"]);
    expect(out).toMatchObject({ site: { ga4_measurement_id: "G-SITE1234" } });
    expect(await setup("user")("get_tracking")({})).toMatchObject({ site: { ga4_measurement_id: "G-SITE1234" } });
    await setup("admin")("set_tracking")({ ga4_measurement_id: null });
    expect(calls).toContainEqual(["ga4", ""]);
    await expect(setup("admin")("set_tracking")({ funnel_id: FUNNEL, ga4_measurement_id: "G-SITE1234" })).rejects.toThrow("site-wide");
    await expect(setup("user")("set_tracking")({ ga4_measurement_id: "G-SITE1234" })).rejects.toThrow();
  });

  it("a funnel's dataset set to null uses the site's; its code stays", async () => {
    const out = await setup("admin")("set_tracking")({ funnel_id: FUNNEL, meta_dataset_id: null });
    expect(calls).toEqual([["funnel", FUNNEL, { metaDatasetId: "", headCode: "<script>clarity()</script>", bodyCode: "" }]]);
    expect(out).toMatchObject({ funnel: { meta_dataset: null, uses_site_dataset: true, head_code: "<script>clarity()</script>" }, url: `https://crm.example.test/s/${SUB}/funnels/${FUNNEL}?tab=tracking` });
    await expect(setup("admin")("set_tracking")({ funnel_id: D1, head_code: "" })).rejects.toThrow("No funnel with that id");
  });

  it("anyone with Funnels reads tracking; only admins change it; without Funnels, nothing", async () => {
    expect(await setup("user")("get_tracking")({ funnel_id: FUNNEL })).toMatchObject({ funnel: { uses_site_dataset: false } });
    await expect(setup("user")("set_tracking")({ head_code: "" })).rejects.toThrow("Only admins can change tracking.");
    await expect(setup("user")("save_meta_dataset")({ pixel_id: "12345" })).rejects.toThrow("Only admins can change tracking.");
    await expect(setup("admin", ["contacts"])("get_tracking")({})).rejects.toThrow("isn't turned on for you");
  });

  it("get_tracking_coverage needs Contacts and answers per day and in total", async () => {
    const out = (await setup("user", ["contacts"])("get_tracking_coverage")({ days: 7 })) as { time_zone: string; totals: Record<string, number>; days: unknown[] };
    expect(out.time_zone).toBeTruthy();
    expect(Object.keys(out.totals).sort()).toEqual(["ad", "ad_id", "adset", "adset_id", "campaign", "campaign_id", "email", "fbc", "fbp", "from_meta", "leads", "phone", "placement"]);
    expect(out.days).toEqual([expect.objectContaining({ day: "2026-12-15", leads: 2, from_meta: 0 })]);
    expect(calls).toContainEqual(["coverage", 7]);
    await expect(setup("admin", ["funnels"])("get_tracking_coverage")({})).rejects.toThrow("isn't turned on for you");
  });
});
