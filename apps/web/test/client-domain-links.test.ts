import { beforeEach, describe, expect, it, vi } from "vitest";

// Links from messages opened on a client's own domain: the unsubscribe and "Post a review" routes stay on the address they
// were opened on, and links followed there move onto it (lib/hosts.ts), without a database.
const SUB = "11111111-2222-4333-8444-555555555555";
const calls: string[] = [];
const site: { review: string | null } = { review: null };
process.env.APP_URL = "https://crm.example.test";
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");
vi.mock("server-only", () => ({}));
vi.mock("@asr/db", () => ({ getDatabase: () => ({}), withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}), withService: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@asr/core/domains", () => ({
  resolveDomain: async (_tx: unknown, host: string) =>
    host === "coach.example.com" ? { subAccountId: SUB, homeSlug: null, purpose: "site" } : host === "members.example.com" ? { subAccountId: SUB, homeSlug: null, purpose: "portal" } : null,
}));
vi.mock("@asr/core", () => ({
  verifyUnsubscribeToken: (t: string) => (t === "id.good" ? "id" : null),
  unsubscribe: async (_tx: unknown, t: string) => (calls.push(t), "Coach"),
  reviewSiteLink: async () => site.review,
}));

const { clientDomain, clientDomainAccount, linkForRequest } = await import("../src/lib/hosts");
const unsub = await import("../src/app/api/unsubscribe/[token]/route");
const go = await import("../src/app/rate/[token]/go/route");
const params = (token: string) => ({ params: Promise.resolve({ token }) });

beforeEach(() => {
  calls.length = 0;
});

describe("one-click unsubscribe", () => {
  it.each(["https://coach.example.com", "https://crm.example.test"])("works on %s (mail apps POST; browsers get the page there)", async (origin) => {
    const post = await unsub.POST(new Request(`${origin}/api/unsubscribe/id.good`, { method: "POST" }), params("id.good"));
    expect([post.status, await post.text(), calls]).toEqual([200, "You're unsubscribed.", ["id.good"]]);
    const get = await unsub.GET(new Request(`${origin}/api/unsubscribe/id.good`), params("id.good"));
    expect(get.status).toBe(303);
    // Relative: the browser stays on the address it's on; the server's own host never shows.
    expect(get.headers.get("location")).toBe("/u/id.good");
    expect(calls).toHaveLength(1); // opening it doesn't unsubscribe yet
  });
  it("refuses a link that isn't ours", async () => {
    expect((await unsub.POST(new Request("https://coach.example.com/api/unsubscribe/id.bad", { method: "POST" }), params("id.bad"))).status).toBe(404);
    expect((await unsub.GET(new Request("https://coach.example.com/x"), params("//evil.test"))).headers.get("location")).toBe("/u/%2F%2Fevil.test");
    expect(calls).toEqual([]);
  });
});

it("'Post a review' without a review page goes back to the rating page on the same address", async () => {
  expect((await go.GET(new Request("http://10.0.0.1:3000/rate/tok/go"), params("tok"))).headers.get("location")).toBe("/rate/tok");
  site.review = "https://g.page/r/coach/review";
  expect((await go.GET(new Request("http://10.0.0.1:3000/rate/tok/go"), params("tok"))).headers.get("location")).toBe(site.review);
});

describe("links followed on a client's domain", () => {
  const follow = (host: string, path: string) => linkForRequest(`https://crm.example.test${path}`, new Headers({ "x-forwarded-host": host }));
  it("a site domain serves shared links and the account's pages; a member portal's domain only shared links", async () => {
    expect(await clientDomain("coach.example.com")).toEqual({ subAccountId: SUB, pages: true });
    expect(await clientDomain("members.example.com")).toEqual({ subAccountId: SUB, pages: false });
    expect([await clientDomain("crm.example.test"), await clientDomain("unknown.example.com"), await clientDomainAccount("coach.example.com")]).toEqual([null, null, SUB]);
    expect(await follow("coach.example.com", `/p/${SUB}/thanks?x=1`)).toBe("https://coach.example.com/thanks?x=1");
    expect(await follow("members.example.com", `/p/${SUB}/thanks`)).toBe(`https://crm.example.test/p/${SUB}/thanks`);
    expect(await follow("members.example.com", "/pay/1")).toBe("https://members.example.com/pay/1");
    expect(await follow("crm.example.test", "/pay/1")).toBe("https://crm.example.test/pay/1");
  });
});
