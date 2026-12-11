import { describe, expect, it, vi } from "vitest";

// set_email_logo / get_brand_kit with the core functions replaced: which logo variant is written, and the reply.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
const kit: Record<string, unknown> = { logoUrl: "https://cdn.test/logo.png", logoUrlDark: null };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    setSubAccountLogo: async (_tx: unknown, scope: { subAccountId: string }, url: string | null, variant: string) => {
      calls.push([scope.subAccountId, variant, url]);
      kit[variant === "dark" ? "logoUrlDark" : "logoUrl"] = url;
      return null;
    },
    getAccountBrandKit: async () => ({ ...kit }),
  };
});

const { pageTools } = await import("../src/lib/mcp/tools-pages");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules: [], features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pageTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP email logo tools", () => {
  it("sets and removes the dark-mode logo, leaving the normal logo", async () => {
    expect(await setup()("set_email_logo")({ sub_account_id: SUB, variant: "dark", url: "https://cdn.test/logo-dark.png" })).toEqual({
      logoUrl: "https://cdn.test/logo.png",
      logoUrlDark: "https://cdn.test/logo-dark.png",
      settingsUrl: `https://crm.example.test/s/${SUB}/profile`,
    });
    expect(await setup()("set_email_logo")({ sub_account_id: SUB, variant: "dark", url: null })).toMatchObject({ logoUrl: "https://cdn.test/logo.png", logoUrlDark: null });
    expect(calls).toEqual([[SUB, "dark", "https://cdn.test/logo-dark.png"], [SUB, "dark", null]]);
  });
});
