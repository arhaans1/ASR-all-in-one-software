import { beforeEach, describe, expect, it } from "vitest";
import { AdsError, buildAdsReport, clearMetaCache, detectResultEvents, MetaClient, type AdsConfig, type AdsReport } from "../src";
import { ACT, bigGraph, inRounds, type GraphFakeOptions } from "./meta-graph-fake";

const TOKEN = "EAAB" + "q".repeat(60);
const sel = { preset: "custom" as const, since: "2025-12-01", until: "2025-12-30" };
const configs: AdsConfig[] = [
  { accountId: ACT, mode: "auto", standard: true, customConversions: [], campaignFilter: null },
  { accountId: ACT, mode: "purchase", standard: true, customConversions: ["903"], campaignFilter: null },
  { accountId: ACT, mode: "schedule", standard: true, customConversions: [], campaignFilter: null },
];

async function report(config: AdsConfig, audience: "team" | "client", opts: GraphFakeOptions = {}) {
  clearMetaCache();
  const g = bigGraph(opts);
  const r = inRounds(g.fetch);
  const out = await buildAdsReport(new MetaClient(TOKEN, null, r.fetch), config, sel, audience);
  const { updatedAt: _, ...rest } = out;
  return { report: rest as Omit<AdsReport, "updatedAt">, calls: g.calls, rounds: r.rounds() };
}

beforeEach(() => clearMetaCache());

describe("meta ads report: fewer round trips to Meta", () => {
  it("gives the same report whether Meta answers ?ids= lookups or they fall back to one request per object", async () => {
    for (const config of configs) {
      for (const audience of ["team", "client"] as const) {
        const batched = await report(config, audience);
        const oneByOne = await report(config, audience, { ids: false });
        const noPreview = await report(config, audience, { previewDenied: true });
        expect(batched.report).toEqual(oneByOne.report);
        expect(oneByOne.calls.some((c) => c.startsWith("?ids="))).toBe(true); // tried, refused, then one by one
        if (batched.report.ads?.length) {
          expect(oneByOne.calls).toContain("ad0");
          expect(batched.calls).not.toContain("ad0");
        }
        // Without the preview permission only the preview links go; thumbnails stay.
        expect(noPreview.report).toEqual({ ...batched.report, ads: batched.report.ads?.map((ad) => ({ ...ad, previewUrl: null })) });
      }
    }
    const { report: r } = await report(configs[0]!, "team");
    expect(r.ads!.filter((ad) => ad.thumbnail).length).toBeGreaterThan(20);
    expect(r.breakdown.map((b) => b.label)).toEqual(expect.arrayContaining(["Conversion 0", "Shared conversion 3"]));
  });

  it("waits for far fewer Meta round trips on a cold cache, and reads the ad set list once", async () => {
    const auto = await report(configs[0]!, "team");
    const sales = await report(configs[1]!, "team");
    // Before: 15 round trips and 64 requests for each (two per thumbnail, one per deleted ad set or shared conversion).
    expect(auto.rounds).toBeLessThanOrEqual(6);
    expect(sales.rounds).toBeLessThanOrEqual(7);
    expect(auto.calls.length).toBeLessThanOrEqual(16);
    expect(sales.calls.length).toBeLessThanOrEqual(16);
    for (const run of [auto, sales]) expect(run.calls.filter((c) => c === `${ACT}/adsets`)).toHaveLength(1);
  });

  it("doesn't read the ad set list again while it is fresh", async () => {
    const g = bigGraph();
    const client = new MetaClient(TOKEN, null, g.fetch);
    await buildAdsReport(client, configs[0]!, sel, "team");
    await buildAdsReport(client, configs[0]!, { preset: "custom", since: "2025-10-01", until: "2025-10-30" }, "team");
    await detectResultEvents(client, ACT, null, new Date("2025-12-31T06:00:00Z"));
    expect(g.calls.filter((c) => c === `${ACT}/adsets`)).toHaveLength(1);
    expect(g.calls.filter((c) => c === `${ACT}/customconversions`)).toHaveLength(1);
  });

  it("an expired token still fails with Meta's message, with nothing left running unhandled", async () => {
    const g = bigGraph();
    const expired = (async (input: string | URL | Request, init?: RequestInit) =>
      String(input).includes("/insights") ? new Response(JSON.stringify({ error: { code: 190, message: "expired" } }), { status: 400 }) : g.fetch(input, init)) as typeof fetch;
    for (const config of configs) {
      clearMetaCache();
      const err = await buildAdsReport(new MetaClient(TOKEN, null, expired), config, sel, "team").catch((e) => e);
      expect(err).toBeInstanceOf(AdsError);
    }
  });
});
