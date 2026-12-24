import { beforeEach, describe, expect, it, vi } from "vitest";

// Links the MCP tools give for a client's audience are on the client's own working domain (docs/FUNNELS.md "Links in messages
// on the client's domain"); links to the app's own screens stay on the app's address.
vi.mock("server-only", () => ({}));
const APP = "https://crm.example.test";
const SUB = "33333333-2222-4333-8444-555555555555";
const ID = "66666666-2222-4333-8444-555555555555";
const own = { links: "https://coach.example.com", pages: "https://coach.example.com", app: APP, own: true };
const none = { links: APP, pages: null, app: APP, own: false };
let origins: typeof own | typeof none = own;
let domainStatus: string | null = null;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    clientOrigins: async () => origins,
    getWebinar: async () => ({ id: ID, title: "Masterclass", passwordHash: null }),
    webinarSettings: () => ({ title: "Masterclass", interactions: [] }),
    getWebsite: async () => ({ id: ID, name: "Site", domain: domainStatus ? "site.example.com" : null, domainStatus, folders: [], pages: [{ id: "p", title: "Offer", slug: "offer", status: "live" }] }),
    listShareLinks: async () => [
      { kind: "page", id: "p", name: "Offer", path: `/p/${SUB}/offer` },
      { kind: "product", id: "x", name: "Course", path: "/pay/x" },
      { kind: "calendar", id: "c", name: "Call", path: "/book/c" },
    ],
  };
});
const { webinarManageTools } = await import("../src/lib/mcp/tools-webinars-manage");
const { siteTools } = await import("../src/lib/mcp/tools-sites");
const { readExtraTools } = await import("../src/lib/mcp/tools-read-extras");

const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
const ctx = {
  userId: "u",
  origin: APP,
  audience: async () => origins,
  as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
  account: async () => ({ level: "agency_admin", modules: ["webinars", "funnels"], features: {}, permissions: [], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
} as never;
webinarManageTools(tool, ctx);
siteTools(tool, ctx);
readExtraTools(tool, ctx);
const call = (name: string, args: Record<string, unknown> = {}) => tools.get(name)!(args);

beforeEach(() => {
  domainStatus = null;
});

describe.each([
  ["with a working domain", own, "https://coach.example.com", "https://coach.example.com/offer"],
  ["without one", none, APP, `${APP}/p/${SUB}/offer`],
] as const)("an account %s", (_n, o, at, pageUrl) => {
  beforeEach(() => {
    origins = o;
  });
  it("webinar, page and share links", async () => {
    expect(await call("get_webinar", { webinar_id: ID })).toMatchObject({ registrationUrl: `${at}/w/${ID}`, joinLink: `${at}/w/join/${ID}`, editorUrl: `${APP}/s/${SUB}/webinars/${ID}` });
    expect(((await call("list_share_links")) as { url: string }[]).map((l) => l.url)).toEqual([pageUrl, `${at}/pay/x`, `${at}/book/c`]);
    expect(((await call("get_website", { website_id: ID })) as { pages: { liveUrl: string }[] }).pages[0]!.liveUrl).toBe(pageUrl);
  });
  it("a website's own domain only once it works", async () => {
    const live = async () => ((await call("get_website", { website_id: ID })) as { pages: { liveUrl: string }[] }).pages[0]!.liveUrl;
    domainStatus = "pending";
    expect(await live()).toBe(pageUrl);
    domainStatus = "active";
    expect(await live()).toBe("https://site.example.com/offer");
  });
});
