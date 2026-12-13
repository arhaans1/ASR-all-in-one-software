import { beforeEach, describe, expect, it, vi } from "vitest";

// The social planner tools, with the core database functions replaced: the module check, media ids becoming library
// paths, and "only what you pass changes" on update.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const POST = "22222222-2222-4333-8444-555555555555";
const FB = "33333333-2222-4333-8444-555555555555";
const IG = "44444444-2222-4333-8444-555555555555";
const IMG = "55555555-2222-4333-8444-555555555555";
const FEED = "66666666-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
const feed = { id: FEED, name: "Blog", url: "https://blog.test/feed", accountIds: [FB], action: "schedule", postAt: "10:00", template: "{{title}} {{link}}", active: true, checkedAt: null, nextCheckAt: new Date(), lastError: null, postsMade: 3 };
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
    listSocialFeeds: async () => [feed],
    listSocialFeedItems: async () => [{ id: "i", title: "New blog", link: "https://blog.test/a", publishedAt: null, status: "posted", postId: POST, note: null, createdAt: new Date() }],
    saveSocialFeed: async (_tx: unknown, _scope: unknown, id: string | null, input: unknown) => (calls.push(["saveFeed", id, input]), id ?? FEED),
    setSocialFeedActive: async (_tx: unknown, _sub: string, id: string, active: boolean) => void calls.push(["feedActive", id, active]),
    checkSocialFeedNow: async (_tx: unknown, _sub: string, id: string) => void calls.push(["feedCheck", id]),
    deleteSocialFeed: async (_tx: unknown, _sub: string, id: string) => void calls.push(["deleteFeed", id]),
    socialLeadsEnabled: () => true,
    rescheduleSocialPost: async (_tx: unknown, _sub: string, id: string, at: string) => void calls.push(["reschedule", id, at]),
    retrySocialPost: async (_tx: unknown, _sub: string, id: string) => void calls.push(["retry", id]),
    publishSocialPostNow: async (_run: unknown, id: string) => {
      calls.push(["publishNow", id]);
      throw new Error("graph down");
    },
    removeSocialAccount: async (_tx: unknown, _sub: string, id: string) => void calls.push(["removeAccount", id]),
    saveSocialSettings: async (_tx: unknown, scope: unknown, input: unknown) => void calls.push(["settings", scope, input]),
    subscribeSocialWebhooks: async (_run: unknown, sub: string, opts: unknown) => (calls.push(["webhooks", sub, opts]), { on: 0, failed: 1, errors: ["Token expired"] }),
    runSocialInsights: async (_run: unknown, opts: unknown) => (calls.push(["insights", opts]), { posts: 1, accounts: 0, failed: 0, rateLimited: false }),
    importSocialPosts: async (_tx: unknown, scope: unknown, input: unknown, tz: string) => (calls.push(["import", scope, input, tz]), { created: 1, problems: [{ row: 3, message: "No text." }] }),
    listLeadForms: async () => [{ id: "123456", name: "Free guide", accountId: FB }],
    listSocialLeads: async (_tx: unknown, _sub: string, opts: unknown) => (
      calls.push(["leads", opts]),
      [{ id: "l1", contactId: POST, formId: "123456", formName: "Free guide", adName: "Ad 1", campaignName: "Leads", page: "Smile Dental", fields: { email: "a@b.test" }, submittedAt: new Date("2026-12-01T00:00:00.000Z") }]
    ),
  };
});

const { socialTools } = await import("../src/lib/mcp/tools-social");

function setup(modules: string[] = ["social"], permissions: string[] = []) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules, permissions, subAccount: { timezone: "Asia/Dubai" }, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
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

  it("lists RSS feeds and a feed's items, and saves only what's passed", async () => {
    expect(await setup()("list_social_feeds")({})).toMatchObject({ feeds: [feed], url: "https://crm.example.test/s/" + SUB + "/social/feeds" });
    expect(await setup()("list_social_feeds")({ feed_id: FEED })).toMatchObject({ feed, items: [{ status: "posted" }] });
    await expect(setup()("list_social_feeds")({ feed_id: POST })).rejects.toThrow(/No feed/);
    await setup()("save_social_feed")({ feed_id: FEED, action: "draft" });
    expect(calls[0]).toEqual(["saveFeed", FEED, { url: feed.url, name: "Blog", accountIds: [FB], action: "draft", postAt: "10:00", template: feed.template, active: true }]);
    await setup()("save_social_feed")({ url: "https://news.test/rss" });
    expect(calls[1]).toEqual(["saveFeed", null, expect.objectContaining({ url: "https://news.test/rss", name: "", accountIds: [], action: "draft", postAt: null, active: true })]);
    await expect(setup()("save_social_feed")({})).rejects.toThrow(/url/);
  });

  it("turns a feed off, checks it now and deletes it", async () => {
    await setup()("set_social_feed_status")({ feed_id: FEED, active: false });
    await setup()("set_social_feed_status")({ feed_id: FEED, check_now: true });
    await expect(setup()("set_social_feed_status")({ feed_id: FEED })).rejects.toThrow(/Pass active/);
    await setup()("delete_social_feed")({ feed_id: FEED });
    expect(calls).toEqual([["feedActive", FEED, false], ["feedCheck", FEED], ["deleteFeed", FEED]]);
  });

  it("lists Facebook lead forms and leads, and needs Contacts", async () => {
    expect(await setup(["contacts"])("list_facebook_lead_forms")({})).toEqual({ enabled: true, forms: [{ id: "123456", name: "Free guide", accountId: FB }] });
    const out = (await setup(["contacts"])("list_facebook_leads")({ form_id: "123456", limit: 10 })) as { leads: unknown[]; url: string };
    expect(out.leads[0]).toMatchObject({ contactId: POST, formName: "Free guide", answers: { email: "a@b.test" }, submittedAt: "2026-12-01T00:00:00.000Z" });
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/contacts`);
    expect(calls[0]).toEqual(["leads", { formId: "123456", contactId: null, limit: 10 }]);
    await expect(setup(["social"])("list_facebook_leads")({ limit: 10 })).rejects.toThrow();
  });
  it("reschedules a post, and retries a failed one even when publishing at once fails", async () => {
    expect(await setup()("reschedule_social_post")({ post_id: POST, scheduled_at: "2026-12-22T10:00:00+05:30" })).toMatchObject({ id: POST });
    expect(await setup()("retry_social_post")({ post_id: POST })).toMatchObject({ id: POST });
    expect(calls).toEqual([["reschedule", POST, "2026-12-22T10:00:00+05:30"], ["retry", POST], ["publishNow", POST]]);
  });

  it("removes an account and saves the approval setting", async () => {
    expect(await setup()("remove_social_account")({ account_id: FB })).toEqual({ ok: true });
    expect(await setup()("update_social_settings")({ require_approval: false })).toEqual({ requireApproval: true });
    expect(calls).toEqual([["removeAccount", FB], ["settings", { agencyId: "a", subAccountId: SUB }, { requireApproval: false }]]);
  });

  it("turns on comments only with social.manage, and passes on Facebook's error", async () => {
    await expect(setup()("turn_on_social_comments")({})).rejects.toThrow(/permission to manage social accounts/);
    expect(calls).toEqual([]);
    await expect(setup(["social"], ["social.manage"])("turn_on_social_comments")({ account_ids: [FB] })).rejects.toThrow(/Facebook said: Token expired/);
    expect(calls).toEqual([["webhooks", SUB, { accountIds: [FB] }]]);
  });

  it("refreshes a post's numbers only for a post the person can see", async () => {
    expect(await setup()("refresh_social_insights")({ post_id: POST })).toMatchObject({ id: POST, refreshed: 1, rateLimited: false });
    expect(calls).toEqual([["insights", { postId: POST, limit: 10, subAccountId: SUB }]]);
    await expect(setup()("refresh_social_insights")({ post_id: FEED })).rejects.toThrow(/No social post/);
    expect(calls.length).toBe(1);
  });

  it("bulk uploads posts in the account's time zone", async () => {
    const out = await setup()("import_social_posts")({ rows: [{ date: "2026-12-25", time: "10:00", text: "Merry", media: "a.png" }], account_ids: [FB], action: "schedule" });
    expect(out).toEqual({ created: 1, problems: [{ row: 3, message: "No text." }], url: `https://crm.example.test/s/${SUB}/social` });
    expect(calls[0]).toEqual(["import", { agencyId: "a", subAccountId: SUB, userId: "u" }, { rows: [{ date: "2026-12-25", time: "10:00", text: "Merry", firstComment: null, media: "a.png" }], accountIds: [FB], action: "schedule" }, "Asia/Dubai"]);
  });
});
