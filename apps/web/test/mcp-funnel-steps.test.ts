import { beforeEach, describe, expect, it, vi } from "vitest";

// update_funnel_step, with the core functions replaced: checks admin-only access, which edits run, and the reply.
vi.mock("server-only", () => ({}));
const calls: string[] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    renameFunnelStep: async (_tx: unknown, _s: string, _f: string, _id: string, name: string) => void calls.push(`name:${name}`),
    setFunnelStepPath: async (_tx: unknown, _s: string, _f: string, _id: string, slug: string) => (calls.push(`path:${slug}`), { slug, changed: true, previous: "old-thanks" }),
    setFunnelStepUrl: async (_tx: unknown, _s: string, _f: string, _id: string, url: string) => void calls.push(`url:${url}`),
    moveFunnelStep: async (_tx: unknown, _s: string, _f: string, _id: string, to: number) => (calls.push(`move:${to}`), []),
    getFunnel: async () => ({ steps: [{ id: "s1", name: "Thanks", kind: "page", slug: "thanks", url: null }] }),
    replaceFunnelStepPage: async (_tx: unknown, _s: string, _f: string, stepId: string, pageId: string, opts: { keepAddress?: boolean }) => (
      calls.push(`page:${pageId}:${opts.keepAddress ?? "default"}`),
      { stepId, pageId, slug: "thanks", previousPageId: "old", previousSlug: "thanks-old", forms: [{ formId: "f1", shownOnNewPage: true }, { formId: "f2", shownOnNewPage: false }] }
    ),
  };
});

const { pageTools } = await import("../src/lib/mcp/tools-pages");
const SUB = "11111111-2222-4333-8444-555555555555";
const FUNNEL = "22222222-2222-4333-8444-555555555555";
const STEP = "33333333-2222-4333-8444-555555555555";

function setup(level: string) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pageTools(tool, ctx as never);
  return tools.get("update_funnel_step")!;
}

describe("MCP update_funnel_step", () => {
  beforeEach(() => void (calls.length = 0));

  it("renames, changes the address, sets a link and moves the step (1-based) in one call", async () => {
    const run = setup("admin");
    const out = (await run({ sub_account_id: SUB, funnel_id: FUNNEL, step_id: STEP, name: "Welcome", path: "welcome", url: "{{funnel.offer_link}}", position: 2 })) as { redirect: string; steps: unknown[] };
    expect(calls).toEqual(["name:Welcome", "path:welcome", "url:{{funnel.offer_link}}", "move:1"]);
    expect(out.redirect).toBe(`https://crm.example.test/p/${SUB}/old-thanks now sends visitors to the new address (308).`);
    expect(out.steps).toEqual([{ position: 1, id: "s1", name: "Thanks", kind: "page", slug: "thanks", url: null, liveUrl: `https://crm.example.test/p/${SUB}/thanks` }]);
  });

  it("puts another page on the step and says which forms the new page doesn't show yet", async () => {
    const PAGE = "44444444-2222-4333-8444-555555555555";
    const out = (await setup("admin")({ sub_account_id: SUB, funnel_id: FUNNEL, step_id: STEP, page_id: PAGE })) as { replaced: { forms: { formId: string; hint?: string }[] } };
    expect(calls).toEqual([`page:${PAGE}:default`]);
    expect(out.replaced).toMatchObject({ pageId: PAGE, slug: "thanks", previousSlug: "thanks-old" });
    expect(out.replaced.forms[0]).not.toHaveProperty("hint");
    expect(out.replaced.forms[1]!.hint).toContain('data-asr-popup="f2"');
    calls.length = 0;
    await setup("admin")({ sub_account_id: SUB, funnel_id: FUNNEL, step_id: STEP, page_id: PAGE, keep_address: false });
    expect(calls).toEqual([`page:${PAGE}:false`]);
  });

  it("refuses people who aren't admins, and calls with nothing to change", async () => {
    await expect(setup("user")({ funnel_id: FUNNEL, step_id: STEP, name: "x" })).rejects.toThrow(/Only admins/);
    await expect(setup("admin")({ funnel_id: FUNNEL, step_id: STEP })).rejects.toThrow(/at least one/);
    expect(calls).toEqual([]);
  });
});
