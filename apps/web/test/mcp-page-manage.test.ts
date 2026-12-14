import { beforeEach, describe, expect, it, vi } from "vitest";

// The page / funnel management tools, with the core functions replaced: checks access, which edits run, and the replies.
vi.mock("server-only", () => ({}));
const calls: string[] = [];
let pages: Record<string, { id: string; title: string; slug: string; publishedAt: Date | null; content: Record<string, unknown> }> = {};
let formsById: Record<string, { id: string; name: string; status: string }> = {};
let step: { funnelId: string; funnel: string; step: string } | null = null;
const TEST = { id: "t1", pageId: "", variantPageId: "v1", variantTitle: "Home (B)", variantSlug: "home-b", variantPublished: false, splitPercent: 50, goal: "opt_in", status: "running", winner: null, startedAt: new Date("2026-12-01T00:00:00Z"), endedAt: null };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    pageFunnelStep: async () => step,
    getForm: async (_tx: unknown, _s: string, id: string) => formsById[id] ?? null,
    setFormStatus: async (_tx: unknown, _s: string, id: string, status: string) => (calls.push(`formStatus:${id}:${status}`), void (formsById[id]!.status = status)),
    duplicateForm: async () => (calls.push("duplicateForm"), (formsById.f2 = { id: "f2", name: "Quiz (copy)", status: "active" }), "f2"),
    deleteForm: async (_tx: unknown, _s: string, id: string) => (calls.push(`deleteForm:${id}`), void delete formsById[id]),
    getPage: async (_tx: unknown, _s: string, id: string) => pages[id] ?? null,
    updatePageDetails: async (_tx: unknown, _s: string, id: string, i: { title: string; slug: string }) => void calls.push(`details:${id}:${i.title}:${i.slug}`),
    duplicatePage: async () => (calls.push("duplicate"), (pages.c1 = { id: "c1", title: "Home (copy)", slug: "home-copy", publishedAt: null, content: {} }), { id: "c1", slug: "home-copy" }),
    deletePage: async (_tx: unknown, _s: string, id: string) => (calls.push(`delete:${id}`), void delete pages[id]),
    savePageTrackingCode: async (_tx: unknown, _s: string, id: string, c: { headCode: string; bodyCode: string }) => void calls.push(`code:${id}:${c.headCode}|${c.bodyCode}`),
    getFunnel: async () => ({ name: "Spring class", steps: [{ pageId: "p1", name: "Opt-in", slug: "home" }, { pageId: null, name: "Checkout", slug: null }], forms: [{ id: "f1", name: "Popup" }], workflows: [] }),
    deleteFunnel: async (_tx: unknown, _s: string, id: string, o: { keepPages?: boolean } = {}) => (
      calls.push(`deleteFunnel:${id}${o.keepPages ? ":keep" : ""}`), o.keepPages ? { pagesDeleted: 0, keptPages: [] } : { pagesDeleted: 1, keptPages: [] }
    ),
    deleteFunnelWithParts: async (_tx: unknown, _s: string, id: string, o: { parts?: boolean }) => (
      calls.push(`deleteFunnelWithParts:${id}:${o.parts}`), { deleted: true, id, removed: { automations: 1, forms: 1, pages: 1, productArchived: true } }
    ),
    listAbTests: async (_tx: unknown, _s: string, pageId: string) => [{ ...TEST, pageId }],
    abTestResults: async () => ({ a: { visitors: 200, optIns: 20, bookings: 0, buyers: 0, revenue: {} }, b: { visitors: 200, optIns: 40, bookings: 0, buyers: 0, revenue: {} } }),
    duplicatePageAsVariant: async () => (calls.push("variant"), { id: "v9", slug: "home-b" }),
    startAbTest: async (_tx: unknown, _s: unknown, raw: { variantPageId: string; splitPercent: number; goal: string }) => (calls.push(`start:${raw.variantPageId}:${raw.splitPercent}:${raw.goal}`), "t2"),
    updateAbTest: async (_tx: unknown, _s: string, id: string, raw: { splitPercent: number; goal: string }) => void calls.push(`update:${id}:${raw.splitPercent}:${raw.goal}`),
    endAbTest: async (_tx: unknown, _s: string, id: string, winner: string | null, promote: boolean) => void calls.push(`end:${id}:${winner}:${promote}`),
  };
});

const { pageManageTools } = await import("../src/lib/mcp/tools-pages-manage");
const SUB = "11111111-2222-4333-8444-555555555555";


function setup(level = "admin", modules = ["funnels"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pageManageTools(tool, ctx as never);
  return (name: string, args: Record<string, unknown>) => tools.get(name)!({ sub_account_id: SUB, ...args });
}

describe("MCP page and funnel management tools", () => {
  beforeEach(() => {
    calls.length = 0;
    step = null;
    formsById = { f1: { id: "f1", name: "Quiz", status: "active" } };
    pages = { p1: { id: "p1", title: "Home", slug: "home", publishedAt: new Date(), content: { headCode: "<script>a</script>" } } };
  });

  it("renames and moves a page, but sends a funnel step's address change to update_funnel_step", async () => {
    const run = setup();
    expect(await run("update_page_details", { page_id: "p1", title: "Welcome", slug: "welcome" })).toMatchObject({ title: "Welcome", slug: "welcome", liveUrl: `https://crm.example.test/p/${SUB}/welcome` });
    expect(calls).toEqual(["details:p1:Welcome:welcome"]);

    step = { funnelId: "f9", funnel: "Spring class", step: "Opt-in" };
    await expect(run("update_page_details", { page_id: "p1", slug: "other" })).rejects.toThrow(/update_funnel_step \(funnel_id f9\)/);
    // A rename alone is fine for a funnel page.
    await run("update_page_details", { page_id: "p1", title: "Opt-in v2" });
    expect(calls.at(-1)).toBe("details:p1:Opt-in v2:home");
    await expect(run("update_page_details", { page_id: "p1" })).rejects.toThrow(/title, slug or both/);
    await expect(run("update_page_details", { page_id: "nope", title: "x" })).rejects.toThrow(/No page/);
  });

  it("duplicates, deletes (noting the funnel step it leaves empty) and sets page code keeping the other half", async () => {
    const run = setup("user");
    expect(await run("duplicate_page", { page_id: "p1" })).toMatchObject({ id: "c1", title: "Home (copy)", slug: "home-copy", editorUrl: `https://crm.example.test/s/${SUB}/pages/c1` });

    await run("set_page_code", { page_id: "p1", body_code: "<noscript/>" });
    expect(calls.at(-1)).toBe("code:p1:<script>a</script>|<noscript/>");

    step = { funnelId: "f9", funnel: "Spring class", step: "Opt-in" };
    const out = (await run("delete_page", { page_id: "p1" })) as { ok: boolean; note: string };
    expect(out.ok).toBe(true);
    expect(out.note).toMatch(/"Opt-in" step of the funnel "Spring class" has no page now/);
    expect(calls).toEqual(["duplicate", "code:p1:<script>a</script>|<noscript/>", "delete:p1"]);
  });

  it("deletes a funnel and its pages for admins only and lists what it leaves behind", async () => {
    await expect(setup("user")("delete_funnel", { funnel_id: "f1" })).rejects.toThrow(/Only admins/);
    const out = (await setup()("delete_funnel", { funnel_id: "f1" })) as { pages_deleted: number; kept: { pages: unknown[]; forms: unknown[] } };
    expect(calls).toEqual(["deleteFunnel:f1"]);
    expect(out.pages_deleted).toBe(1);
    expect(out.kept.pages).toEqual([]);
    expect(out.kept.forms).toEqual([{ id: "f1", name: "Popup" }]);
    // keep_pages: only the funnel goes, and its pages are listed as kept.
    const kept = (await setup()("delete_funnel", { funnel_id: "f1", keep_pages: true })) as { pages_deleted: number; kept: { pages: unknown[] } };
    expect(kept).toMatchObject({ pages_deleted: 0, kept: { pages: [{ id: "p1", name: "Opt-in", slug: "home" }] } });
    expect(calls).toEqual(["deleteFunnel:f1", "deleteFunnel:f1:keep"]);
    // delete_parts: its automations, forms and pages go too, and its own product (Paid VSL) is archived.
    expect(await setup()("delete_funnel", { funnel_id: "f1", delete_parts: true })).toMatchObject({ removed: { automations: 1, forms: 1, pages: 1, productArchived: true } });
    expect(calls).toEqual(["deleteFunnel:f1", "deleteFunnel:f1:keep", "deleteFunnelWithParts:f1:true"]);
  });

  it("runs a split test end to end: start with a copy, read results, change it, end it promoting B", async () => {
    const run = setup("user");
    expect(await run("start_ab_test", { page_id: "p1", copy: true, split_percent: 30, goal: "booking" })).toMatchObject({ id: "t2", variantPageId: "v9" });
    await expect(run("start_ab_test", { page_id: "p1", split_percent: 50, goal: "opt_in" })).rejects.toThrow(/either variant_page_id or copy/);

    const [t] = (await run("list_ab_tests", { page_id: "p1" })) as { verdict: { rateA: number; rateB: number; winner: string | null; enoughData: boolean } }[];
    expect(t!.verdict).toMatchObject({ rateA: 0.1, rateB: 0.2, winner: "b", enoughData: true });

    await run("update_ab_test", { page_id: "p1", test_id: "t1", split_percent: 20 });
    await expect(run("end_ab_test", { page_id: "p1", test_id: "t1", winner: "a", promote_b: true })).rejects.toThrow(/needs winner: b/);
    await run("end_ab_test", { page_id: "p1", test_id: "t1", winner: "b", promote_b: true });
    expect(calls).toEqual(["variant", "start:v9:30:booking", "update:t1:20:opt_in", "end:t1:b:true"]);
  });

  it("needs the funnels module", async () => {
    await expect(setup("admin", [])("duplicate_page", { page_id: "p1" })).rejects.toThrow(/isn't turned on/);
    expect(calls).toEqual([]);
  });
  it("pauses, duplicates and deletes forms of this account", async () => {
    const run = setup("user");
    expect(await run("set_form_status", { form_id: "f1", status: "paused" })).toEqual({ id: "f1", status: "paused" });
    expect(await run("duplicate_form", { form_id: "f1" })).toMatchObject({ id: "f2", name: "Quiz (copy)", link: "https://crm.example.test/f/f2" });
    expect(await run("delete_form", { form_id: "f1" })).toEqual({ ok: true, deleted: { id: "f1", name: "Quiz" } });
    await expect(run("delete_form", { form_id: "f1" })).rejects.toThrow(/No form/);
    expect(calls).toEqual(["formStatus:f1:paused", "duplicateForm", "deleteForm:f1"]);
  });
});
