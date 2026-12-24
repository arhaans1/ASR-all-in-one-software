import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// get_preview_link and get_funnel's paymentWarning with the core reads replaced (docs/FUNNELS.md "Preview links"):
// a page or a funnel step gets a signed, expiring link to its draft; a checkout step returns its public checkout.
vi.mock("server-only", () => ({}));
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const SUB = "11111111-2222-4333-8444-555555555555";
const FUNNEL = "22222222-2222-4333-8444-555555555555";
const WATCH = "33333333-2222-4333-8444-555555555555";
const PRODUCT = "44444444-2222-4333-8444-555555555555";
let warning: string | null = null;
const funnel = {
  id: FUNNEL,
  name: "Paid VSL",
  type: "paid_vsl_call",
  status: "published",
  settings: { offerProductId: PRODUCT },
  assets: { productId: PRODUCT },
  merge: {},
  forms: [],
  workflows: [],
  pipeline: null,
  webinar: null,
  checklist: [],
  steps: [
    { id: "s-landing", key: "landing", name: "Landing", kind: "page", pageId: "55555555-2222-4333-8444-555555555555", slug: "start", url: "" },
    { id: "s-checkout", key: "checkout", name: "Checkout", kind: "checkout", pageId: null, slug: null, url: "" },
    { id: "s-watch", key: "watch", name: "Watch the video", kind: "page", pageId: WATCH, slug: "watch", url: "" },
  ],
};
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getFunnel: async (_tx: unknown, _s: string, id: string) => (id === FUNNEL ? funnel : null),
    getPage: async (_tx: unknown, _s: string, id: string) => (id === WATCH ? { id, title: "Watch", slug: "watch", publishedAt: null, content: { sections: [], theme: {} } } : null),
    funnelGatewayWarning: async () => warning,
  };
});

const { pageTools } = await import("../src/lib/mcp/tools-pages");
const { verifyPagePreviewToken } = await import("@asr/core");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    audience: async () => ({ links: "https://crm.example.test", pages: null, app: "https://crm.example.test", own: false }),
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "user", modules: ["funnels"], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pageTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP get_preview_link", () => {
  beforeEach(() => {
    warning = null;
  });

  it("signs a link to a funnel step's draft (by key or name) that opens only that page, for the hours asked", async () => {
    const run = setup();
    const out = (await run("get_preview_link")({ sub_account_id: SUB, funnel_id: FUNNEL, step: "watch", expires_hours: 2 })) as { url: string; expiresAt: string; kind: string; page: { id: string; published: boolean } };
    expect(out).toMatchObject({ kind: "sections", page: { id: WATCH, published: false } });
    const url = new URL(out.url);
    expect(url.origin + url.pathname).toBe(`https://crm.example.test/preview/${SUB}/${WATCH}`);
    expect(verifyPagePreviewToken(url.searchParams.get("pt"), WATCH)).toBe(true);
    expect(verifyPagePreviewToken(url.searchParams.get("pt"), FUNNEL)).toBe(false);
    expect(Date.parse(out.expiresAt) - Date.now()).toBeGreaterThan(7_100_000);
    expect(Date.parse(out.expiresAt) - Date.now()).toBeLessThanOrEqual(7_200_000);
    expect(await run("get_preview_link")({ sub_account_id: SUB, funnel_id: FUNNEL, step: "Watch the video" })).toMatchObject({ page: { id: WATCH } });
    expect(await run("get_preview_link")({ sub_account_id: SUB, page_id: WATCH })).toMatchObject({ page: { id: WATCH } });
  });

  it("returns the public checkout for a checkout step, and says what's missing otherwise", async () => {
    const run = setup();
    expect(await run("get_preview_link")({ sub_account_id: SUB, funnel_id: FUNNEL, step: "checkout" })).toMatchObject({ kind: "checkout", url: `https://crm.example.test/pay/${PRODUCT}` });
    await expect(run("get_preview_link")({ sub_account_id: SUB, funnel_id: FUNNEL, step: "upsell" })).rejects.toThrow("Its steps: landing, checkout, watch.");
    await expect(run("get_preview_link")({ sub_account_id: SUB })).rejects.toThrow("Give page_id, or funnel_id with step.");
    await expect(run("get_preview_link")({ sub_account_id: SUB, page_id: FUNNEL })).rejects.toThrow("No page with that id.");
  });

  it("get_funnel flags a checkout that can't take payments yet", async () => {
    const run = setup();
    expect(await run("get_funnel")({ sub_account_id: SUB, funnel_id: FUNNEL })).toMatchObject({ paymentWarning: null });
    warning = "Connect a payment gateway (…) before going live.";
    expect(await run("get_funnel")({ sub_account_id: SUB, funnel_id: FUNNEL })).toMatchObject({ paymentWarning: warning });
  });
});
