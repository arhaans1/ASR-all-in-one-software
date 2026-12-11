import { describe, expect, it } from "vitest";
import { defaultPipeline, pipelineCookie } from "../src/pipelines";

describe("defaultPipeline", () => {
  const empty = { id: "a", openDeals: 0 };
  const busy = { id: "b", openDeals: 2 };
  const other = { id: "c", openDeals: 5 };

  it("opens the pipeline used last, even when it's empty", () => {
    expect(defaultPipeline([empty, busy], "a")).toBe(empty);
  });

  it("otherwise opens the first pipeline with open deals", () => {
    expect(defaultPipeline([empty, busy, other])).toBe(busy);
    expect(defaultPipeline([empty, busy], "deleted-id")).toBe(busy);
  });

  it("falls back to the first pipeline, or none", () => {
    expect(defaultPipeline([empty, { id: "d", openDeals: 0 }])).toBe(empty);
    expect(defaultPipeline([])).toBeUndefined();
  });

  it("keeps the cookie per client account", () => {
    expect(pipelineCookie("1234")).toBe("asr_pipeline_1234");
  });
});
