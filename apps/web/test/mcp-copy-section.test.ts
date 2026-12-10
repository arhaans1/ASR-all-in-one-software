import { beforeEach, describe, expect, it, vi } from "vitest";

// copy_section with the core function replaced: arguments passed through, the target's editor link returned, and the
// funnels module required.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const FROM = "22222222-2222-4333-8444-555555555555";
const TO = "33333333-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    copySectionToPage: async (_tx: unknown, sub: string, input: unknown) => (calls.push([sub, input]), { sectionId: "abc12345", type: "faq" }),
  };
});

const { pageTools } = await import("../src/lib/mcp/tools-pages");

function setup(modules: string[]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "user", modules, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pageTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP copy_section", () => {
  beforeEach(() => void (calls.length = 0));

  it("copies the section into the target page and links to its editor", async () => {
    const out = await setup(["funnels"])("copy_section")({ sub_account_id: SUB, from_page_id: FROM, section_id: "s1", to_page_id: TO, position: 0 });
    expect(calls).toEqual([[SUB, { fromPageId: FROM, sectionId: "s1", toPageId: TO, position: 0 }]]);
    expect(out).toEqual({ ok: true, sectionId: "abc12345", type: "faq", editorUrl: `https://crm.example.test/s/${SUB}/pages/${TO}` });
  });

  it("needs the funnels module", async () => {
    await expect(setup(["contacts"])("copy_section")({ sub_account_id: SUB, from_page_id: FROM, section_id: "s1", to_page_id: TO })).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});
