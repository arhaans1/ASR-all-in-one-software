import { describe, expect, it } from "vitest";
import { shortPage, siteOf, touchLine, touchSummary } from "../src/tracking-fields";

describe("touchSummary", () => {
  it("reads the first touch from first_* keys, the landing page and the referrer", () => {
    const t = touchSummary(
      {
        first_utm_source: "fb",
        first_utm_medium: "cpc",
        first_utm_campaign: "cam-webinar-oct",
        first_utm_ad: "Video 3",
        landing_page_url: "https://crm.asrmediapro.com/p/bpa-ads?utm_source=fb",
        initial_referrer: "https://www.instagram.com/",
        utm_source: "email",
      },
      "first",
    );
    expect(t).toEqual({
      channel: "fb / cpc",
      source: "fb",
      medium: "cpc",
      campaign: "cam-webinar-oct",
      ad: "Video 3",
      page: "https://crm.asrmediapro.com/p/bpa-ads?utm_source=fb",
      referrer: "https://www.instagram.com/",
    });
    expect(touchLine(t!)).toBe("fb / cpc / cam-webinar-oct");
  });

  it("names the ad network of a click id, else the referrer's site, else Direct", () => {
    expect(touchSummary({ gclid: "abc", event_source_url: "https://x.test/a" }, "latest")?.channel).toBe("Google ad");
    expect(touchSummary({ first_fbclid: "abc" }, "first")?.channel).toBe("Facebook / Instagram ad");
    expect(touchSummary({ initial_referrer: "https://www.google.com/search?q=x" }, "first")?.channel).toBe("google.com");
    expect(touchSummary({ landing_page_url: "https://x.test/" }, "first")?.channel).toBe("Direct");
    // The referrer belongs to the first touch only.
    expect(touchSummary({ initial_referrer: "https://www.google.com/" }, "latest")).toBeNull();
  });

  it("is null when nothing was tracked, ignoring blanks and ids that aren't touches", () => {
    expect(touchSummary({}, "first")).toBeNull();
    expect(touchSummary({ utm_source: "  ", visitor_id: "v1", ip_address: "1.2.3.4" }, "latest")).toBeNull();
  });
});

describe("page helpers", () => {
  it("shortens addresses for display", () => {
    expect(shortPage("https://www.example.com/p/offer/?a=1")).toBe("example.com/p/offer");
    expect(shortPage("https://example.com/")).toBe("example.com");
    expect(siteOf("not a url")).toBe("not a url");
  });
});
