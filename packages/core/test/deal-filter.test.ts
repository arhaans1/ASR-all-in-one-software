import { describe, expect, it } from "vitest";
import { dealFilterCount, dealFilterOptions, dealMatches, filterStages } from "../src/deal-filter";

const deal = (o: Partial<{ ownerName: string | null; tags: string[]; source: string | null; value: number }>) => ({
  ownerName: null,
  tags: [],
  source: null,
  value: 0,
  ...o,
});

describe("deal filters", () => {
  it("match owner, tag (any case), source and value range", () => {
    const d = deal({ ownerName: "Asha", tags: ["VIP"], source: "Facebook", value: 5000 });
    expect(dealMatches(d, {})).toBe(true);
    expect(dealMatches(d, { owner: "Asha" })).toBe(true);
    expect(dealMatches(d, { owner: "Ravi" })).toBe(false);
    expect(dealMatches(d, { owner: "none" })).toBe(false);
    expect(dealMatches(deal({}), { owner: "none" })).toBe(true);
    expect(dealMatches(d, { tag: "vip" })).toBe(true);
    expect(dealMatches(d, { tag: "hot" })).toBe(false);
    expect(dealMatches(d, { source: "Facebook" })).toBe(true);
    expect(dealMatches(d, { source: "none" })).toBe(false);
    expect(dealMatches(deal({}), { source: "none" })).toBe(true);
    expect(dealMatches(d, { minValue: 5000, maxValue: 5000 })).toBe(true);
    expect(dealMatches(d, { minValue: 5001 })).toBe(false);
    expect(dealMatches(d, { maxValue: 4999 })).toBe(false);
    expect(dealMatches(d, { owner: "Asha", tag: "VIP", source: "none" })).toBe(false);
  });

  it("recount stage totals and keep the stages untouched with no filter", () => {
    const stages = [
      { id: "s1", total: 300, opportunities: [deal({ value: 100, ownerName: "Asha" }), deal({ value: 200 })] },
      { id: "s2", total: 50, opportunities: [deal({ value: 50, ownerName: "Asha" })] },
    ];
    expect(filterStages(stages, {})).toBe(stages);
    const out = filterStages(stages, { owner: "Asha" });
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
