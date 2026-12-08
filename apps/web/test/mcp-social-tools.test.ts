import { beforeEach, describe, expect, it, vi } from "vitest";

// The social planner tools, with the core database functions replaced: the module check, media ids becoming library
// paths, and "only what you pass changes" on update.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const POST = "22222222-2222-4333-8444-555555555555";
const FB = "33333333-2222-4333-8444-555555555555";
const IG = "44444444-2222-4333-8444-555555555555";
const IMG = "55555555-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
const post = {
  id: POST,
  status: "draft",
  body: "Old text",
  media: [{ path: `${SUB}/social/a.png`, url: "https://cdn.test/a.png", mime: "image/png", kind: "image", width: 1, height: 1 }],
  format: "post",
  firstComment: "#tags",
  scheduledAt: "2026-12-20T04:30:00.000Z",
  approvalStatus: "none",
  approvalNote: null,
  approvedBy: null,
  approvedAt: null,
  publishedAt: null,
  createdBy: "u",
  createdAt: "2026-12-01T00:00:00.000Z",
  targets: [{ id: "t", accountId: FB, platform: "facebook", accountName: "Smile Dental", username: null, pictureUrl: null, bodyOverride: "FB text", status: "pending", attempts: 0, lastError: null, permalink: null, commentStatus: null, postedAt: null, insights: null, insightsAt: null, followersCount: 10 }],
};
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listSocialAccounts: async () => [{ id: FB, platform: "facebook", name: "Smile Dental", username: null, followersCount: 10, status: "active", lastError: null }],
    getSocialSettings: async () => ({ requireApproval: true }),
    listSocialPosts: async (_tx: unknown, _sub: string, range: unknown) => (calls.push(["list", range]), [post]),
    listMedia: async () => [{ id: IMG, path: `${SUB}/social/b.png` }],
    createSocialPost: async (_tx: unknown, _scope: unknown, input: unknown, action: string) => (calls.push(["create", input, action]), POST),
    updateSocialPost: async (_tx: unknown, _scope: unknown, id: string, input: unknown, action: string) => void calls.push(["update", id, input, action]),
    getSocialPost: async (_tx: unknown, _sub: string, id: string) => (id === POST ? post : null),
    decideSocialPost: async (_tx: unknown, _sub: string, id: string, decision: string, note: string | null) => void calls.push(["decide", id, decision, note]),
    deleteSocialPost: async (_tx: unknown, _sub: string, id: string) => void calls.push(["delete", id]),
  };
});

const { socialTools } = await import("../src/lib/mcp/tools-social");

function setup(modules: string[] = ["social"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  socialTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP social planner tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("lists accounts with the approval setting, and needs the Social planner", async () => {
    expect(await setup()("list_social_accounts")({})).toMatchObject({ accounts: [{ id: FB, followers: 10 }], requireApproval: true });
    await expect(setup(["contacts"])("list_social_accounts")({})).rejects.toThrow(/Social planner isn't turned on/);
  });

  it("lists posts in a range, at most 120 days", async () => {
    const out = (await setup()("list_social_posts")({ from: "2026-12-01T00:00:00+05:30", to: "2026-12-31T00:00:00+05:30", include_undated: true })) as { accounts: { text: string }[] }[];
    expect(out[0]!.accounts[0]).toMatchObject({ accountId: FB, text: "FB text" });
    expect(calls[0]![1]).toMatchObject({ undated: true });
    await expect(setup()("list_social_posts")({ from: "2026-01-01T00:00:00Z", to: "2026-12-31T00:00:00Z", include_undated: true })).rejects.toThrow(/120 days/);
  });

  it("creates a post with library files, and refuses unknown ones", async () => {
    await setup()("create_social_post")({ body: "Hello", media_ids: [IMG], account_ids: [FB, IG], scheduled_at: "2026-12-20T10:00:00+05:30", action: "approval" });
    expect(calls[0]).toEqual([
      "create",
      { body: "Hello", media: [{ path: `${SUB}/social/b.png` }], format: undefined, firstComment: null, accountIds: [FB, IG], overrides: {}, scheduledAt: "2026-12-20T10:00:00+05:30" },
      "approval",
    ]);
    await expect(setup()("create_social_post")({ media_ids: [POST], action: "draft" })).rejects.toThrow(/No file with id/);
  });

  it("updates only what's passed", async () => {
    await setup()("update_social_post")({ post_id: POST, body: "New text", action: "schedule" });
    expect(calls[0]).toEqual([
      "update",
      POST,
      { body: "New text", media: [{ path: `${SUB}/social/a.png` }], format: "post", firstComment: "#tags", accountIds: [FB], overrides: { [FB]: "FB text" }, scheduledAt: "2026-12-20T04:30:00.000Z" },
      "schedule",
    ]);
    await expect(setup()("update_social_post")({ post_id: IG, action: "draft" })).rejects.toThrow(/No social post/);
  });

  it("approves, asks for changes and deletes", async () => {
    await setup()("review_social_post")({ post_id: POST, decision: "reject", note: "Shorter" });
    await setup()("delete_social_post")({ post_id: POST });
    expect(calls).toEqual([["decide", POST, "reject", "Shorter"], ["delete", POST]]);
  });
});
