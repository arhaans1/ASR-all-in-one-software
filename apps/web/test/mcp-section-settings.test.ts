import { beforeEach, describe, expect, it, vi } from "vitest";

// Section settings (background, "Show on", button Meta events), global sections and removing a funnel step from the
// MCP, with the core page functions replaced: what update_section saves, that a replaced section keeps its settings,
// and that remove_funnel_step only removes a step still in use when forced.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const PAGE = "33333333-2222-4333-8444-555555555555";
const FUNNEL = "44444444-2222-4333-8444-555555555555";
const STEP = "55555555-2222-4333-8444-555555555555";
const GLOBAL = "66666666-2222-4333-8444-555555555555";
const calls: string[] = [];
let saved: { sections: Record<string, unknown>[] } | null = null;
let refs: { kind: string; id: string; name: string }[] = [];
const hero = { id: "h1", type: "hero", heading: "Old", subheading: null, ctaLabel: "Join", ctaHref: "#popup", imageUrl: null };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getPage: async (_tx: unknown, _s: string, id: string) =>
      id === PAGE
        ? { id, content: { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, sections: [{ ...hero, tone: "dark", hideOn: "mobile", events: { button: "Lead" } }] } }
        : null,
    savePageContent: async (_tx: unknown, _s: string, _id: string, content: { sections: Record<string, unknown>[] }) => void (saved = content),
    createGlobalSection: async (_tx: unknown, scope: { userId: string }, page: string, section: string, name: string) => (calls.push(`global:${scope.userId}:${page}:${section}:${name}`), GLOBAL),
    renameGlobalSection: async (_tx: unknown, _s: string, id: string, name: string) => void calls.push(`rename:${id}:${name}`),
    deleteGlobalSection: async (_tx: unknown, _s: string, id: string) => (calls.push(`delete:${id}`), 3),
    funnelStepReferences: async () => refs,
    removeFunnelStep: async (_tx: unknown, _s: string, f: string, id: string, o: { force?: boolean }) => void calls.push(`remove:${f}:${id}:${o.force}`),
    getFunnel: async () => ({ id: FUNNEL, steps: [{ id: "s2", name: "Thanks", kind: "page", slug: "thanks", url: null, pageId: "p2", position: 0 }] }),
    listDomains: async () => [],
  };
});

const { pageTools } = await import("../src/lib/mcp/tools-pages");

function setup(level = "admin", modules = ["funnels"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pageTools(tool, ctx as never);
  return (name: string, args: Record<string, unknown>) => tools.get(name)!({ sub_account_id: SUB, ...args });
}

describe("MCP section settings, global sections and removing steps", () => {
  beforeEach(() => {
    calls.length = 0;
    saved = null;
    refs = [];
  });

  it("changes only a section's settings: a value sets it, null clears it, left out keeps it", async () => {
    await setup()("update_section", { page_id: PAGE, section_id: "h1", tone: "brand", hide_on: null });
    expect(saved!.sections[0]).toMatchObject({ id: "h1", heading: "Old", tone: "brand", events: { button: "Lead" } });
    expect(saved!.sections[0]).not.toHaveProperty("hideOn");
    await setup()("update_section", { page_id: PAGE, section_id: "h1", events: { button: { name: "AddToCart", value: "1,999", currency: "inr" }, "bad key!": "Lead" } });
    expect(saved!.sections[0]).toMatchObject({ tone: "dark", hideOn: "mobile", events: { button: { name: "AddToCart", value: 1999, currency: "INR" } } });
    await setup()("update_section", { page_id: PAGE, section_id: "h1", events: null });
    expect(saved!.sections[0]).not.toHaveProperty("events");
    await expect(setup()("update_section", { page_id: PAGE, section_id: "h1", events: { button: "not a name" } })).rejects.toThrow(/None of those button events/);
    await expect(setup()("update_section", { page_id: PAGE, section_id: "h1" })).rejects.toThrow(/Give the new section, or the settings/);
  });

  it("a replaced section keeps its background, device setting and button events (they used to be dropped)", async () => {
    await setup()("update_section", { page_id: PAGE, section_id: "h1", section: { ...hero, id: undefined, heading: "New" } });
    expect(saved!.sections[0]).toMatchObject({ id: "h1", heading: "New", tone: "dark", hideOn: "mobile", events: { button: "Lead" } });
    await setup()("update_section", { page_id: PAGE, section: { ...hero, id: undefined, heading: "Added" }, tone: "soft", hide_on: "desktop" });
    expect(saved!.sections[1]).toMatchObject({ heading: "Added", tone: "soft", hideOn: "desktop" });
  });

  it("makes a section global, renames and deletes global sections (Funnels module)", async () => {
    expect(await setup("user")("make_section_global", { page_id: PAGE, section_id: "h1", name: "Header" })).toEqual({ ok: true, globalSectionId: GLOBAL });
    await setup("user")("rename_global_section", { global_section_id: GLOBAL, name: "Top menu" });
    expect(await setup("user")("delete_global_section", { global_section_id: GLOBAL })).toEqual({ ok: true, pagesKeepingTheirCopy: 3 });
    expect(calls).toEqual([`global:u:${PAGE}:h1:Header`, `rename:${GLOBAL}:Top menu`, `delete:${GLOBAL}`]);
    await expect(setup("user", ["contacts"])("rename_global_section", { global_section_id: GLOBAL, name: "X" })).rejects.toThrow("isn't turned on for you");
  });

  it("removes a step; one still in use returns its references until forced; admins only", async () => {
    expect(await setup()("remove_funnel_step", { funnel_id: FUNNEL, step_id: STEP, force: false })).toMatchObject({ removed: true });
    refs = [{ kind: "form", id: "f1", name: "Opt-in" }];
    expect(await setup()("remove_funnel_step", { funnel_id: FUNNEL, step_id: STEP, force: false })).toMatchObject({ removed: false, references: refs });
    expect(await setup()("remove_funnel_step", { funnel_id: FUNNEL, step_id: STEP, force: true })).toMatchObject({ removed: true });
    expect(calls).toEqual([`remove:${FUNNEL}:${STEP}:true`, `remove:${FUNNEL}:${STEP}:true`]);
    await expect(setup("user")("remove_funnel_step", { funnel_id: FUNNEL, step_id: STEP, force: true })).rejects.toThrow("Only admins can change funnels.");
  });
});
