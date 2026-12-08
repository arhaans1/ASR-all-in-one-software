import { describe, expect, it } from "vitest";
import { dealFilterCount, dealFilterOptions, dealMatches, filterStages } from "../src/deal-filter";

const now = new Date("2026-12-07T12:00:00Z");
const day = (n: number) => new Date(now.getTime() - n * 86400000);
const deal = (o: Partial<{ ownerName: string | null; tags: string[]; source: string | null; value: number; createdAt: Date }>) => ({
  ownerName: null,
  tags: [],
  source: null,
  value: 0,
  createdAt: now,
  ...o,
});

describe("deal filters", () => {
  it("match owner, tag (any case), source, value range and added within N days", () => {
    const d = deal({ ownerName: "Asha", tags: ["VIP"], source: "Facebook", value: 5000, createdAt: day(10) });
    expect(dealMatches(d, {}, now)).toBe(true);
    expect(dealMatches(d, { owner: "Asha" }, now)).toBe(true);
    expect(dealMatches(d, { owner: "Ravi" }, now)).toBe(false);
    expect(dealMatches(d, { owner: "none" }, now)).toBe(false);
    expect(dealMatches(deal({}), { owner: "none" }, now)).toBe(true);
    expect(dealMatches(d, { tag: "vip" }, now)).toBe(true);
    expect(dealMatches(d, { tag: "hot" }, now)).toBe(false);
    expect(dealMatches(d, { source: "Facebook" }, now)).toBe(true);
    expect(dealMatches(d, { source: "none" }, now)).toBe(false);
    expect(dealMatches(deal({}), { source: "none" }, now)).toBe(true);
    expect(dealMatches(d, { minValue: 5000, maxValue: 5000 }, now)).toBe(true);
    expect(dealMatches(d, { minValue: 5001 }, now)).toBe(false);
    expect(dealMatches(d, { maxValue: 4999 }, now)).toBe(false);
    expect(dealMatches(d, { addedDays: 30 }, now)).toBe(true);
    expect(dealMatches(d, { addedDays: 7 }, now)).toBe(false);
    expect(dealMatches(d, { owner: "Asha", tag: "VIP", addedDays: 7 }, now)).toBe(false);
  });

  it("recount stage totals and keep the stages untouched with no filter", () => {
    const stages = [
      { id: "s1", total: 300, opportunities: [deal({ value: 100, ownerName: "Asha" }), deal({ value: 200 })] },
      { id: "s2", total: 50, opportunities: [deal({ value: 50, ownerName: "Asha" })] },
    ];
    expect(filterStages(stages, {}, now)).toBe(stages);
    const out = filterStages(stages, { owner: "Asha" }, now);
    expect(out.map((s) => [s.id, s.opportunities.length, s.total])).toEqual([
      ["s1", 1, 100],
      ["s2", 1, 50],
    ]);
    expect(dealFilterCount({ owner: "Asha", minValue: 0 })).toBe(2);
    expect(dealFilterCount({ owner: "" })).toBe(0);
  });

  it("offer the owners, tags and sources on screen, each once", () => {
    const opts = dealFilterOptions([
      { opportunities: [deal({ ownerName: "Ravi", tags: ["vip", "Hot"], source: "Ads" }), deal({ tags: ["VIP"] })] },
      { opportunities: [deal({ ownerName: "Asha", source: "Ads" })] },
    ]);
    expect(opts).toEqual({ owners: ["Asha", "Ravi"], noOwner: true, tags: ["Hot", "vip"], sources: ["Ads"], noSource: true });
  });
});
