import { afterEach, describe, expect, it, vi } from "vitest";
import { linksToWarm, pauseRouteWarmup, treeReady, TREE_FRESH_MS, TREE_READY_MS, warmRouteTrees, WARM_GAP_MS, WARM_MAX } from "../src/components/route-warm";

// Menu clicks: one request (docs/ARCHITECTURE.md). The menu's and tabs' route trees are fetched ahead, quietly, and a
// link fetches its page ahead only once its tree is in hand.

/** `y`: the middle of the link on the screen (none: not on the screen). `tab`: a page tab, not a menu item. */
type FakeLink = { href: string; target?: string; current?: boolean; tab?: boolean; y?: number };
function fakeDocument(links: FakeLink[], hidden = false) {
  return {
    hidden,
    querySelectorAll: (selector: string) =>
      links.filter((l) => !!l.tab === (selector === "a[data-warm]")).map((l) => ({
        target: l.target ?? "",
        getBoundingClientRect: () => (l.y === undefined ? { top: 0, height: 0 } : { top: l.y - 10, height: 20 }),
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
    expect(linksToWarm(doc, "/s/a/dashboard", 0, 1_000)).toEqual(["/s/a/contacts", "/s/a/calendars"]);
    const many = fakeDocument(Array.from({ length: 40 }, (_, i) => ({ href: `/s/b/m${i}` })));
    expect(linksToWarm(many, "/", 0, 1_000)).toHaveLength(WARM_MAX);
  });

  it("with the pointer outside the menu, warms the page's tabs and never the menu", () => {
    const doc = fakeDocument([{ href: "/s/f/contacts" }, { href: "/s/f/calendars" }, { href: "/s/f/lists", tab: true }]);
    expect(linksToWarm(doc, "/s/f/dashboard", null, 1_000)).toEqual(["/s/f/lists"]);
    expect(linksToWarm(doc, "/s/f/dashboard", 0, 1_000)).toEqual(["/s/f/contacts", "/s/f/calendars", "/s/f/lists"]);
  });

  it("warms the menu items nearest the pointer first, ones not on the screen last", () => {
    const doc = fakeDocument([{ href: "/s/g/hidden" }, ...Array.from({ length: 20 }, (_, i) => ({ href: `/s/g/m${i}`, y: i * 40 }))]);
    const links = linksToWarm(doc, "/s/g/dashboard", 405, 1_000);
    expect(links).toHaveLength(WARM_MAX);
    expect(links.slice(0, 3)).toEqual(["/s/g/m10", "/s/g/m11", "/s/g/m9"]);
    expect(linksToWarm(fakeDocument([{ href: "/s/g/hidden" }, { href: "/s/g/m0", y: 0 }]), "/", 700, 1_000)).toEqual(["/s/g/m0", "/s/g/hidden"]);
  });

  it("a warm-up started again soon after sends only what the first didn't, never links past the first WARM_MAX", () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", fakeDocument(Array.from({ length: WARM_MAX + 4 }, (_, i) => ({ href: `/s/r/m${i}` }))));
    vi.stubGlobal("navigator", {});
    const { router, prefetch } = fakeRouter();
    warmRouteTrees(router, "/s/r/home", 0);
    vi.advanceTimersByTime(WARM_GAP_MS * 4);
    // The next landing part-way through: it carries on with the rest of the first WARM_MAX.
    warmRouteTrees(router, "/s/r/home", 0);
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
    warmRouteTrees(router, "/s/c/dashboard", 0);
    expect(prefetch.mock.calls).toEqual([["/s/c/contacts"]]);
    // Asked for, not yet in hand: a page fetched ahead now would wait for it.
    expect(treeReady("/s/c/contacts")).toBe(false);
    vi.advanceTimersByTime(WARM_GAP_MS * 2);
    expect(prefetch.mock.calls.map((c) => c[0])).toEqual(["/s/c/contacts", "/s/c/calendars", "/s/c/forms"]);
    expect(treeReady("/s/c/contacts", start + TREE_READY_MS)).toBe(true);
    expect(treeReady("/s/c/contacts", start + TREE_FRESH_MS)).toBe(false);
    // Fresh trees aren't asked for again.
    warmRouteTrees(router, "/s/c/dashboard", 0);
    vi.advanceTimersByTime(WARM_GAP_MS * 3);
    expect(prefetch).toHaveBeenCalledTimes(3);
  });

  it("stops sending trees once a link is hovered, so the hovered page's fetch isn't queued behind them", () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", fakeDocument([{ href: "/s/e/contacts" }, { href: "/s/e/calendars" }, { href: "/s/e/forms" }]));
    vi.stubGlobal("navigator", {});
    const { router, prefetch } = fakeRouter();
    warmRouteTrees(router, "/s/e/dashboard", 0);
    pauseRouteWarmup();
    vi.advanceTimersByTime(WARM_GAP_MS * 5);
    expect(prefetch.mock.calls).toEqual([["/s/e/contacts"]]);
    // The next landing warms the rest.
    warmRouteTrees(router, "/s/e/dashboard", 0);
    vi.advanceTimersByTime(WARM_GAP_MS * 5);
    expect(prefetch.mock.calls.map((c) => c[0])).toEqual(["/s/e/contacts", "/s/e/calendars", "/s/e/forms"]);
  });

  it("warms nothing in a hidden tab or on Save-Data, and never marks an unwarmed link ready", () => {
    const { router, prefetch } = fakeRouter();
    vi.stubGlobal("document", fakeDocument([{ href: "/s/d/contacts" }], true));
    vi.stubGlobal("navigator", {});
    warmRouteTrees(router, "/", 0);
    vi.stubGlobal("document", fakeDocument([{ href: "/s/d/contacts" }]));
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    warmRouteTrees(router, "/", 0);
    expect(prefetch).not.toHaveBeenCalled();
    expect(treeReady("/s/d/contacts")).toBe(false);
  });
});
