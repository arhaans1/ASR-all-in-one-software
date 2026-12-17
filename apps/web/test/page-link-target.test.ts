import { describe, expect, it } from "vitest";
import { newTabProps } from "@/components/page/link-target";

describe("page links: new tab only for outside sites", () => {
  it("keeps relative links and links to the page's own host in this tab", () => {
    expect(newTabProps("/paid-vsl-strategy-call-book?asr_c=t", "lp.example-coach.test")).toEqual({});
    expect(newTabProps("#book", "lp.example-coach.test")).toEqual({});
    expect(newTabProps("https://lp.example-coach.test/book?asr_c=t", "lp.example-coach.test")).toEqual({});
    expect(newTabProps("https://LP.Example-Coach.test/book", "lp.example-coach.test")).toEqual({});
  });

  it("opens other sites in a new tab, and full links before the host is known (server render)", () => {
    const outside = { target: "_blank", rel: "noopener noreferrer" };
    expect(newTabProps("https://calendly.com/x", "lp.example-coach.test")).toEqual(outside);
    expect(newTabProps("https://lp.example-coach.test.evil.test/x", "lp.example-coach.test")).toEqual(outside);
    expect(newTabProps("https://lp.example-coach.test/book", null)).toEqual(outside);
    expect(newTabProps("mailto:hi@example.com", "lp.example-coach.test")).toEqual({});
  });
});
