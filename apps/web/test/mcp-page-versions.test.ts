import { describe, expect, it, vi } from "vitest";

// list_page_versions / get_page_version / restore_page_version with the core functions replaced.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const PAGE = "22222222-2222-4333-8444-555555555555";
const V1 = "33333333-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
const at = new Date("2026-12-01T10:00:00Z");
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getPage: async (_tx: unknown, _s: string, id: string) => (id === PAGE ? { id, title: "Home", slug: "home", content: { sections: [] } } : null),
    listPageVersions: async () => [{ id: V1, kind: "publish", title: "Home", savedAt: at, createdAt: at, by: "Asha", summary: "2 sections: hero, form" }],
    getPageVersion: async (_tx: unknown, _s: string, id: string) => (id === V1 ? { id, pageId: PAGE, kind: "publish", title: "Home", savedAt: at, content: { sections: [{ type: "hero" }] } } : null),
    restorePageVersion: async (_tx: unknown, s: string, page: string, v: string) => (calls.push(["restore", s, page, v]), { restored: v, savedAt: at, kind: "publish" }),
    comparePageVersions: async (_tx: unknown, s: string, page: string, from: string, to: string) => (
      calls.push(["compare", s, page, from, to]),
      {
        from: { ref: from, kind: "publish", title: "Home", at },
        to: { ref: to, kind: "draft", title: "Home", at: null },
        diff: { kind: "tree", same: false, added: [], removed: [], moved: [], changed: [{ id: "hd", type: "heading", label: "Headline", keys: ["text"], before: "Hi", after: "Hello" }], page: [] },
      }
    ),
  };
});

const { pageTools } = await import("../src/lib/mcp/tools-pages");

function setup(modules: string[] = ["funnels"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pageTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP page version history", () => {
  it("lists versions, returns one with its content and restores it into the draft", async () => {
    const run = setup();
    expect(await run("list_page_versions")({ sub_account_id: SUB, page_id: PAGE })).toEqual([
      { id: V1, kind: "publish", savedAt: at.toISOString(), by: "Asha", summary: "2 sections: hero, form" },
    ]);
    expect(await run("get_page_version")({ sub_account_id: SUB, version_id: V1 })).toMatchObject({ pageId: PAGE, content: { sections: [{ type: "hero" }] } });
    expect(await run("restore_page_version")({ sub_account_id: SUB, page_id: PAGE, version_id: V1 })).toMatchObject({ ok: true, restored: V1 });
    expect(calls).toEqual([["restore", SUB, PAGE, V1]]);
  });

  it("compares a version with the draft by default, with a link to the same comparison in the app", async () => {
    const run = setup();
    const r = (await run("compare_page_versions")({ sub_account_id: SUB, page_id: PAGE, from: V1 })) as Record<string, unknown>;
    expect(r).toMatchObject({ from: { ref: V1, kind: "publish", at: at.toISOString() }, to: { ref: "draft", at: null }, changed: [{ id: "hd", before: "Hi", after: "Hello" }] });
    expect(r.historyUrl).toBe(`https://crm.example.test/s/${SUB}/pages/${PAGE}/history?from=${V1}&to=draft`);
    expect(calls.at(-1)).toEqual(["compare", SUB, PAGE, V1, "draft"]);
    await expect(setup(["contacts"])("compare_page_versions")({ sub_account_id: SUB, page_id: PAGE, from: V1 })).rejects.toThrow();
  });

  it("refuses unknown pages and versions", async () => {
    const run = setup();
    await expect(run("list_page_versions")({ sub_account_id: SUB, page_id: V1 })).rejects.toThrow("No page with that id.");
    await expect(run("get_page_version")({ sub_account_id: SUB, version_id: PAGE })).rejects.toThrow("No version with that id.");
  });
});
