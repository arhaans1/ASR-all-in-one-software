import { describe, expect, it, vi } from "vitest";

// A countdown's "when time is up" choice from the MCP (docs/FUNNELS.md "Countdown: when time is up"): described in
// list_section_types and set with update_section like the rest of the section (core page functions replaced).
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const PAGE = "33333333-2222-4333-8444-555555555555";
let saved: { sections: Record<string, unknown>[] } | null = null;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getPage: async (_tx: unknown, _s: string, id: string) =>
      id === PAGE ? { id, content: { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, sections: [{ id: "c1", type: "countdown", heading: "Doors close", endsAt: "2026-03-14T19:00:00+05:30", expiredText: "The offer has ended.", ctaLabel: null, ctaHref: null }] } } : null,
    savePageContent: async (_tx: unknown, _s: string, _id: string, content: { sections: Record<string, unknown>[] }) => void (saved = content),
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
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pageTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP: countdown when time is up", () => {
  it("describes the choices in the section format", async () => {
    const out = (await setup()("list_section_types")({})) as { sectionSchema: unknown };
    const schema = JSON.stringify(out.sectionSchema);
    expect(schema).toContain("onExpire");
    expect(schema).toContain("expireHref");
    expect(schema).toContain("redirect");
  });

  it("sets hide or a page to go to with update_section", async () => {
    const run = setup()("update_section");
    const base = { type: "countdown", heading: "Doors close", endsAt: "2026-03-14T19:00:00+05:30", expiredText: "The offer has ended.", ctaLabel: null, ctaHref: null };
    const hide = (await run({ sub_account_id: SUB, page_id: PAGE, section_id: "c1", section: { ...base, onExpire: "hide" } })) as { ok: boolean };
    expect(hide.ok).toBe(true);
    expect(saved!.sections[0]).toMatchObject({ id: "c1", onExpire: "hide" });
    await run({ sub_account_id: SUB, page_id: PAGE, section_id: "c1", section: { ...base, onExpire: "redirect", expireHref: "/offer-closed" } });
    expect(saved!.sections[0]).toMatchObject({ id: "c1", onExpire: "redirect", expireHref: "/offer-closed" });
  });
});
