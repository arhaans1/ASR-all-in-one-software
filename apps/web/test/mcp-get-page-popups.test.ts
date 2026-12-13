import { describe, expect, it, vi } from "vitest";

// get_page puts the page's pop-ups at the top level too: popup (the main one, as stored) and popups (all, with href).
vi.mock("server-only", () => ({}));
const FORM = "aaaaaaaa-2222-4333-8444-555555555555";
const content = {
  theme: { primaryColor: "#123456", style: "light", font: "sans" },
  seo: { title: "", description: "" },
  sections: [],
  popup: { formId: FORM, heading: "Get the guide", subheading: null },
  popups: [{ id: "pp-exit1234", name: "Exit", formId: null, message: { heading: "Wait" }, trigger: "exit", frequency: "visit", size: "sm", position: "center" }],
};
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return { ...real, getPage: async () => ({ id: "p1", title: "Home", slug: "home", content, contentIssues: [] }) };
});
const { pageTools } = await import("../src/lib/mcp/tools-pages");

describe("get_page", () => {
  it("returns popup and popups at the top level as well as in content", async () => {
    const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
    const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
    const ctx = { userId: "u", origin: "https://crm.example.test", as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}), account: async () => ({ level: "admin", modules: ["funnels"], features: {}, scope: { agencyId: "a", subAccountId: "s", userId: "u" } }) };
    pageTools(tool, ctx as never);
    const out = (await tools.get("get_page")!({ page_id: "p1" })) as Record<string, unknown>;
    expect(out.popup).toEqual(content.popup);
    expect(out.popups).toEqual([
      expect.objectContaining({ id: "main", formId: FORM, href: "#popup" }),
      expect.objectContaining({ id: "pp-exit1234", name: "Exit", href: "#popup:pp-exit1234" }),
    ]);
    expect((out.content as Record<string, unknown>).popups).toEqual(content.popups);
  });
});
