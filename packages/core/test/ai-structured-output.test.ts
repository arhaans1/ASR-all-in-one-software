import { zodResponseFormat } from "openai/helpers/zod";
import { describe, expect, it } from "vitest";
import { aiPageSchema, aiSectionSchema } from "../src/page-schema";

// "Write it with AI" and "Rewrite with AI" send these schemas as OpenAI / xAI structured outputs (ai.ts, zodResponseFormat),
// which refuse a field that is only .optional() (it must be .nullable() or .nullish()) before any request is made. A
// section field added that way broke both for every OpenAI and xAI key, so each schema the page AI uses is converted here.
describe("page AI schemas for structured outputs", () => {
  it.each([
    ["page", aiPageSchema],
    ["section", aiSectionSchema],
  ])("the %s schema converts for OpenAI and xAI", (name, schema) => {
    expect(() => zodResponseFormat(schema, name)).not.toThrow();
    expect(zodResponseFormat(schema, name).json_schema.strict).toBe(true);
  });
});
