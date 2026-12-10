import { describe, expect, it, vi } from "vitest";

// The Order confirmation section from the MCP (docs/FUNNELS.md "Order confirmation"): listed by list_section_types and
// added to a thank-you page with update_section, like any other section (core page functions replaced).
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const PAGE = "33333333-2222-4333-8444-555555555555";
let saved: { sections: Record<string, unknown>[] } | null = null;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getPage: async (_tx: unknown, _s: string, id: string) =>
      id === PAGE ? { id, content: { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, sections: [{ id: "s1", type: "cta", heading: "Thanks", body: null, button: null }] } } : null,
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

describe("MCP: Order confirmation section", () => {
  it("is listed with its format", async () => {
    const out = (await setup()("list_section_types")({})) as { sectionTypes: { type: string; label: string }[]; sectionSchema: unknown };
    expect(out.sectionTypes).toContainEqual({ type: "orderConfirmation", label: "Order confirmation" });
    expect(JSON.stringify(out.sectionSchema)).toContain("orderConfirmation");
  });

  it("is added to a thank-you page with update_section", async () => {
    const section = { type: "orderConfirmation", heading: "Thank you, {{first_name}}!", note: "Your receipt is on its way." };
    const out = (await setup()("update_section")({ sub_account_id: SUB, page_id: PAGE, position: 0, section })) as { ok: boolean; sectionId: string };
    expect(out.ok).toBe(true);
    expect(saved!.sections[0]).toMatchObject({ ...section, id: out.sectionId });
    expect(saved!.sections[1]).toMatchObject({ id: "s1", type: "cta" });
  });
});
