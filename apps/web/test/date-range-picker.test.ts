import { FILTER_DATE_OPTIONS } from "@asr/core/date-range";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The date picker's button and what it sends in a filter form (docs/DATE-RANGES.md); its menu is covered by the e2e tests.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/s/s1/reporting",
  useSearchParams: () => new URLSearchParams("tab=x"),
}));
const { DateRangeInput, DateRangePicker } = await import("../src/components/date-range-picker");
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe("date range picker", () => {
  it("names the dates now", () => {
    expect(html(createElement(DateRangePicker, { value: { range: "this_month" } }))).toContain('aria-label="Date range: This month"');
    expect(html(createElement(DateRangePicker, { value: {}, options: FILTER_DATE_OPTIONS, prefix: "Added" }))).toContain("Added: Any time");
    expect(html(createElement(DateRangePicker, { value: { range: "custom", from: "2026-12-01", to: "2026-12-05" } }))).toMatch(/aria-label="Date range: [^"]*1[^"]*5 Dec 2026"/);
  });

  it("sends range, from and to with a form, and nothing for any time", () => {
    const input = (value: { range?: string; from?: string; to?: string }) => html(createElement(DateRangeInput, { value, options: FILTER_DATE_OPTIONS })).match(/<input[^>]*>/g) ?? [];
    expect(input({})).toEqual([]);
    // A preset's own days are for the button only.
    expect(input({ range: "7d", from: "2026-12-01", to: "2026-12-07" })).toEqual(['<input type="hidden" name="range" value="7d"/>']);
    expect(input({ range: "custom", from: "2026-12-01", to: "2026-12-07" })).toEqual([
      '<input type="hidden" name="range" value="custom"/>',
      '<input type="hidden" name="from" value="2026-12-01"/>',
      '<input type="hidden" name="to" value="2026-12-07"/>',
    ]);
  });
});
