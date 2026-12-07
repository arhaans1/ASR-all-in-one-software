import { beforeEach, describe, expect, it, vi } from "vitest";

// list_blog_posts / create_blog_post / update_blog_post / delete_blog_post with the core functions replaced: the module
// check, arguments mapped to core's shape, publishing (now, scheduled, back to a draft) and the links in replies.
vi.mock("server-only", () => ({}));
const P1 = "11111111-1111-4111-8111-111111111111";
const SUB = "33333333-2222-4333-8444-555555555555";
type Row = { id: string; title: string; slug: string; status: string; publishedAt: Date | null; body: string; excerpt: string; coverImageUrl: string | null; authorName: string; categories: string[]; seoTitle: string; seoDescription: string };
let rows: Row[] = [];
let domains: { hostname: string; status: string }[] = [];
const calls: unknown[][] = [];
const row = (over: Partial<Row> = {}): Row => ({ id: P1, title: "Hi", slug: "hi", status: "draft", publishedAt: null, body: "x", excerpt: "", coverImageUrl: null, authorName: "", categories: [], seoTitle: "", seoDescription: "", ...over });
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listDomains: async () => domains,
    listBlogPosts: async () => rows,
    getBlogPost: async (_tx: unknown, _s: string, id: string) => rows.find((p) => p.id === id) ?? null,
    createBlogPost: async (_tx: unknown, _scope: unknown, input: Record<string, unknown>) => {
      calls.push(["create", input]);
      rows.push(row({ title: input.title as string, slug: "grow" }));
      return { id: P1, slug: "grow" };
    },
    updateBlogPost: async (_tx: unknown, _s: string, id: string, input: unknown) => void calls.push(["update", id, input]),
    publishBlogPost: async (_tx: unknown, _s: string, id: string, at: Date | null) => void calls.push(["publish", id, at?.toISOString() ?? null]),
    unpublishBlogPost: async (_tx: unknown, _s: string, id: string) => void calls.push(["unpublish", id]),
    deleteBlogPost: async (_tx: unknown, _s: string, id: string) => void calls.push(["delete", id]),
  };
});

const { blogTools } = await import("../src/lib/mcp/tools-blog");

function setup(modules = ["funnels"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "user", modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  blogTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP blog tools", () => {
  beforeEach(() => {
    calls.length = 0;
    rows = [];
    domains = [];
  });

  it("creates a draft from Markdown with its settings, and links to the editor and the app's blog address", async () => {
    const out = (await setup()("create_blog_post")({ title: "Grow", body: "## Hi", categories: ["Tips"], cover_image_url: "https://x.test/a.png", seo_title: "Grow fast" })) as Record<string, unknown>;
    expect(calls).toEqual([["create", { title: "Grow", body: "## Hi", categories: ["Tips"], coverImageUrl: "https://x.test/a.png", seoTitle: "Grow fast" }]]);
    expect(out).toMatchObject({ id: P1, state: "draft", editorUrl: `https://crm.example.test/s/${SUB}/pages/blog/${P1}`, url: `https://crm.example.test/b/${SUB}/grow` });
  });

  it("publishes now, schedules, or takes a post back to a draft; links use the account's live domain", async () => {
    rows = [row()];
    domains = [{ hostname: "pending.test", status: "pending" }, { hostname: "coach.test", status: "active" }];
    const out = (await setup()("update_blog_post")({ post_id: P1, publish: "now" })) as Record<string, unknown>;
    expect(calls).toEqual([["publish", P1, null]]);
    expect(out.url).toBe("https://coach.test/blog/hi");
    calls.length = 0;
    await setup()("update_blog_post")({ post_id: P1, excerpt: "Short", cover_image_url: null, publish_at: "2026-12-20T09:00:00+05:30" });
    expect(calls).toEqual([["update", P1, { excerpt: "Short", coverImageUrl: "" }], ["publish", P1, "2026-12-20T03:30:00.000Z"]]);
    calls.length = 0;
    await setup()("update_blog_post")({ post_id: P1, publish: "draft" });
    expect(calls).toEqual([["unpublish", P1]]);
  });

  it("lists posts with their state; deletes on request; needs Pages & websites", async () => {
    rows = [row({ status: "published", publishedAt: new Date(Date.now() - 1000) }), row({ id: "p2", slug: "later", status: "published", publishedAt: new Date(Date.now() + 86_400_000) })];
    const listed = (await setup()("list_blog_posts")({})) as { posts: { state: string }[]; blogUrl: string };
    expect(listed.posts.map((p) => p.state)).toEqual(["live", "scheduled"]);
    expect(listed.blogUrl).toBe(`https://crm.example.test/b/${SUB}`);
    expect(await setup()("delete_blog_post")({ post_id: P1 })).toEqual({ deleted: true, id: P1 });
    await expect(setup(["contacts"])("list_blog_posts")({})).rejects.toThrow("Pages & websites isn't turned on for you");
    await expect(setup()("get_blog_post")({ post_id: "44444444-4444-4444-8444-444444444444" })).rejects.toThrow("No blog post with that id");
  });
});
