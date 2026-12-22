import { afterEach, describe, expect, it, vi } from "vitest";
import { isPagesHost, pagesOrigin, parsePagesOrigin } from "../src/lib/pages-origin";

// Which address may be the isolated pages host (docs/FUNNELS.md "The pages host").
const APP = ["crm.asrmediapro.com", "app.agency.test"];

describe("PUBLIC_PAGES_ORIGIN", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is an https origin on a site of its own", () => {
    expect(parsePagesOrigin("https://pages.asrcdn.com", APP)).toBe("https://pages.asrcdn.com");
    expect(parsePagesOrigin(" https://Pages.asrcdn.com/ ", APP)).toBe("https://pages.asrcdn.com");
  });

  it("is refused where it could share cookies with the app, or is the app", () => {
    for (const bad of [
      "https://crm.asrmediapro.com",
      "https://pages.asrmediapro.com",
      "https://a.pages.asrmediapro.com",
      "https://asrmediapro.com",
      "https://pages.agency.test",
      "https://asr-crm.vercel.app",
      "http://localhost:3000",
      "http://127.0.0.1:3000",
    ])
      expect(parsePagesOrigin(bad, APP), bad).toBeNull();
  });

  it("is off when unset, malformed or not https", () => {
    for (const bad of [undefined, "", "off", "pages.asrcdn.com", "http://pages.asrcdn.com", "javascript:alert(1)"]) expect(parsePagesOrigin(bad, APP), String(bad)).toBeNull();
  });

  it("reads PUBLIC_PAGES_ORIGIN, or NEXT_PUBLIC_PAGES_ORIGIN; only that exact host is the pages host", () => {
    vi.stubEnv("APP_URL", "https://crm.asrmediapro.com");
    expect(pagesOrigin()).toBeNull();
    expect(isPagesHost("pages.asrcdn.com")).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_PAGES_ORIGIN", "https://next.asrcdn.com");
    expect(pagesOrigin()).toBe("https://next.asrcdn.com");
    vi.stubEnv("PUBLIC_PAGES_ORIGIN", "https://pages.asrcdn.com");
    expect(isPagesHost("pages.asrcdn.com")).toBe(true);
    for (const host of ["", "asrcdn.com", "x.pages.asrcdn.com", "crm.asrmediapro.com"]) expect(isPagesHost(host), host).toBe(false);
  });
});
