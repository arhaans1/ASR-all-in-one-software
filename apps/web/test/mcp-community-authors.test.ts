import { beforeEach, describe, expect, it, vi } from "vitest";

// "Post as" and "Change author" tools (docs/COMMUNITY.md "Post as and changing authors"), with the core database
// functions replaced: the team list, one author change, and a transfer that previews by default.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    communityTeamAuthors: async () => [
      { userId: "u", name: "Olivia", isMe: true },
      { userId: "u2", name: "Sam", isMe: false },
    ],
    canPostAs: async () => true,
    communityTeamWriters: async () => [
      { userId: "u2", name: "Sam", count: 4 },
      { userId: "gone", name: "Old Owner", count: 2 },
    ],
    changeCommunityAuthor: async (_tx: unknown, sub: string, kind: string, id: string, to: string) => (calls.push(["change", sub, kind, id, to]), { changed: true, fromUserId: "u", toUserId: to }),
    transferCommunityPosts: async (_tx: unknown, sub: string, input: { preview: boolean }) => (calls.push(["transfer", sub, input]), { posts: 2, replies: 1, scheduled: 0, moved: !input.preview }),
  };
});

const { communityAuthorTools } = await import("../src/lib/mcp/tools-community-authors");

function setup(modules: string[] = ["community"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  communityAuthorTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

beforeEach(() => {
  calls.length = 0;
});

describe("community author tools", () => {
  it("lists who posts can be written as, and who has written (people who left included)", async () => {
    expect(await setup()("list_community_team_members")({})).toEqual({
      canPostAs: true,
      members: [
        { userId: "u", name: "Olivia", isMe: true },
        { userId: "u2", name: "Sam", isMe: false },
      ],
      writers: [
        { userId: "u2", name: "Sam", count: 4, onTeam: true },
        { userId: "gone", name: "Old Owner", count: 2, onTeam: false },
      ],
    });
    await expect(setup(["contacts"])("list_community_team_members")({})).rejects.toThrow(/isn't turned on/);
  });

  it("changes one item's author", async () => {
    expect(await setup()("change_community_post_author")({ kind: "comment", id: "c1", to_user_id: "u2" })).toEqual({ changed: true, fromUserId: "u", toUserId: "u2" });
    expect(calls).toEqual([["change", SUB, "comment", "c1", "u2"]]);
  });

  it("transfers only after a preview: preview is the default", async () => {
    expect(await setup()("transfer_community_posts")({ from_user_id: "gone", to_user_id: "u" })).toEqual({ posts: 2, replies: 1, scheduled: 0, moved: false, preview: true, summary: "2 posts, 1 comment or reply and 0 scheduled posts" });
    expect(await setup()("transfer_community_posts")({ from_user_id: "gone", to_user_id: "u", community_id: "c", preview: false })).toMatchObject({ moved: true, preview: false });
    expect(calls).toEqual([
      ["transfer", SUB, { fromUserId: "gone", toUserId: "u", communityId: null, preview: true }],
      ["transfer", SUB, { fromUserId: "gone", toUserId: "u", communityId: "c", preview: false }],
    ]);
  });
});
