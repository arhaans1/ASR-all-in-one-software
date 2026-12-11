import { describe, expect, it } from "vitest";
import { assertNoPlaceholders, findPlaceholders, FUNNEL_TEMPLATES } from "../src";

describe("placeholder copy", () => {
  it("finds [EDIT], the funnel templates' own [bracket placeholders] and common hand-written ones", () => {
    expect(findPlaceholders("[EDIT] Hi {{contact.first_name}}")).toEqual(["[EDIT]"]);
    expect(findPlaceholders({ sections: [{ heading: "[Headline: the result you help people get]", items: ["[Point 1]", "[One sentence.]"] }] })).toEqual([
      "[Headline: the result you help people get]",
      "[Point 1]",
      "[One sentence.]",
    ]);
    expect(findPlaceholders(["Subject: [Reminder subject]", "Book here: [Insert link]. Thanks, [Your name]"])).toEqual(["[Reminder subject]", "[Insert link]", "[Your name]"]);
  });

  it("leaves brackets that aren't placeholders alone", () => {
    expect(findPlaceholders("[FREE] Live today [1] see [our guide](https://x.in) [Live] [Webinar] a[i] [sic] [T.registered]")).toEqual([]);
  });

  it("catches every page placeholder a fresh template ships with", () => {
    const pvsl = FUNNEL_TEMPLATES.paid_vsl_call!;
    const sales = pvsl.steps.find((s) => s.key === "sales")!;
    const page = sales.page!({ funnelName: "F", settings: {} as never, ids: { subAccountId: "", pipelineId: null, stages: {}, webinarId: null, forms: {}, pagePaths: {} } });
    expect(findPlaceholders(page).length).toBeGreaterThan(5);
  });

  it("refuses a message that still has one", () => {
    expect(() => assertNoPlaceholders("Hello", "[EDIT] Hi Asha")).toThrow(/placeholder text: \[EDIT\]/);
    expect(() => assertNoPlaceholders("Hello", "Hi Asha")).not.toThrow();
  });
});
