import { beforeEach, describe, expect, it, vi } from "vitest";

// Community post and event tools, with the core database functions replaced: the module check, channel by name,
// posting now or later, and events on the account's clock.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const COM = "22222222-2222-4333-8444-555555555555";
const CH = "33333333-2222-4333-8444-555555555555";
const EVT = "44444444-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getCommunity: async (_tx: unknown, _sub: string, id: string) => (id === COM ? { id: COM, name: "Smile Club", portalId: SUB, channels: [{ id: CH, name: "Announcements", teamOnly: true }] } : null),
    listPosts: async (_tx: unknown, _id: string, _ch: unknown, view: unknown) => (calls.push(["listPosts", view]), [{ id: "p", channelId: CH, title: "Hi", body: "Hello", imageUrl: null, pinned: false, likeCount: 2, commentCount: 1, authorName: "Team", authorIsTeam: true, pollOptions: ["A", "B"], pollCounts: [3, 1], pollClosedAt: null, createdAt: new Date(), activeAt: new Date() }]),
    listScheduledPosts: async () => [{ id: "s", channelId: CH, title: null, body: "Later", publishAt: new Date("2026-12-20T04:30:00Z"), authorName: "Team" }],
    accountTimeZone: async () => "Asia/Kolkata",
    createTeamPost: async (_tx: unknown, _scope: unknown, community: string, input: unknown) => (calls.push(["post", community, input]), "new-post"),
    scheduleTeamPost: async (_tx: unknown, _scope: unknown, community: string, input: unknown) => (calls.push(["schedule", community, input]), { id: "sched", publishAt: new Date("2026-12-20T04:30:00Z") }),
    listCommunityEvents: async () => [{ id: EVT, title: "Live Q&A", description: null, startsAt: new Date("2026-12-21T13:30:00Z"), nextStartsAt: new Date("2026-12-28T13:30:00Z"), durationMinutes: 60, location: "https://meet.example/x", reminders: ["1h"], repeat: "weekly", repeatUntil: null, skippedDates: ["2027-01-04"] }],
    saveCommunityEvent: async (_tx: unknown, _scope: unknown, community: string, input: unknown) => (calls.push(["event", community, input]), EVT),
    deleteCommunityEvent: async (_tx: unknown, _sub: string, id: string) => void calls.push(["deleteEvent", id]),
    listMembers: async () => [
      { id: "m1", contactId: "c1", status: "active", source: "manual", joinedAt: new Date(), name: "Asha Rao", email: "asha@x.test", posts: 2 },
      { id: "m2", contactId: "c2", status: "removed", source: "manual", joinedAt: new Date(), name: "Ravi", email: null, posts: 0 },
    ],
    addMemberByEmail: async (_tx: unknown, _scope: unknown, community: string, input: unknown) => (calls.push(["addMember", community, input]), "c9"),
    setMemberStatus: async (_tx: unknown, _sub: string, id: string, status: string) => void calls.push(["memberStatus", id, status]),
    getPost: async (_tx: unknown, _sub: string, id: string) => (id === "p" ? { id: "p", communityId: COM, channelId: CH, title: null, body: "Hello", imageUrl: null, pinned: false, createdAt: new Date() } : null),
    listComments: async () => [{ id: "k1", body: "Nice", createdAt: new Date(), authorIsTeam: false, authorName: "Asha" }],
    postFollowerCount: async () => 3,
    postAuthorName: async () => "Olivia",
    addTeamComment: async (_tx: unknown, _scope: unknown, post: string, body: string, _parent?: string, postAs?: string) => (calls.push(postAs ? ["comment", post, body, postAs] : ["comment", post, body]), "k2"),
    sendReplyNotice: async (_tx: unknown, id: string, origin: string) => void calls.push(["notice", id, origin]),
    deleteComment: async (_tx: unknown, _sub: string, id: string) => void calls.push(["deleteComment", id]),
    listPendingPosts: async () => [
      { id: "w1", channelId: CH, title: null, body: "My win", imageUrl: null, authorName: "Asha", createdAt: new Date() },
      { id: "w2", channelId: CH, title: null, body: "Photo", imageUrl: "https://x.test/a.png", authorName: "Ravi", createdAt: new Date() },
    ],
    listJoinRequests: async () => [{ id: "r1", name: "Meena", email: "m@x.test", questions: ["Why?", "Where?"], answers: ["To learn"], createdAt: new Date() }],
    approvePendingPost: async (_tx: unknown, _sub: string, id: string) => (calls.push(["approvePost", id]), "post-1"),
    declinePendingPost: async (_tx: unknown, _sub: string, id: string) => (calls.push(["declinePost", id]), ""),
    approveJoinRequest: async (_tx: unknown, _sub: string, id: string) => (calls.push(["approveJoin", id]), "c1"),
    declineJoinRequest: async (_tx: unknown, _sub: string, id: string) => void calls.push(["declineJoin", id]),
    // r2 came from the portal's About page (the main community): approving it emails a sign-in link.
    joinRequestTarget: async (_tx: unknown, _sub: string, id: string) => (id === "r2" ? { communityId: "general-1", kind: "general", email: "new@x.test" } : { communityId: COM, kind: "group", email: "a@x.test" }),
    removeMember: async (_tx: unknown, contact: string, opts: { block: boolean }) => (calls.push(["removeMember", contact, opts]), { courses: 2, communities: 1, blocked: opts.block }),
    unblockMember: async (_tx: unknown, contact: string) => (calls.push(["unblock", contact]), true),
    rescheduleTeamPost: async (_tx: unknown, _sub: string, id: string, at: string) => (calls.push(["reschedule", id, at]), new Date("2026-12-22T04:30:00Z")),
    postScheduledNow: async (_tx: unknown, _scope: unknown, id: string) => (calls.push(["postNow", id]), "post-9"),
    removePostImage: async (_tx: unknown, _sub: string, id: string) => (calls.push(["removePostImage", id]), id === "p" ? `https://x.supabase.co/storage/v1/object/public/media/${SUB}/community/a.webp` : null),
    announcePost: async (_tx: unknown, _sub: string, id: string, origin: string) => (calls.push(["announce", id, origin]), 12),
    addContactsToGroup: async (_tx: unknown, scope: unknown, community: string, ids: string[]) => (calls.push(["toGroup", scope, community, ids]), ids.length),
    giveCourseToContacts: async (_tx: unknown, scope: unknown, course: string, ids: string[]) => (calls.push(["giveCourse", scope, course, ids]), ids.length),
    updatePost: async (_tx: unknown, _sub: string, id: string, input: { imageUrl?: string | null }) => (calls.push(["updatePost", id, input]), input.imageUrl !== undefined ? "https://x.supabase.co/storage/v1/object/public/media/old.png" : null),
    removeCommunityImage: async (url: string | null) => void calls.push(["removeImage", url]),
    listBlockedMembers: async () => [{ contactId: "c1", name: "Asha Rao", email: "asha@x.test", blockedAt: new Date("2026-12-13T05:00:00Z"), blockedBy: "Owner" }],
  };
});

vi.mock("@/lib/portal-link", () => ({
  emailPortalLink: async (_as: unknown, sub: string, email: string, target: unknown, opts: unknown) => (calls.push(["portalLink", sub, email, target, opts]), { status: "sent", reason: null, message: "sent" }),
}));

const { communityTools } = await import("../src/lib/mcp/tools-community");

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
  communityTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP community tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("lists posts with poll results, scheduled posts on the account's clock and channels", async () => {
    const out = (await setup()("list_community_posts")({ community_id: COM })) as { posts: { poll: unknown }[]; scheduled: { publishAt: string }[]; channels: unknown[] };
    expect(out.posts[0]!.poll).toEqual({ answers: ["A", "B"], votes: [3, 1], closed: false });
    expect(out.scheduled[0]!.publishAt).toBe("2026-12-20T10:00");
    expect(out.channels).toEqual([{ id: CH, name: "Announcements", teamOnly: true }]);
    expect(calls.at(-1)).toEqual(["listPosts", { sort: undefined, offset: undefined, limit: 101 }]);
    expect(out).toMatchObject({ sort: "new", offset: 0, hasMore: false });
    // Sort and older pages (docs/COMMUNITY.md "Sorting and older posts").
    expect(await setup()("list_community_posts")({ community_id: COM, sort: "top", offset: 100 })).toMatchObject({ sort: "top", offset: 100 });
    expect(calls.at(-1)).toEqual(["listPosts", { sort: "top", offset: 100, limit: 101 }]);
    await expect(setup()("list_community_posts")({ community_id: CH })).rejects.toThrow(/No community/);
    await expect(setup(["contacts"])("list_community_posts")({ community_id: COM })).rejects.toThrow(/isn't turned on/);
  });

  it("posts now or later, picking the channel by name", async () => {
    await setup()("create_community_post")({ community_id: COM, channel: "announcements", body: "Welcome!", poll_answers: ["Yes", "No"] });
    expect(calls[0]).toEqual(["post", COM, { channelId: CH, title: "", body: "Welcome!", imageUrl: null, pollOptions: "Yes\nNo", postAs: null }]);
    expect(await setup()("create_community_post")({ community_id: COM, channel: CH, body: "Soon", publish_at: "2026-12-20T10:00" })).toMatchObject({ scheduledId: "sched" });
    expect(calls[1]).toEqual(["schedule", COM, expect.objectContaining({ channelId: CH, publishAt: "2026-12-20T10:00" })]);
    // Post as another team member, now or later.
    await setup()("create_community_post")({ community_id: COM, channel: CH, body: "From Sam", post_as_user_id: "55555555-2222-4333-8444-555555555555" });
    expect(calls[2]).toEqual(["post", COM, expect.objectContaining({ postAs: "55555555-2222-4333-8444-555555555555" })]);
    await setup()("create_community_post")({ community_id: COM, channel: CH, body: "Later from Sam", publish_at: "2026-12-20T10:00", post_as_user_id: "55555555-2222-4333-8444-555555555555" });
    expect(calls[3]).toEqual(["schedule", COM, expect.objectContaining({ postAs: "55555555-2222-4333-8444-555555555555" })]);
    await expect(setup()("create_community_post")({ community_id: COM, channel: "Wins", body: "x" })).rejects.toThrow(/No channel "Wins".*Announcements/);
  });

  it("lists and saves events on the account's clock", async () => {
    const out = (await setup()("list_community_events")({ community_id: COM, when: "upcoming" })) as { events: { startsAt: string }[] };
    expect(out.events[0]!.startsAt).toBe("2026-12-21T19:00");
    await setup()("save_community_event")({ community_id: COM, title: "Live Q&A", starts_at: "2026-12-21T19:00", duration_minutes: 60, reminders: ["1d", "1h"] });
    expect(calls[0]).toEqual(["event", COM, { id: undefined, title: "Live Q&A", description: "", startsAt: "2026-12-21T19:00", durationMinutes: 60, location: "", reminders: ["1d", "1h"], origin: "https://crm.example.test" }]);
    await setup()("delete_community_event")({ event_id: EVT });
    expect(calls[1]).toEqual(["deleteEvent", EVT]);
  });

  it("repeats events (docs/COMMUNITY.md \"Repeating events\")", async () => {
    const out = (await setup()("list_community_events")({ community_id: COM, when: "upcoming" })) as { events: Record<string, unknown>[] };
    expect(out.events[0]).toMatchObject({ startsAt: "2026-12-21T19:00", nextStartsAt: "2026-12-28T19:00", repeat: "weekly", repeatsLabel: "Every week on Monday", repeatUntil: null, skippedDates: ["2027-01-04"] });
    const base = { community_id: COM, title: "Weekly call", starts_at: "2026-12-21T19:00", duration_minutes: 60 };
    await setup()("save_community_event")({ ...base, repeat: "weekly", repeat_until: "2027-03-29", skipped_dates: ["2027-01-04"] });
    expect(calls[0]).toEqual(["event", COM, expect.objectContaining({ repeat: "weekly", repeatUntil: "2027-03-29", skippedDates: ["2027-01-04"] })]);
    await setup()("save_community_event")({ ...base, repeat: "none" });
    expect(calls[1]).toEqual(["event", COM, expect.objectContaining({ repeat: "", repeatUntil: "" })]);
    // Left out: how it repeats is kept.
    await setup()("save_community_event")(base);
    expect(calls[2]![2]).not.toHaveProperty("repeat");
    expect(calls[2]![2]).not.toHaveProperty("skippedDates");
  });

  it("lists waiting posts and join requests, and decides them", async () => {
    const out = (await setup()("list_community_waiting")({ community_id: COM })) as { posts: { channel: string }[]; joinRequests: { answers: unknown }[] };
    expect(out.posts[0]!.channel).toBe("Announcements");
    expect(out.joinRequests[0]!.answers).toEqual([{ question: "Why?", answer: "To learn" }, { question: "Where?", answer: "" }]);
    expect(await setup()("decide_community_post")({ community_id: COM, pending_id: "w1", decision: "approve" })).toEqual({ postId: "post-1" });
    await setup()("decide_community_post")({ community_id: COM, pending_id: "w1", decision: "decline" });
    await expect(setup()("decide_community_post")({ community_id: COM, pending_id: "w2", decision: "decline" })).rejects.toThrow(/has a picture/);
    await expect(setup()("decide_community_post")({ community_id: COM, pending_id: "gone", decision: "decline" })).rejects.toThrow(/isn't waiting/);
    await setup()("decide_join_request")({ request_id: "r1", decision: "approve" });
    await setup()("decide_join_request")({ request_id: "r1", decision: "decline" });
    expect(calls).toEqual([["approvePost", "w1"], ["declinePost", "w1"], ["approveJoin", "r1"], ["declineJoin", "r1"]]);
    calls.length = 0;
    expect(await setup()("decide_join_request")({ request_id: "r2", decision: "approve" })).toMatchObject({ ok: true, decision: "approve", invite: { status: "sent" } });
    expect(calls).toEqual([["approveJoin", "r2"], ["portalLink", SUB, "new@x.test", { communityId: "general-1" }, { invite: true, origin: "https://crm.example.test" }]]);
  });

  it("lists, adds and removes members", async () => {
    const out = (await setup()("list_community_members")({ community_id: COM, query: "asha" })) as { members: { id: string }[]; url: string };
    expect(out.members.map((m) => m.id)).toEqual(["m1"]);
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/learning/community/${COM}?tab=members`);
    expect(((await setup()("list_community_members")({ community_id: COM, status: "removed" })) as { members: { id: string }[] }).members.map((m) => m.id)).toEqual(["m2"]);
    await setup()("add_community_member")({ community_id: COM, email: "new@x.test", name: "New Person" });
    await setup()("set_community_member_status")({ member_id: "m1", status: "removed" });
    expect(calls).toEqual([["addMember", COM, { email: "new@x.test", name: "New Person" }], ["memberStatus", "m1", "removed"]]);
  });

  it("removes a member from everything, blocks and unblocks", async () => {
    const out = (await setup()("remove_member")({ contact_id: "c1", block: true })) as { courses: number; blocked: boolean; message: string };
    expect(out).toMatchObject({ ok: true, courses: 2, communities: 1, blocked: true });
    expect(out.message).toBe("Removed from 2 courses and 1 community. Blocked from rejoining. Nothing was refunded.");
    expect(await setup()("unblock_member")({ contact_id: "c1" })).toEqual({ ok: true, unblocked: true });
    expect(((await setup()("list_blocked_members")({})) as { blocked: { contactId: string }[] }).blocked.map((b) => b.contactId)).toEqual(["c1"]);
    expect(calls).toEqual([["removeMember", "c1", { block: true }], ["unblock", "c1"]]);
  });

  it("emails the new member an invite to the portal, and a fresh sign-in link later", async () => {
    const out = (await setup()("add_community_member")({ community_id: COM, email: "new@x.test", send_invite: true })) as { invite: { status: string }; portalUrl: string };
    expect(out.invite.status).toBe("sent");
    expect(out.portalUrl).toBe(`https://crm.example.test/learn/${SUB}`);
    expect(await setup()("send_portal_link")({ email: "new@x.test", community_id: COM })).toMatchObject({ status: "sent" });
    await expect(setup()("send_portal_link")({ email: "new@x.test" })).rejects.toThrow(/either course_id or community_id/);
    expect(calls).toEqual([
      ["addMember", COM, { email: "new@x.test", name: undefined }],
      ["portalLink", SUB, "new@x.test", { communityId: COM }, { invite: true, origin: "https://crm.example.test" }],
      ["portalLink", SUB, "new@x.test", { communityId: COM }, { invite: false, origin: "https://crm.example.test" }],
    ]);
  });

  it("reads a post with comments, comments as the team (with the reply email) and deletes a comment", async () => {
    expect(await setup()("get_community_post")({ post_id: "p" })).toMatchObject({ post: { followers: 3 }, comments: [{ id: "k1" }], url: `https://crm.example.test/s/${SUB}/learning/community/${COM}/p/p` });
    await expect(setup()("get_community_post")({ post_id: "gone" })).rejects.toThrow(/No post/);
    expect(await setup()("comment_on_community_post")({ post_id: "p", text: "Welcome!" })).toEqual({ id: "k2" });
    await setup()("delete_community_comment")({ comment_id: "k1" });
    // Post as someone else on the team (owners and admins; the database checks it again).
    await setup()("comment_on_community_post")({ post_id: "p", text: "Hi all", post_as_user_id: "u2" });
    expect(calls).toEqual([["comment", "p", "Welcome!"], ["notice", "k2", "https://crm.example.test"], ["deleteComment", "k1"], ["comment", "p", "Hi all", "u2"], ["notice", "k2", "https://crm.example.test"]]);
  });
  it("moves a scheduled post, posts one now, and removes a post's image (and its file only when there was one)", async () => {
    expect(await setup()("reschedule_community_post")({ scheduled_id: "s", publish_at: "2026-12-22T10:00" })).toEqual({ scheduledId: "s", publishAt: "2026-12-22T04:30:00.000Z" });
    expect(await setup()("post_scheduled_community_post_now")({ scheduled_id: "s" })).toEqual({ id: "post-9" });
    expect(await setup()("remove_community_post_image")({ post_id: "p" })).toEqual({ removed: true });
    expect(await setup()("remove_community_post_image")({ post_id: "q" })).toEqual({ removed: false });
    expect(calls).toEqual([
      ["reschedule", "s", "2026-12-22T10:00"],
      ["postNow", "s"],
      ["removePostImage", "p"],
      ["removeImage", `https://x.supabase.co/storage/v1/object/public/media/${SUB}/community/a.webp`],
      ["removePostImage", "q"],
    ]);
  });

  it("emails a post to members, and adds contacts to a group or gives them a course", async () => {
    expect(await setup()("email_community_post")({ post_id: "p" })).toEqual({ recipients: 12, url: `https://crm.example.test/s/${SUB}/broadcasts` });
    expect(await setup()("add_contacts_to_group")({ community_id: COM, contact_ids: ["c1", "c2"] })).toEqual({ added: 2 });
    expect(await setup(["community", "courses"])("give_course_to_contacts")({ course_id: "k", contact_ids: ["c1"] })).toEqual({ given: 1 });
    await expect(setup(["community"])("give_course_to_contacts")({ course_id: "k", contact_ids: ["c1"] })).rejects.toThrow(/Courses/);
    expect(calls).toEqual([
      ["announce", "p", "https://crm.example.test"],
      ["toGroup", { agencyId: "a", subAccountId: SUB }, COM, ["c1", "c2"]],
      ["giveCourse", { agencyId: "a", subAccountId: SUB }, "k", ["c1"]],
    ]);
  });

  it("edits a post: text, image and channel by name, removing a replaced image", async () => {
    await setup()("update_community_post")({ post_id: "p", body: "Updated", channel: "announcements" });
    expect(calls[0]).toEqual(["updatePost", "p", { title: undefined, body: "Updated", imageUrl: undefined, channelId: CH }]);
    expect(calls[1]).toEqual(["removeImage", null]);
    calls.length = 0;
    const out = (await setup()("update_community_post")({ post_id: "p", image_url: "" })) as { post: { id: string; communityId: string }; url: string };
    expect(calls[1]).toEqual(["removeImage", "https://x.supabase.co/storage/v1/object/public/media/old.png"]);
    expect(out.post).toMatchObject({ id: "p", communityId: COM });
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/learning/community/${COM}`);
    await expect(setup()("update_community_post")({ post_id: "p", channel: "Nope" })).rejects.toThrow(/No channel "Nope"/);
    await expect(setup()("update_community_post")({ post_id: "x", body: "Hi" })).rejects.toThrow(/No post/);
  });
});
