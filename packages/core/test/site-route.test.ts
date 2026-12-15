import { describe, expect, it } from "vitest";
import { parseSiteRoute } from "../src/public-cache";

const sub = "9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9";

describe("parseSiteRoute", () => {
  it("keeps the light flag only for pages built from sections", () => {
    expect(parseSiteRoute({ subAccountId: sub, slug: "book", kind: "sections", dynamic: false, light: true })).toEqual({ subAccountId: sub, slug: "book", kind: "sections", dynamic: false, light: true });
    expect(parseSiteRoute({ subAccountId: sub, slug: "home", kind: "html", dynamic: false, light: true })).toEqual({ subAccountId: sub, slug: "home", kind: "html", dynamic: false });
    expect(parseSiteRoute({ subAccountId: sub, slug: "pay", kind: "sections", dynamic: true })).toEqual({ subAccountId: sub, slug: "pay", kind: "sections", dynamic: true });
    expect(parseSiteRoute({ subAccountId: sub, slug: "x", kind: "sections", dynamic: false, light: "yes" })).not.toHaveProperty("light");
  });

  it("keeps the portal flag only with an account", () => {
    expect(parseSiteRoute({ subAccountId: sub, slug: null, kind: null, dynamic: false, portal: true })).toEqual({ subAccountId: sub, slug: null, kind: null, dynamic: false, portal: true, portalId: sub });
    expect(parseSiteRoute({ subAccountId: null, slug: null, kind: null, dynamic: false, portal: true })).not.toHaveProperty("portal");
    expect(parseSiteRoute({ subAccountId: sub, slug: null, kind: null, dynamic: false, portal: "yes" })).not.toHaveProperty("portal");
  });

  it("refuses anything malformed", () => {
    expect(parseSiteRoute(null)).toBeNull();
    expect(parseSiteRoute({ subAccountId: "nope", slug: "a", kind: "sections" })).toEqual({ subAccountId: null, slug: "a", kind: null, dynamic: false });
  });
});
