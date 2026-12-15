import { afterEach, describe, expect, it, vi } from "vitest";
import { metaExternalIds, pageEventToken, pixelSnippet, trackerCode } from "../src";

process.env.APP_ENCRYPTION_KEY ??= "a".repeat(43) + "=";

// docs/FUNNELS.md "Automatic Meta events": PageView and ViewContent fire with an event id, and the page tracker sends the
// server copy with that same id (so Meta deduplicates them), once the Pixel has set _fbp.
describe("PageView with an event id and its server copy", () => {
  afterEach(() => vi.useRealTimers());

  function page(cookie: string, sandboxed = false) {
    vi.useFakeTimers();
    const calls: unknown[][] = [];
    const fbq = (...a: unknown[]) => calls.push(a);
    const w: Record<string, unknown> = { fbq };
    const beacons: { url: string; body: Record<string, unknown> }[] = [];
    class FakeBlob {
      constructor(public parts: string[]) {}
    }
    const navigator = { sendBeacon: (url: string, b: FakeBlob) => (beacons.push({ url, body: JSON.parse(b.parts.join("")) }), true) };
    const document: Record<string, unknown> = { forms: [], readyState: "complete", cookie, referrer: "", addEventListener() {} };
    // A sandboxed iframe (an HTML page's preview) throws on any read of document.cookie.
    if (sandboxed)
      Object.defineProperty(document, "cookie", {
        get() {
          throw new Error("The document is sandboxed and lacks the 'allow-same-origin' flag.");
        },
      });
    const localStorage = { getItem: () => null, setItem() {} };
    const run = (code: string) =>
      new Function("window", "document", "navigator", "location", "Blob", "fetch", "fbq", "localStorage", code)(w, document, navigator, { href: "https://lc.example.com/p/offer?fbclid=x" }, FakeBlob, () => Promise.resolve(), fbq, localStorage);
    // The tracker runs first on website pages, the Pixel after it.
    run(trackerCode({ visitor_id: "00000000-0000-4000-8000-000000000005" }, { pageToken: pageEventToken("00000000-0000-4000-8000-000000000009") }));
    const snippet = pixelSnippet("123456789012", { viewContent: true });
    run(snippet.slice(snippet.indexOf("<script>") + 8, snippet.indexOf("</script>")));
    return { calls, beacons, document };
  }

  it("relays PageView and ViewContent with the Pixel's event ids, after _fbp is set", () => {
    const p = page("");
    const pv = p.calls.find((c) => c[0] === "track" && c[1] === "PageView")!;
    const vc = p.calls.find((c) => c[0] === "track" && c[1] === "ViewContent")!;
    const pvId = (pv[3] as { eventID: string }).eventID;
    const vcId = (vc[3] as { eventID: string }).eventID;
    expect(pvId).toMatch(/^[0-9a-f-]{36}$/);
    expect(vcId).not.toBe(pvId);
    vi.advanceTimersByTime(500);
    expect(p.beacons.filter((b) => b.url === "/api/track/event")).toHaveLength(0); // waiting for the Pixel's _fbp
    p.document.cookie = "_fbp=fb.1.1700000000000.123";
    vi.advanceTimersByTime(300);
    const sent = p.beacons.filter((b) => b.url === "/api/track/event").map((b) => b.body);
    expect(sent.map((b) => [b.name, b.event_id])).toEqual([
      ["PageView", pvId],
      ["ViewContent", vcId],
    ]);
    expect((sent[0]!.tracking as Record<string, string>).visitor_id).toBe("00000000-0000-4000-8000-000000000005");
    vi.advanceTimersByTime(5000);
    expect(p.beacons.filter((b) => b.url === "/api/track/event")).toHaveLength(2); // each once
  });

  it("sends them after 3 seconds without _fbp (Pixel blocked or slow)", () => {
    const p = page("");
    vi.advanceTimersByTime(3500);
    expect(p.beacons.filter((b) => b.url === "/api/track/event").map((b) => b.body.name)).toEqual(["PageView", "ViewContent"]);
  });

  it("no error in a sandboxed iframe (no cookies): still sent after 3 seconds", () => {
    const p = page("", true);
    vi.advanceTimersByTime(3500);
    expect(p.beacons.filter((b) => b.url === "/api/track/event").map((b) => b.body.name)).toEqual(["PageView", "ViewContent"]);
  });

  it("external_id: the contact and the visitor (one person to Meta before and after the form)", () => {
    expect(metaExternalIds("C0000000-0000-4000-8000-00000000000A", "00000000-0000-4000-8000-000000000005")).toEqual(["C0000000-0000-4000-8000-00000000000A", "00000000-0000-4000-8000-000000000005"]);
    expect(metaExternalIds(null, "00000000-0000-4000-8000-000000000005")).toEqual(["00000000-0000-4000-8000-000000000005"]);
    expect(metaExternalIds("c1", "not-a-visitor")).toEqual(["c1"]);
    expect(metaExternalIds(null, undefined)).toEqual([]);
  });
});
