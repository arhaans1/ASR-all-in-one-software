import { afterEach, describe, expect, it, vi } from "vitest";
import { linksToWarm, pauseRouteWarmup, treeReady, TREE_FRESH_MS, TREE_READY_MS, warmRouteTrees, WARM_GAP_MS, WARM_MAX } from "../src/components/route-warm";

// Menu clicks: one request (docs/ARCHITECTURE.md). The menu's and tabs' route trees are fetched ahead, quietly, and a
// link fetches its page ahead only once its tree is in hand.

type FakeLink = { href: string; target?: string; current?: boolean };
function fakeDocument(links: FakeLink[], hidden = false) {
  return {
    hidden,
    querySelectorAll: () =>
      links.map((l) => ({
        target: l.target ?? "",
        getAttribute: (name: string) => (name === "href" ? l.href : name === "aria-current" ? (l.current ? "page" : null) : null),
      })),
  } as unknown as Document;
}

function fakeRouter() {
  const prefetch = vi.fn();
  return { router: { prefetch } as never, prefetch };
}

describe("route trees", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("picks the menu and tab links to warm: same-site, not the open page, no repeats, at most WARM_MAX", () => {
    const doc = fakeDocument([
      { href: "/s/a/dashboard" },
      { href: "/s/a/contacts" },
      { href: "/s/a/contacts" },
      { href: "https://example.com" },
      { href: "//evil.example" },
      { href: "/s/a/forms", target: "_blank" },
      { href: "/s/a/funnels", current: true },
      { href: "/s/a/calendars" },
    ]);
    expect(linksToWarm(doc, "/s/a/dashboard", 1_000)).toEqual(["/s/a/contacts", "/s/a/calendars"]);
    const many = fakeDocument(Array.from({ length: 40 }, (_, i) => ({ href: `/s/b/m${i}` })));
    expect(linksToWarm(many, "/", 1_000)).toHaveLength(WARM_MAX);
  });

  it("a warm-up started again soon after sends only what the first didn't, never links past the first WARM_MAX", () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", fakeDocument(Array.from({ length: WARM_MAX + 4 }, (_, i) => ({ href: `/s/r/m${i}` }))));
    vi.stubGlobal("navigator", {});
    const { router, prefetch } = fakeRouter();
    warmRouteTrees(router, "/s/r/home");
    vi.advanceTimersByTime(WARM_GAP_MS * 4);
    // Shown again (visibilitychange) part-way through: it carries on with the rest of the first WARM_MAX.
    warmRouteTrees(router, "/s/r/home");
    vi.advanceTimersByTime(WARM_GAP_MS * (WARM_MAX + 4));
    const sent = prefetch.mock.calls.map((c) => c[0]);
    expect(new Set(sent).size).toBe(sent.length);
    expect(sent).toEqual(Array.from({ length: WARM_MAX }, (_, i) => `/s/r/m${i}`));
  });

  it("fetches one tree at a time and marks each ready only after it had time to arrive, until it goes stale", () => {
    vi.useFakeTimers();
    const start = Date.now();
    vi.stubGlobal("document", fakeDocument([{ href: "/s/c/contacts" }, { href: "/s/c/calendars" }, { href: "/s/c/forms" }]));
    vi.stubGlobal("navigator", {});
    const { router, prefetch } = fakeRouter();
    warmRouteTrees(router, "/s/c/dashboard");
    expect(prefetch.mock.calls).toEqual([["/s/c/contacts"]]);
    // Asked for, not yet in hand: a page fetched ahead now would wait for it.
    expect(treeReady("/s/c/contacts")).toBe(false);
    vi.advanceTimersByTime(WARM_GAP_MS * 2);
    expect(prefetch.mock.calls.map((c) => c[0])).toEqual(["/s/c/contacts", "/s/c/calendars", "/s/c/forms"]);
    expect(treeReady("/s/c/contacts", start + TREE_READY_MS)).toBe(true);
    expect(treeReady("/s/c/contacts", start + TREE_FRESH_MS)).toBe(false);
    // Fresh trees aren't asked for again.
    warmRouteTrees(router, "/s/c/dashboard");
    vi.advanceTimersByTime(WARM_GAP_MS * 3);
    expect(prefetch).toHaveBeenCalledTimes(3);
  });

  it("stops sending trees once a link is hovered, so the hovered page's fetch isn't queued behind them", () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", fakeDocument([{ href: "/s/e/contacts" }, { href: "/s/e/calendars" }, { href: "/s/e/forms" }]));
    vi.stubGlobal("navigator", {});
    const { router, prefetch } = fakeRouter();
    warmRouteTrees(router, "/s/e/dashboard");
    pauseRouteWarmup();
    vi.advanceTimersByTime(WARM_GAP_MS * 5);
    expect(prefetch.mock.calls).toEqual([["/s/e/contacts"]]);
    // The next landing (or the pointer back on the menu) warms the rest.
    warmRouteTrees(router, "/s/e/dashboard");
    vi.advanceTimersByTime(WARM_GAP_MS * 5);
    expect(prefetch.mock.calls.map((c) => c[0])).toEqual(["/s/e/contacts", "/s/e/calendars", "/s/e/forms"]);
  });

  it("warms nothing in a hidden tab or on Save-Data, and never marks an unwarmed link ready", () => {
    const { router, prefetch } = fakeRouter();
    vi.stubGlobal("document", fakeDocument([{ href: "/s/d/contacts" }], true));
    vi.stubGlobal("navigator", {});
    warmRouteTrees(router, "/");
    vi.stubGlobal("document", fakeDocument([{ href: "/s/d/contacts" }]));
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    warmRouteTrees(router, "/");
    expect(prefetch).not.toHaveBeenCalled();
    expect(treeReady("/s/d/contacts")).toBe(false);
  });
});
