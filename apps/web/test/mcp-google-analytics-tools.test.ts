import { beforeEach, describe, expect, it, vi } from "vitest";

// The Google Analytics MCP tools with the core functions replaced: the report needs Reporting, linking follows
// app.can_client_ga (gaClientAccess), the agency's connection only for its GA people, and no token is ever returned.
vi.mock("server-only", () => ({}));
const SUB = "33333333-2222-4333-8444-555555555555";
const AGENCY = "44444444-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
let access = { allowed: true, managed: false };
let agencyAccess: { role: string; permissions: string[] } | null = null;
let link: Record<string, unknown> | null = null;
const props = (id: string) => [{ propertyId: id, propertyName: `P${id}`, accountName: "Acc", accountId: "1" }];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    gaClientAccess: async () => access,
    getAgencyAccess: async () => agencyAccess,
    getGaLink: async () => link,
    clientGaClient: async () => ({ who: "client" }),
    agencyGaClient: async () => ({ who: "agency" }),
    listGaProperties: async (c: { who: string }) => props(c.who === "client" ? "111" : "222"),
    linkGaProperty: async (_tx: unknown, _scope: unknown, input: { propertyId: string; source: string }, client: { who: string }) => {
      calls.push(["link", input, client.who]);
      return { id: "l", subAccountId: SUB, source: input.source, googleEmail: null, propertyId: input.propertyId, propertyName: "Site", accountName: "Acc", timeZone: "Asia/Kolkata", currency: "INR", measurementId: "G-TEST1234", updatedAt: new Date() };
    },
    unlinkGaProperty: async () => void calls.push(["unlink"]),
    disconnectClientGa: async () => void calls.push(["disconnect"]),
    removeAgencyGaConnection: async () => void calls.push(["agency-disconnect"]),
    listAgencyGaLinks: async () => [{ subAccountId: SUB, name: "Clinic", management: "managed", link: null }],
    gaReport: async (_tx: unknown, _s: string, propertyId: string, range: { since: string; until: string }) => {
      calls.push(["report", propertyId, range]);
      const zero = { sessions: 10, totalUsers: 8, newUsers: 3, activeUsers: 7, engagedSessions: 6, engagementSeconds: 70, keyEvents: 1, engagementRate: 0.6, bounceRate: 0.4, avgEngagementSeconds: 10 };
      return {
        propertyId,
        totals: zero,
        previous: zero,
        days: [],
        countries: [{ dim1: "India", dim2: "", dim3: "", ...zero }],
        regions: [],
        cities: [],
        sources: [],
        campaigns: [{ dim1: "google", dim2: "cpc", dim3: "diwali", ...zero }],
        landingPages: [],
        devices: [],
        sync: { syncedAt: null, backfilledFrom: null, error: null },
      };
    },
  };
});

const { googleAnalyticsTools } = await import("../src/lib/mcp/tools-google-analytics");

function setup(level: string, modules = ["reporting"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, scope: { agencyId: AGENCY, subAccountId: SUB, userId: "u" } }),
  };
  googleAnalyticsTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP Google Analytics tools", () => {
  beforeEach(() => {
    calls.length = 0;
    access = { allowed: true, managed: false };
    agencyAccess = null;
    link = { source: "client", googleEmail: "me@example.com", propertyId: "111", propertyName: "Site", accountName: "Acc", measurementId: "G-TEST1234", timeZone: null, currency: null };
  });

  it("the report needs Reporting and a linked property; breakdowns are named", async () => {
    const out = (await setup("user")("get_google_analytics_report")({ range: "last_7d", top: 10 })) as Record<string, unknown>;
    expect(out).toMatchObject({ property: { property_id: "111", connection: "client's own (me@example.com)" }, range: { preset: "last_7d" }, countries: [{ country: "India", sessions: 10 }], campaigns: [{ source: "google", medium: "cpc", campaign: "diwali" }] });
    expect(JSON.stringify(out)).not.toContain("dim1");
    await setup("user")("get_google_analytics_report")({ since: "2026-12-01", until: "2026-12-05", top: 10 });
    expect(calls.at(-1)).toEqual(["report", "111", { preset: "custom", since: "2026-12-01", until: "2026-12-05" }]);
    await expect(setup("user", ["contacts"])("get_google_analytics_report")({ range: "last_7d" })).rejects.toThrow("Reporting");
    link = null;
    await expect(setup("user")("get_google_analytics_report")({ range: "last_7d" })).rejects.toThrow("No GA4 property");
  });

  it("linking: only people who may change it; the agency's connection only for its GA people", async () => {
    expect(await setup("admin")("list_ga_properties")({})).toMatchObject({ connections: [{ source: "client", properties: [{ propertyId: "111" }] }] });
    await setup("admin")("link_ga_property")({ property_id: "properties/111", source: "client" });
    expect(calls).toEqual([["link", { propertyId: "properties/111", source: "client" }, "client"]]);
    await expect(setup("admin")("link_ga_property")({ property_id: "222", source: "agency" })).rejects.toThrow("not a member");
    agencyAccess = { role: "owner", permissions: ["agency_sections.google_analytics"] };
    expect(await setup("admin")("list_ga_properties")({})).toMatchObject({ connections: [{ source: "client" }, { source: "agency", properties: [{ propertyId: "222" }] }] });
    await setup("admin")("link_ga_property")({ property_id: "222", source: "agency" });
    expect(calls.at(-1)).toEqual(["link", { propertyId: "222", source: "agency" }, "agency"]);
    access = { allowed: false, managed: true };
    await expect(setup("user")("link_ga_property")({ property_id: "111", source: "client" })).rejects.toThrow("Your agency manages Google Analytics");
    await expect(setup("user")("unlink_ga_property")({})).rejects.toThrow("Your agency manages Google Analytics");
    access = { allowed: false, managed: false };
    await expect(setup("user")("disconnect_client_ga")({})).rejects.toThrow("Only admins");
  });

  it("agency tools: the Google Analytics section and the connect permission", async () => {
    agencyAccess = { role: "staff", permissions: ["agency_sections.google_analytics"] };
    await expect(setup("admin")("disconnect_agency_ga")({ agency_id: AGENCY })).rejects.toThrow("Connect Google Analytics permission");
    agencyAccess = { role: "staff", permissions: ["agency_analytics.connect"] };
    await expect(setup("admin")("list_ga_clients")({ agency_id: AGENCY })).rejects.toThrow();
    agencyAccess = { role: "staff", permissions: ["agency_sections.google_analytics", "agency_analytics.connect"] };
    expect(await setup("admin")("list_ga_clients")({ agency_id: AGENCY })).toMatchObject({ clients: [{ sub_account_id: SUB, link: null }] });
    await setup("admin")("disconnect_agency_ga")({ agency_id: AGENCY });
    expect(calls).toEqual([["agency-disconnect"]]);
  });
});
