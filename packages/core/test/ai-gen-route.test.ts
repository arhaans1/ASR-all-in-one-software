import { describe, expect, it } from "vitest";
import { DEFAULT_ROUTING, pickRoute, type GenProvider } from "../src/ai-gen/catalog";

const keys = (...p: GenProvider[]) => (x: GenProvider) => p.includes(x);

describe("pickRoute", () => {
  it("keeps the agency's own choice even without a key (the runner then says which key to add)", () => {
    expect(pickRoute("copy", { provider: "openai", model: "gpt-5" }, keys("xai"))).toEqual({ provider: "openai", model: "gpt-5" });
  });
  it("uses the default when its provider has a key", () => {
    expect(pickRoute("copy", undefined, keys("anthropic", "xai"))).toEqual(DEFAULT_ROUTING.copy);
    expect(pickRoute("image", undefined, keys("openai"))).toEqual(DEFAULT_ROUTING.image);
  });
  it("falls back to xAI for every job type when only an xAI key is set", () => {
    expect(pickRoute("copy", undefined, keys("xai"))).toEqual({ provider: "xai", model: "grok-4" });
    expect(pickRoute("vision_qa", undefined, keys("xai"))).toEqual({ provider: "xai", model: "grok-4" });
    expect(pickRoute("page_build", undefined, keys("xai"))).toEqual({ provider: "xai", model: "grok-4" });
    expect(pickRoute("image", undefined, keys("xai"))).toEqual({ provider: "xai", model: "grok-imagine-image-2.0" });
  });
  it("never routes images to a provider without an image model, and keeps the default when no key fits", () => {
    expect(pickRoute("image", undefined, keys("anthropic", "openrouter"))).toEqual(DEFAULT_ROUTING.image);
    expect(pickRoute("copy", undefined, keys())).toEqual(DEFAULT_ROUTING.copy);
  });
});
