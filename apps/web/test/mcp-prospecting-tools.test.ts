import { describe, expect, it, vi } from "vitest";

// Website audit tools, with the core functions replaced: agency membership and the report shape.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const AUD = "22222222-2222-4333-8444-555555555555";
const audit = {
  id: AUD,
  agencyId: AG,
  businessName: "Smile Dental",
  url: "https://smile.example",
  finalUrl: "https://smile.example/",
  score: 62,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  createdBy: "u",
  result: {
    url: "https://smile.example",
    finalUrl: "https://smile.example/",
    title: "Smile",
    loadMs: 800,
    bytes: 1000,
    checks: [
      { key: "https", category: "trust", label: "Uses HTTPS", pass: true, detail: "", fix: "", weight: 3 },
      { key: "meta", category: "seo", label: "Has a meta description", pass: false, detail: "Missing", fix: "Add one", weight: 2 },
    ],
    scores: { overall: 62, seo: 50, trust: 100, speed: 70, conversion: 40 },
    socials: [],
  },
};
const calls: unknown[][] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getAgencyAccess: async (_tx: unknown, _u: string, agencyId: string) => (agencyId === AG ? { agencyId: AG, role: "agency_admin" } : null),
    runProspectAudit: async (_tx: unknown, scope: unknown, input: unknown) => (calls.push(["run", scope, input]), AUD),
    getProspectAudit: async (_tx: unknown, id: string) => (id === AUD ? audit : null),
    listProspectAudits: async () => [audit],
  };
});

const { prospectingTools } = await import("../src/lib/mcp/tools-prospecting");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: "u", origin: "https://crm.example.test", as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}) };
  prospectingTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP website audit tools", () => {
  it("runs an audit for the agency and returns what failed with fixes", async () => {
    const out = (await setup()("run_website_audit")({ agency_id: AG, business_name: "Smile Dental", url: "smile.example" })) as Record<string, unknown>;
    expect(calls[0]).toEqual(["run", { agencyId: AG, userId: "u" }, { businessName: "Smile Dental", url: "smile.example" }]);
    expect(out).toMatchObject({ score: 62, passed: ["Uses HTTPS"], failed: [{ area: "seo", check: "Has a meta description", fix: "Add one" }], reportUrl: `https://crm.example.test/agency/${AG}/prospecting/${AUD}` });
  });

  it("is for the agency's members only, and its own audits", async () => {
    await expect(setup()("list_website_audits")({ agency_id: OTHER })).rejects.toThrow(/not a member/);
    expect(await setup()("list_website_audits")({ agency_id: AG })).toHaveLength(1);
    await expect(setup()("get_website_audit")({ agency_id: AG, audit_id: OTHER })).rejects.toThrow(/No audit/);
  });
});
