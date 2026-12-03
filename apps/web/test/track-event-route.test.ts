import { beforeEach, describe, expect, it, vi } from "vitest";

// /api/track/event: custom browser events from window.asrTracking.event. The dataset comes from the
// page's signed token only; forged tokens, bad bodies, oversized bodies and floods are dropped quietly.
const relayed: { pageId: string; eventName: string; eventId: string; tracking: Record<string, string | undefined> }[] = [];
const PAGE = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
vi.mock("@asr/db", () => ({ getDatabase: () => ({}), withService: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@asr/core", () => ({
  verifyPageEventToken: (t: unknown) => (t === `${PAGE}.goodsignature` ? PAGE : null),
  relayBrowserEvent: async (_run: unknown, input: (typeof relayed)[number]) => {
    relayed.push(input);
    return { ok: true, status: "sent" };
  },
}));

const { POST, OPTIONS } = await import("../src/app/api/track/event/route");
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const send = (body: unknown, ip = "203.0.113.80", extra: Record<string, string> = {}) =>
  POST(new Request("https://lc.example.com/api/track/event", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "text/plain", "user-agent": CHROME, "x-forwarded-for": ip, cookie: "_fbp=fb.1.1764000000000.1234567890", ...extra } }));
const good = (over: Record<string, unknown> = {}) => ({ t: `${PAGE}.goodsignature`, name: "BookCallClick", data: { plan: "gold" }, event_id: "evt-click-000001", tracking: { utm_source: "fb", ip_address: "1.1.1.1" }, ...over });

beforeEach(() => {
  relayed.length = 0;
});

describe("custom event relay", () => {
  it("relays a signed page's event with the request's IP, browser and cookies (never the body's IP)", async () => {
    const res = await send(good());
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(relayed).toHaveLength(1);
    expect(relayed[0]).toMatchObject({ pageId: PAGE, eventName: "BookCallClick", eventId: "evt-click-000001" });
    expect(relayed[0]!.tracking).toMatchObject({ ip_address: "203.0.113.80", user_agent: CHROME, fbp: "fb.1.1764000000000.1234567890", utm_source: "fb", event_id: "evt-click-000001" });
    expect((await OPTIONS()).status).toBe(204);
  });

  it("ignores forged or missing tokens, broken JSON and missing fields (still 204)", async () => {
    for (const body of [good({ t: `${PAGE}.forged` }), good({ t: undefined }), good({ t: "6ba7b810-9dad-11d1-80b4-00c04fd430c8.goodsignature" }), good({ name: 42 }), good({ event_id: null }), "{not json", "null"]) {
      expect((await send(body, "203.0.113.81")).status).toBe(204);
    }
    expect(relayed).toHaveLength(0);
  });

  it("drops bodies over 8 KB", async () => {
    expect((await send(good({ data: { note: "x".repeat(9000) } }), "203.0.113.82")).status).toBe(204);
    expect((await send(good(), "203.0.113.82", { "content-length": "100000" })).status).toBe(204);
    expect(relayed).toHaveLength(0);
  });

  it("allows 30 events a minute per IP; the rest are dropped", async () => {
    for (let i = 0; i < 35; i++) await send(good({ event_id: `evt-flood-${String(i).padStart(6, "0")}` }), "203.0.113.83");
    expect(relayed).toHaveLength(30);
    // Another visitor isn't affected.
    await send(good(), "203.0.113.84");
    expect(relayed).toHaveLength(31);
  });
});
