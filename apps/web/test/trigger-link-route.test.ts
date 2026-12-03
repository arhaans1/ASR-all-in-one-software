import { describe, expect, it, vi } from "vitest";

// The /l/<token> route: the click's tracking comes from this request (IP, browser, cookies) and the
// link's destination, never from the address bar; link scanners add nothing.
const seen: Record<string, string>[] = [];
vi.mock("@asr/db", () => ({ getDatabase: () => ({}), withService: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@asr/core", () => ({
  clickTriggerLink: async (_tx: unknown, token: string, trackingFor?: (d: string) => Record<string, string>) => {
    if (token !== "good") return null;
    const destination = "https://clinic.example.com/book?utm_source=email&utm_campaign=reminder";
    if (trackingFor) seen.push(trackingFor(destination));
    return destination;
  },
}));

const { GET } = await import("../src/app/l/[token]/route");
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const click = (token: string, headers: Record<string, string>) => GET(new Request(`https://crm.example.test/l/${token}?utm_source=spoof&ip_address=1.1.1.1`, { headers }), { params: Promise.resolve({ token }) });

describe("trigger link route", () => {
  it("redirects and records the click's tracking from the request and the destination", async () => {
    const res = await click("good", { "user-agent": CHROME, "x-forwarded-for": "203.0.113.70, 10.0.0.1", cookie: "_fbp=fb.1.1764000000000.1234567890; _asr_vid=visitor_abcdef12" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://clinic.example.com/book?utm_source=email&utm_campaign=reminder");
    expect(seen.at(-1)).toMatchObject({ utm_source: "email", utm_campaign: "reminder", ip_address: "203.0.113.70", user_agent: CHROME, fbp: "fb.1.1764000000000.1234567890", visitor_id: "visitor_abcdef12" });
  });

  it("link scanners and previews still redirect but add no tracking", async () => {
    const before = seen.length;
    const res = await click("good", { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)", "x-forwarded-for": "66.249.66.1" });
    expect(res.status).toBe(302);
    expect(seen.slice(before)).toEqual([{}]);
  });

  it("unknown links are a 404", async () => {
    expect((await click("bad", { "user-agent": CHROME })).status).toBe(404);
  });
});
