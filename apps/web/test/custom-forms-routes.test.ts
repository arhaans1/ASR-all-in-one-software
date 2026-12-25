import { beforeEach, describe, expect, it, vi } from "vitest";

// 8b: custom-designed forms (POST /api/forms/<id>/headless) and the forms script (/forms.js). The core
// submission is mocked: these tests cover the request handling (JSON and plain HTML posts, honeypot, CORS).
const FORM = "6f1d2b8e-5a4c-4d3e-9f2a-1b2c3d4e5f60";
const calls: { fields: Record<string, unknown>; meta: Record<string, string>; tracking: Record<string, string> }[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@asr/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@asr/db")>()), getDatabase: () => ({}), withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}), withService: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    formMailboxChecker: async () => null,
    formPhoneChecker: async () => null,
    submitHeadlessForm: async (_tx: unknown, _id: string, fields: Record<string, unknown>, meta: Record<string, string>, _o: unknown, tracking: Record<string, string>) => {
      calls.push({ fields, meta, tracking });
      if (fields.email === "bad") throw new real.HeadlessValidationError({ email: "Enter a valid email." });
      return { disqualified: false, successMessage: "Thanks!", redirectUrl: fields.go === "yes" ? "https://example.com/next" : null, metaEvent: "Lead" };
    },
  };
});

const { POST, OPTIONS } = await import("../src/app/api/forms/[formId]/headless/route");
const { GET: script } = await import("../src/app/forms.js/route");
const params = { params: Promise.resolve({ formId: FORM }) };
const json = (body: unknown, ip = "203.0.113.10") =>
  POST(new Request(`https://crm.example.test/api/forms/${FORM}/headless`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-forwarded-for": ip } }), params);
const plain = (form: Record<string, string>, ip = "203.0.113.20") =>
  POST(new Request(`https://crm.example.test/api/forms/${FORM}/headless`, { method: "POST", body: new URLSearchParams(form), headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip, referer: "https://lp.example.org/" } }), params);

beforeEach(() => {
  calls.length = 0;
});

describe("custom forms endpoint", () => {
  it("takes the script's JSON, with the page's tracking, and answers with CORS", async () => {
    const res = await json({ fields: { email: "a@example.org", topics: ["Ads", "Email"], n: 3 }, tracking: { utm_source: "fb", fbclid: "AbC" }, meta: { page: "https://lp.example.org/" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, successMessage: "Thanks!", metaEvent: "Lead" });
    expect(typeof body.eventId).toBe("string");
    expect(calls[0]!.fields).toEqual({ email: "a@example.org", topics: ["Ads", "Email"], n: "3" });
    expect(calls[0]!.tracking).toMatchObject({ utm_source: "fb", ip_address: "203.0.113.10", event_id: body.eventId });
    expect((await OPTIONS()).headers.get("access-control-allow-methods")).toContain("POST");
  });

  it("returns field errors by input name (422)", async () => {
    const res = await json({ fields: { email: "bad" } }, "203.0.113.11");
    expect(res.status).toBe(422);
    expect((await res.json()).errors).toEqual({ email: "Enter a valid email." });
  });

  it("a plain HTML post (no script) follows the form's redirect or shows a thank-you page; tracking inputs are read", async () => {
    const redirect = await plain({ email: "a@example.org", go: "yes", utm_campaign: "c1" });
    expect(redirect.status).toBe(303);
    expect(redirect.headers.get("location")).toBe("https://example.com/next");
    expect(calls[0]!.tracking.utm_campaign).toBe("c1");
    expect(calls[0]!.meta.page).toBe("https://lp.example.org/");
    const thanks = await plain({ email: "a@example.org" }, "203.0.113.21");
    expect(thanks.status).toBe(200);
    expect(await thanks.text()).toContain("Thanks!");
  });

  it("bots filling the hidden field get a fake success and nothing is saved", async () => {
    const res = await json({ fields: { email: "a@example.org" }, hp: "http://spam" }, "203.0.113.12");
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(0);
    expect((await plain({ email: "a@example.org", _hp: "x" }, "203.0.113.22")).status).toBe(200);
    expect(calls).toHaveLength(0);
  });

  it("limits floods per form and address", async () => {
    let last = 200;
    for (let i = 0; i < 12; i++) last = (await json({ fields: { email: `f${i}@example.org` } }, "203.0.113.99")).status;
    expect(last).toBe(429);
  });
});

describe("the forms script route", () => {
  it("serves JavaScript for the address it was asked on, cached and usable from any site", async () => {
    const res = script(new Request("https://client.example.com/forms.js", { headers: { host: "client.example.com" } }));
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(res.headers.get("cache-control")).toContain("max-age=300");
    const js = await res.text();
    expect(js).toContain('"o":"https://client.example.com"');
    expect(() => new Function(js)).not.toThrow();
  });
});
