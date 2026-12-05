import { agencyMembers, mediaAssets, membershipOverrides, memberships, roles, socialAccounts, socialPosts, socialPostTargets, subAccountMembers, teamNotifications, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSocialPost,
  createSubAccount,
  decideSocialPost,
  decryptSecret,
  deleteSocialPost,
  exchangeSocialCode,
  getSocialPost,
  handleMetaDataDeletion,
  handleMetaDeauthorize,
  listSocialAccounts,
  listSocialPosts,
  parseMetaSignedRequest,
  publishSocialPostNow,
  removeSocialAccount,
  rescheduleSocialPost,
  retrySocialPost,
  runSocialPublishing,
  saveSocialAccounts,
  saveSocialSettings,
  signDeletionCode,
  signedRequestFromBody,
  signSocialState,
  socialAuthorizeUrl,
  socialMetaApp,
  socialMetaAppSecret,
  socialPostKind,
  socialPostProblems,
  updateSocialPost,
  verifyDeletionCode,
  verifySocialState,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
const u = {} as Record<"owner" | "staff" | "writer" | "client" | "reviewer" | "other", string>;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let fbPage: string; // Smile Dental's Facebook Page
let fbPage2: string;
let igAccount: string; // its Instagram
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = (userId: string) => ({ agencyId, subAccountId, userId });
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);
const path = (name: string) => `${subAccountId}/social/${name}-0000-0000-0000-000000000000.${name.endsWith("v") ? "mp4" : "jpg"}`;
const APP = { appId: "1234567890", appSecret: "test-secret" };

// ── A fake Graph API: handlers by "METHOD path" (the part after /v21.0/); every call is recorded ─────────────────
type Call = { method: string; path: string; params: Record<string, string>; headers: Record<string, string> };
let calls: Call[] = [];
type Handler = (c: Call) => { status?: number; body: unknown };
function graph(handlers: Record<string, Handler | unknown>) {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const params = Object.fromEntries(method === "GET" ? url.searchParams : new URLSearchParams(String(init?.body ?? "")));
    const p = url.host === "rupload.facebook.com" ? `rupload ${url.pathname.split("/").pop()}` : url.pathname.replace(/^\/v[\d.]+\//, "");
    const c: Call = { method, path: p, params, headers: Object.fromEntries(new Headers(init?.headers ?? {})) };
    calls.push(c);
    const h = handlers[`${method} ${p}`] ?? handlers[`${method} *`];
    if (h === undefined) return Response.json({ error: { message: `no handler for ${method} ${p}`, code: 100 } }, { status: 400 });
    const r = typeof h === "function" ? (h as Handler)(c) : h && typeof h === "object" && "status" in h && "body" in h ? (h as { status: number; body: unknown }) : { body: h };
    return Response.json(r.body, { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
}
const decrypt = (s: string) => decryptSecret(s);
const publish = (handlers: Record<string, Handler | unknown>, opts: { postId?: string } = {}) =>
  runSocialPublishing(run, { fetch: graph(handlers), appSecret: APP.appSecret, decrypt, ...opts });
const notes = (userId: string, kind?: string) =>
  t.admin.select().from(teamNotifications).where(and(eq(teamNotifications.userId, userId), kind ? eq(teamNotifications.kind, kind) : sql`true`));
const targetOf = async (postId: string, accountId: string) =>
  (await t.admin.select().from(socialPostTargets).where(and(eq(socialPostTargets.postId, postId), eq(socialPostTargets.accountId, accountId))))[0]!;
const postRow = async (id: string) => (await t.admin.select().from(socialPosts).where(eq(socialPosts.id, id)))[0]!;
/** Makes a waiting / retrying target due now (instead of waiting in the test). */
const dueNow = (postId: string) => t.admin.update(socialPostTargets).set({ nextAttemptAt: sql`now() - interval '1 second'` }).where(eq(socialPostTargets.postId, postId));
const soon = () => new Date(Date.now() + 3600_000).toISOString();

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "writer", "client", "reviewer", "other"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values([
    { agencyId, subAccountId, userId: u.writer, role: "user", modules: ["social"] },
    { agencyId, subAccountId, userId: u.client, role: "admin" },
    { agencyId, subAccountId, userId: u.reviewer, role: "user", modules: [] },
    { agencyId, subAccountId: otherSub, userId: u.other, role: "admin" },
  ]);
  // The writer writes and schedules but can't approve; the reviewer only approves (Client reviewer role).
  const [writerMembership] = await t.admin.select().from(memberships).where(and(eq(memberships.userId, u.writer), eq(memberships.subAccountId, subAccountId)));
  await t.admin.insert(membershipOverrides).values({ membershipId: writerMembership!.id, permissionKey: "social.approve", effect: "deny" }).onConflictDoUpdate({ target: [membershipOverrides.membershipId, membershipOverrides.permissionKey], set: { effect: "deny" } });
  const [reviewerRole] = await t.admin.select().from(roles).where(eq(roles.key, "client_reviewer"));
  await t.admin.update(memberships).set({ roleId: reviewerRole!.id }).where(and(eq(memberships.userId, u.reviewer), eq(memberships.subAccountId, subAccountId)));
  // Media in the library.
  await t.admin.insert(mediaAssets).values(
    ["img1", "img2", "img3", "clipv"].map((n) => ({ agencyId, subAccountId, folder: "social", name: n, path: path(n), mime: n.endsWith("v") ? "video/mp4" : "image/jpeg", sizeBytes: 1000 })),
  );
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://proj.supabase.test";
});

afterAll(async () => {
  await t?.cleanup();
});

describe("connecting Facebook Pages and Instagram", () => {
  it("signs the OAuth state, builds the login link from the env app, and saves Pages with their Instagram accounts", async () => {
    expect(socialMetaApp({})).toBeNull();
    expect(socialMetaApp({ META_APP_ID: "1", META_APP_SECRET: "2" })).toEqual({ appId: "1", appSecret: "2" });
    expect(socialMetaApp({ SOCIAL_META_APP_ID: "9", SOCIAL_META_APP_SECRET: "8", META_APP_ID: "1", META_APP_SECRET: "2" })).toEqual({ appId: "9", appSecret: "8" });
    const url = new URL(socialAuthorizeUrl("https://app.test/api/social/meta/callback", "st", APP));
    expect(url.searchParams.get("client_id")).toBe(APP.appId);
    expect(url.searchParams.get("scope")).toContain("instagram_content_publish");
    expect(url.searchParams.get("scope")).toContain("pages_manage_posts");

    const state = signSocialState({ subAccountId, userId: u.owner });
    expect(verifySocialState(state)).toMatchObject({ subAccountId, userId: u.owner });
    expect(verifySocialState(state.replace(/.$/, (c) => (c === "A" ? "B" : "A")))).toBeNull();
    expect(verifySocialState(state, Date.now() + 11 * 60_000)).toBeNull();

    calls = [];
    const pages = await exchangeSocialCode("the-code", "https://app.test/api/social/meta/callback", {
      app: APP,
      fetch: graph({
        "GET oauth/access_token": (c: Call) => ({ body: { access_token: c.params.grant_type === "fb_exchange_token" ? "long-user-token" : "short-user-token" } }),
        "GET me": { id: "10203040" },
        "GET me/accounts": {
          data: [
            { id: "111", name: "Smile Dental", access_token: "page-token-111", picture: { data: { url: "https://cdn.fb.test/p.jpg" } }, instagram_business_account: { id: "1781", username: "smiledental", profile_picture_url: "https://cdn.fb.test/ig.jpg" } },
            { id: "222", name: "Smile Kids", access_token: "page-token-222" },
            { id: "not-a-number", name: "Bad", access_token: "x" },
          ],
        },
      }),
    });
    expect(calls.map((c) => c.path)).toEqual(["oauth/access_token", "oauth/access_token", "me", "me/accounts"]);
    expect(calls[3]!.params.access_token).toBe("long-user-token");
    expect(calls[3]!.params.appsecret_proof).toMatch(/^[0-9a-f]{64}$/);
    expect(pages.map((p) => [p.pageId, p.instagram?.id ?? null, p.metaUserId])).toEqual([["111", "1781", "10203040"], ["222", null, "10203040"]]);

    // Only people with social.manage connect accounts.
    expect(await errorOf(as(u.writer, (tx) => saveSocialAccounts(tx, scope(u.writer), pages)))).toMatch(/row-level security|permission/i);
    const saved = await as(u.owner, (tx) => saveSocialAccounts(tx, scope(u.owner), pages));
    expect(saved).toEqual({ facebook: 2, instagram: 1, withoutInstagram: ["Smile Kids"] });
    // Reconnecting refreshes, it doesn't duplicate.
    await as(u.owner, (tx) => saveSocialAccounts(tx, scope(u.owner), pages));
    const list = await as(u.writer, (tx) => listSocialAccounts(tx, subAccountId));
    expect(list.map((a) => [a.platform, a.externalId, a.pageId, a.name])).toEqual([
      ["facebook", "111", "111", "Smile Dental"],
      ["facebook", "222", "222", "Smile Kids"],
      ["instagram", "1781", "111", "smiledental".replace(/^/, "@")],
    ]);
    expect(Object.keys(list[0]!)).not.toContain("encryptedToken");
    fbPage = list[0]!.id;
    fbPage2 = list[1]!.id;
    igAccount = list[2]!.id;
    // Tokens are stored encrypted.
    const [raw] = await t.admin.select().from(socialAccounts).where(eq(socialAccounts.id, fbPage));
    expect(raw!.encryptedToken).not.toContain("page-token-111");
    expect(decryptSecret(raw!.encryptedToken)).toBe("page-token-111");
    // The Facebook user who connected it is kept for Meta's data deletion callback, but people can't read it.
    expect(raw!.metaUserId).toBe("10203040");
    expect(await errorOf(as(u.owner, (tx) => tx.select({ m: socialAccounts.metaUserId }).from(socialAccounts)))).toMatch(/permission/i);
    // Other accounts see none of it.
    expect(await as(u.other, (tx) => listSocialAccounts(tx, subAccountId))).toEqual([]);
  });
});

describe("the composer's checks", () => {
  it("knows what each platform takes", () => {
    const img = { path: "x", mime: "image/jpeg" };
    const vid = { path: "y", mime: "video/mp4" };
    expect(socialPostKind([], "post")).toBe("text");
    expect(socialPostKind([img, img], "post")).toBe("carousel");
    expect(socialPostKind([vid], "reel")).toBe("reel");
    expect(socialPostProblems({ body: "Hi", media: [], format: "post", targets: [] })).toContain("Pick at least one Facebook Page or Instagram account.");
    expect(socialPostProblems({ body: "Hi", media: [], format: "post", targets: [{ platform: "facebook" }] })).toEqual([]);
    expect(socialPostProblems({ body: "Hi", media: [], format: "post", targets: [{ platform: "instagram" }] })).toContain("Instagram needs at least one image or video.");
    expect(socialPostProblems({ body: "", media: [img, vid], format: "reel", targets: [{ platform: "facebook" }] })).toContain("A Reel is one video and nothing else.");
    expect(socialPostProblems({ body: "x".repeat(2300), media: [img], format: "post", targets: [{ platform: "instagram" }] }).join(" ")).toMatch(/2200/);
    expect(socialPostProblems({ body: Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(" "), media: [img], format: "post", targets: [{ platform: "instagram" }] }).join(" ")).toMatch(/30 hashtags/);
    expect(socialPostProblems({ body: "", media: [{ path: "z", mime: "image/gif" }], format: "post", targets: [{ platform: "instagram" }] }).join(" ")).toMatch(/no GIF/);
    // Per-platform text: Instagram's own caption is what's checked.
    expect(socialPostProblems({ body: "x".repeat(2300), media: [img], format: "post", targets: [{ platform: "instagram", body: "Short caption" }] })).toEqual([]);
  });

  it("saves drafts with problems but won't schedule them; files must be in this account's library", async () => {
    const draft = await as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), { body: "Idea", accountIds: [igAccount] }, "draft"));
    expect((await postRow(draft!)).status).toBe("draft");
    expect(await errorOf(as(u.writer, (tx) => updateSocialPost(tx, scope(u.writer), draft!, { body: "Idea", accountIds: [igAccount], scheduledAt: soon() }, "schedule")))).toMatch(/Instagram needs/);
    expect(await errorOf(as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), { media: [{ path: `${otherSub}/social/x-0000-0000-0000-000000000000.jpg` }], accountIds: [fbPage] }, "draft")))).toMatch(/media library/);
    expect(await errorOf(as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), { body: "Hi", accountIds: [fbPage], scheduledAt: new Date(Date.now() - 3600_000).toISOString() }, "schedule")))).toMatch(/passed/);
    // Someone else's account can't be targeted.
    expect(await errorOf(as(u.other, (tx) => createSocialPost(tx, { agencyId, subAccountId: otherSub, userId: u.other }, { body: "Hi", accountIds: [fbPage] }, "schedule")))).toMatch(/isn't connected/);
    await as(u.writer, (tx) => deleteSocialPost(tx, subAccountId, draft!));
  });
});

describe("client approval", () => {
  let postId: string;
  it("with approval required, writers send posts for approval; the client approves or asks for changes; the agency can override", async () => {
    await as(u.owner, (tx) => saveSocialSettings(tx, { agencyId, subAccountId }, { requireApproval: true }));
    const input = { body: "Book your free check-up this week!", media: [{ path: path("img1") }], accountIds: [fbPage, igAccount], scheduledAt: soon() };
    expect(await errorOf(as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), input, "schedule")))).toMatch(/needs approval/);
    postId = (await as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), input, "approval")))!;
    expect(await postRow(postId)).toMatchObject({ status: "pending_approval", approvalStatus: "pending" });
    // The client's approvers are told (the client admin and the reviewer), not the writer or the agency.
    expect((await notes(u.client, "social_approval_requested")).length).toBe(1);
    expect((await notes(u.reviewer, "social_approval_requested"))[0]!.link).toBe(`/s/${subAccountId}/social/${postId}`);
    expect((await notes(u.writer)).length).toBe(0);
    expect((await notes(u.owner)).length).toBe(0);

    // Reviewers decide but don't edit; writers can't approve their own post.
    expect(await errorOf(as(u.reviewer, (tx) => updateSocialPost(tx, scope(u.reviewer), postId, { ...input, body: "Changed" }, "approval")))).toMatch(/not change it|permission/);
    expect(await errorOf(as(u.writer, (tx) => decideSocialPost(tx, subAccountId, postId, "approve")))).toMatch(/approval|permission/i);
    expect(await errorOf(as(u.reviewer, (tx) => decideSocialPost(tx, subAccountId, postId, "reject")))).toMatch(/what should change/);
    await as(u.reviewer, (tx) => decideSocialPost(tx, subAccountId, postId, "reject", "Mention the 20% offer"));
    expect(await postRow(postId)).toMatchObject({ status: "draft", approvalStatus: "rejected", approvalNote: "Mention the 20% offer", approvedBy: u.reviewer });
    expect((await notes(u.writer, "social_approval_decided"))[0]!.body).toContain("Mention the 20% offer");

    await as(u.writer, (tx) => updateSocialPost(tx, scope(u.writer), postId, { ...input, body: "Book your free check-up: 20% off this week!" }, "approval"));
    expect(await postRow(postId)).toMatchObject({ status: "pending_approval", approvalStatus: "pending", approvalNote: null });
    await as(u.client, (tx) => decideSocialPost(tx, subAccountId, postId, "approve"));
    expect(await postRow(postId)).toMatchObject({ status: "scheduled", approvalStatus: "approved", approvedBy: u.client });
    expect((await notes(u.writer, "social_approval_decided")).length).toBe(2);

    // Changing an approved post drops the approval: the writer must send it again.
    expect(await errorOf(as(u.writer, (tx) => updateSocialPost(tx, scope(u.writer), postId, { ...input, body: "Sneaky edit" }, "schedule")))).toMatch(/needs approval/);
    // Moving it on the calendar keeps the approval.
    await as(u.writer, (tx) => rescheduleSocialPost(tx, subAccountId, postId, new Date(Date.now() + 7200_000).toISOString()));
    expect(await postRow(postId)).toMatchObject({ status: "scheduled", approvalStatus: "approved" });

    // Agency staff can schedule without the client: recorded as an override.
    const forced = (await as(u.staff, (tx) => createSocialPost(tx, scope(u.staff), { body: "Urgent: closed today", accountIds: [fbPage], scheduledAt: soon() }, "schedule")))!;
    expect(await postRow(forced)).toMatchObject({ status: "scheduled", approvalStatus: "overridden", approvedBy: u.staff });
    // People can't mark posts published themselves.
    expect(await errorOf(as(u.owner, (tx) => tx.update(socialPosts).set({ status: "posted" }).where(eq(socialPosts.id, forced))))).toMatch(/publisher/);
    await as(u.staff, (tx) => deleteSocialPost(tx, subAccountId, forced));
    await as(u.owner, (tx) => saveSocialSettings(tx, { agencyId, subAccountId }, { requireApproval: false }));
  });

  it("the calendar lists the account's posts with their accounts", async () => {
    const from = new Date(Date.now() - 86400_000);
    const to = new Date(Date.now() + 7 * 86400_000);
    const posts = await as(u.reviewer, (tx) => listSocialPosts(tx, subAccountId, { from, to }));
    expect(posts.map((p) => [p.id, p.status, p.targets.map((x) => x.platform)])).toEqual([[postId, "scheduled", ["facebook", "instagram"]]]);
    expect(await as(u.other, (tx) => listSocialPosts(tx, subAccountId, { from, to }))).toEqual([]);
    await t.admin.delete(socialPosts).where(eq(socialPosts.id, postId));
  });
});

describe("publishing", () => {
  it("publishes a Facebook carousel with a first comment, once, when it's due", async () => {
    const later = (await as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), { body: "Later", accountIds: [fbPage], scheduledAt: soon() }, "schedule")))!;
    const id = (await as(u.writer, (tx) =>
      createSocialPost(tx, scope(u.writer), { body: "Our new clinic", media: [{ path: path("img1") }, { path: path("img2") }], firstComment: "Book at smile.test", accountIds: [fbPage] }, "now"),
    ))!;
    calls = [];
    let photo = 0;
    const r = await publish({
      "POST 111/photos": () => ({ body: { id: `ph${++photo}` } }),
      "POST 111/feed": { id: "111_999" },
      "GET 111_999": { permalink_url: "https://www.facebook.com/111/posts/999" },
      "POST 111_999/comments": { id: "c1" },
    });
    expect(r).toMatchObject({ claimed: 1, posted: 1 });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST 111/photos", "POST 111/photos", "POST 111/feed", "GET 111_999", "POST 111_999/comments"]);
    expect(calls[0]!.params).toMatchObject({ published: "false", access_token: "page-token-111" });
    expect(calls[0]!.params.url).toBe(`https://proj.supabase.test/storage/v1/object/public/media/${path("img1")}`);
    expect(calls[0]!.params.appsecret_proof).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(calls[2]!.params.attached_media!)).toEqual([{ media_fbid: "ph1" }, { media_fbid: "ph2" }]);
    expect(await targetOf(id, fbPage)).toMatchObject({ status: "posted", externalId: "111_999", permalink: "https://www.facebook.com/111/posts/999", commentStatus: "posted" });
    expect(await postRow(id)).toMatchObject({ status: "posted" });
    expect((await postRow(id)).publishedAt).not.toBeNull();
    // Nothing else is due (the other post is in an hour); running again posts nothing twice.
    expect(await publish({})).toMatchObject({ claimed: 0 });
    // Published posts can't be changed or moved.
    expect(await errorOf(as(u.writer, (tx) => rescheduleSocialPost(tx, subAccountId, id, soon())))).toMatch(/can't be moved/);
    expect(await errorOf(as(u.writer, (tx) => tx.update(socialPosts).set({ body: "edit" }).where(eq(socialPosts.id, id))))).toMatch(/already posted/);
    await t.admin.delete(socialPosts).where(eq(socialPosts.id, later));
  });

  it("two runners never claim the same target", async () => {
    const id = (await as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), { body: "Once", accountIds: [fbPage, fbPage2] }, "now")))!;
    const a = await run((tx) => tx.execute(sql`select target_id from app.social_publish_claim(1, null)`));
    const b = await run((tx) => tx.execute(sql`select target_id from app.social_publish_claim(5, null)`));
    const c = await run((tx) => tx.execute(sql`select target_id from app.social_publish_claim(5, null)`));
    expect(a.length).toBe(1);
    expect(b.length).toBe(1);
    expect(b[0]!.target_id).not.toBe(a[0]!.target_id);
    expect(c.length).toBe(0);
    // A claim nobody finished is picked up again after its 10-minute lock.
    await t.admin.update(socialPostTargets).set({ lockedUntil: sql`now() - interval '1 second'` }).where(eq(socialPostTargets.postId, id));
    expect(await publish({ "POST 111/feed": { id: "111_1" }, "POST 222/feed": { id: "222_1" }, "GET *": {} })).toMatchObject({ claimed: 2, posted: 2 });
    expect(await postRow(id)).toMatchObject({ status: "posted" });
  });

  it("publishes an Instagram Reel in steps while Meta processes the video, and as a Facebook Reel", async () => {
    const id = (await as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), { body: "Behind the scenes", format: "reel", media: [{ path: path("clipv") }], accountIds: [igAccount, fbPage] }, "now")))!;
    let checks = 0;
    const handlers = {
      "GET 1781/content_publishing_limit": { data: [{ quota_usage: 3, config: { quota_total: 100 } }] },
      "POST 1781/media": { id: "cont1" },
      "GET cont1": () => ({ body: { status_code: ++checks < 2 ? "IN_PROGRESS" : "FINISHED" } }),
      "POST 1781/media_publish": { id: "ig_media_1" },
      "GET ig_media_1": { permalink: "https://www.instagram.com/reel/abc/" },
      "POST 111/video_reels": (c: Call) => ({ body: c.params.upload_phase === "start" ? { video_id: "vr1", upload_url: "https://rupload.facebook.com/video-upload/v21.0/vr1" } : { success: true } }),
      "POST rupload vr1": { success: true },
    };
    calls = [];
    expect(await publish(handlers)).toMatchObject({ claimed: 2, posted: 1, waiting: 1 });
    const create = calls.find((c) => c.path === "1781/media")!;
    expect(create.params).toMatchObject({ media_type: "REELS", caption: "Behind the scenes", share_to_feed: "true" });
    expect(create.params.video_url).toContain(path("clipv"));
    const upload = calls.find((c) => c.path === "rupload vr1")!;
    expect(upload.headers).toMatchObject({ authorization: "OAuth page-token-111", file_url: expect.stringContaining(path("clipv")) });
    expect(calls.find((c) => c.path === "111/video_reels" && c.params.upload_phase === "finish")!.params).toMatchObject({ video_id: "vr1", video_state: "PUBLISHED" });
    expect(await targetOf(id, fbPage)).toMatchObject({ status: "posted", externalId: "vr1", permalink: "https://www.facebook.com/reel/vr1" });
    const waiting = await targetOf(id, igAccount);
    expect(waiting).toMatchObject({ status: "pending", attempts: 0, state: { containerId: "cont1" } });
    expect(await postRow(id)).toMatchObject({ status: "publishing" });

    // Not due yet: nothing happens.
    expect(await publish(handlers)).toMatchObject({ claimed: 0 });
    await dueNow(id);
    expect(await publish(handlers)).toMatchObject({ claimed: 1, waiting: 1 }); // still processing
    await dueNow(id);
    calls = [];
    expect(await publish(handlers)).toMatchObject({ claimed: 1, posted: 1 });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET cont1", "POST 1781/media_publish", "GET ig_media_1"]); // the same container, not a new one
    expect(await targetOf(id, igAccount)).toMatchObject({ status: "posted", externalId: "ig_media_1", permalink: "https://www.instagram.com/reel/abc/", attempts: 0 });
    expect(await postRow(id)).toMatchObject({ status: "posted" });
  });

  it("waits when Instagram's 24-hour publishing limit is reached, then posts a carousel", async () => {
    const id = (await as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), { body: "Before and after", media: [{ path: path("img1") }, { path: path("img2") }, { path: path("img3") }], accountIds: [igAccount] }, "now")))!;
    calls = [];
    expect(await publish({ "GET 1781/content_publishing_limit": { data: [{ quota_usage: 100, config: { quota_total: 100 } }] } })).toMatchObject({ waiting: 1 });
    expect(calls.map((c) => c.path)).toEqual(["1781/content_publishing_limit"]); // nothing made
    const tg = await targetOf(id, igAccount);
    expect(tg).toMatchObject({ status: "pending", attempts: 0 });
    expect(tg.lastError).toMatch(/limit/);
    expect(tg.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 3500_000);
    await dueNow(id);
    let child = 0;
    calls = [];
    expect(
      await publish({
        "GET 1781/content_publishing_limit": { data: [{ quota_usage: 10, config: { quota_total: 100 } }] },
        "POST 1781/media": (c: Call) => ({ body: { id: c.params.media_type === "CAROUSEL" ? "car1" : `ch${++child}` } }),
        "GET car1": { status_code: "FINISHED" },
        "POST 1781/media_publish": { id: "ig_media_2" },
        "GET ig_media_2": { permalink: "https://www.instagram.com/p/xyz/" },
      }),
    ).toMatchObject({ posted: 1 });
    const parent = calls.find((c) => c.params.media_type === "CAROUSEL")!;
    expect(parent.params).toMatchObject({ children: "ch1,ch2,ch3", caption: "Before and after" });
    expect(calls.filter((c) => c.params.is_carousel_item === "true").length).toBe(3);
    expect(await postRow(id)).toMatchObject({ status: "posted" });
  });

  it("retries passing failures, then fails and alerts the post's owner; Retry puts it back in the queue", async () => {
    const id = (await as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), { body: "Flaky", accountIds: [fbPage] }, "now")))!;
    const broken = { "POST 111/feed": { status: 500, body: { error: { message: "An unexpected error has occurred.", code: 2, is_transient: true } } } };
    expect(await publish(broken)).toMatchObject({ retrying: 1 });
    let tg = await targetOf(id, fbPage);
    expect(tg).toMatchObject({ status: "pending", attempts: 1, lastError: "An unexpected error has occurred." });
    expect(tg.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 50_000);
    for (const n of [2, 3]) {
      await dueNow(id);
      expect(await publish(broken)).toMatchObject({ retrying: 1 });
      expect((await targetOf(id, fbPage)).attempts).toBe(n);
    }
    expect((await notes(u.writer, "social_post_failed")).length).toBe(0);
    await dueNow(id);
    expect(await publish(broken)).toMatchObject({ failed: 1 });
    expect(await targetOf(id, fbPage)).toMatchObject({ status: "failed", attempts: 4 });
    expect(await postRow(id)).toMatchObject({ status: "failed" });
    const [alert] = await notes(u.writer, "social_post_failed");
    expect(alert).toMatchObject({ title: "A social post failed to publish", link: `/s/${subAccountId}/social/${id}` });
    expect(alert!.body).toContain("unexpected error");

    // Retry: queued again now, and it goes out.
    expect(await errorOf(as(u.reviewer, (tx) => retrySocialPost(tx, subAccountId, id)))).toBeTruthy();
    await as(u.writer, (tx) => retrySocialPost(tx, subAccountId, id));
    expect(await targetOf(id, fbPage)).toMatchObject({ status: "pending", attempts: 0, lastError: null });
    expect(await publish({ "POST 111/feed": { id: "111_5" }, "GET 111_5": {} })).toMatchObject({ posted: 1 });
    expect(await postRow(id)).toMatchObject({ status: "posted" });
  });

  it("a broken token fails at once and marks the account; one account failing makes the post partly posted", async () => {
    const id = (await as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), { body: "Hello", media: [{ path: path("img1") }], firstComment: "Link in bio", accountIds: [fbPage, igAccount] }, "now")))!;
    expect(
      await publish({
        "POST 111/photos": { id: "ph9", post_id: "111_9" },
        "GET 111_9": { permalink_url: "https://www.facebook.com/111/posts/9" },
        "POST 111_9/comments": { status: 400, body: { error: { message: "Comments are off", code: 100 } } },
        "GET 1781/content_publishing_limit": { status: 400, body: { error: { message: "Error validating access token: Session has expired", code: 190 } } },
        "POST 1781/media": { status: 400, body: { error: { message: "Error validating access token: Session has expired", code: 190 } } },
      }),
    ).toMatchObject({ posted: 1, failed: 1 });
    // The first comment failing doesn't fail the Facebook post.
    expect(await targetOf(id, fbPage)).toMatchObject({ status: "posted", commentStatus: "failed" });
    expect(await targetOf(id, igAccount)).toMatchObject({ status: "failed", attempts: 1 });
    expect(await postRow(id)).toMatchObject({ status: "partial" });
    const [acct] = await t.admin.select().from(socialAccounts).where(eq(socialAccounts.id, igAccount));
    expect(acct).toMatchObject({ status: "error" });
    expect(acct!.lastError).toMatch(/Reconnect/);
    expect((await notes(u.writer, "social_post_failed")).map((n) => n.title)).toContain("A social post went out on only some accounts");
    // A later success clears the account's error.
    await as(u.writer, (tx) => retrySocialPost(tx, subAccountId, id));
    expect(
      await publish({
        "GET 1781/content_publishing_limit": { data: [] },
        "POST 1781/media": { id: "cont9" },
        "GET cont9": { status_code: "FINISHED" },
        "POST 1781/media_publish": { id: "ig9" },
        "GET ig9": {},
        "POST ig9/comments": { id: "c9" },
      }),
    ).toMatchObject({ posted: 1 });
    expect(await postRow(id)).toMatchObject({ status: "posted" }); // every account has it now
    const [fixed] = await t.admin.select().from(socialAccounts).where(eq(socialAccounts.id, igAccount));
    expect(fixed).toMatchObject({ status: "connected", lastError: null });
  });

  it("Post now publishes just that post; removing an account removes its queued posts", async () => {
    const other = (await as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), { body: "Due too", accountIds: [fbPage2] }, "now")))!;
    const id = (await as(u.writer, (tx) => createSocialPost(tx, scope(u.writer), { body: "Right now", accountIds: [fbPage] }, "now")))!;
    expect(await publishSocialPostNow(run, id, { fetch: graph({ "POST 111/feed": { id: "111_7" }, "GET 111_7": {} }), appSecret: null })).toMatchObject({ claimed: 1, posted: 1 });
    expect(await postRow(other)).toMatchObject({ status: "scheduled" });
    expect(await errorOf(as(u.writer, (tx) => removeSocialAccount(tx, subAccountId, fbPage2)))).toMatch(/can't remove/);
    await as(u.owner, (tx) => removeSocialAccount(tx, subAccountId, fbPage2));
    expect((await as(u.owner, (tx) => getSocialPost(tx, subAccountId, other)))!.targets).toEqual([]);
  });
});

describe("Meta data deletion and deauthorize callbacks", () => {
  const SECRET = "meta-app-secret";
  const signed = (payload: object, secret = SECRET) => {
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${createHmac("sha256", secret).update(body).digest("base64url")}.${body}`;
  };

  it("checks Meta's signed_request", () => {
    expect(socialMetaAppSecret({})).toBeNull();
    expect(socialMetaAppSecret({ META_APP_SECRET: "a" })).toBe("a");
    expect(socialMetaAppSecret({ SOCIAL_META_APP_SECRET: "b", META_APP_SECRET: "a" })).toBe("b");
    const good = signed({ algorithm: "HMAC-SHA256", user_id: "10203040", issued_at: 1796000000 });
    expect(parseMetaSignedRequest(good, SECRET)).toEqual({ userId: "10203040", issuedAt: 1796000000 });
    expect(parseMetaSignedRequest(signed({ algorithm: "HMAC-SHA256", user_id: 55 }), SECRET)).toMatchObject({ userId: "55" });
    expect(parseMetaSignedRequest(good, "another-secret")).toBeNull();
    expect(parseMetaSignedRequest(good.split(".")[0] + "." + Buffer.from('{"algorithm":"HMAC-SHA256","user_id":"999"}').toString("base64url"), SECRET)).toBeNull();
    expect(parseMetaSignedRequest(signed({ algorithm: "none", user_id: "1" }), SECRET)).toBeNull();
    expect(parseMetaSignedRequest(signed({ algorithm: "HMAC-SHA256", user_id: "abc" }), SECRET)).toBeNull();
    expect(parseMetaSignedRequest(signed({ algorithm: "HMAC-SHA256", user_id: "1" }), null)).toBeNull();
    expect(parseMetaSignedRequest("nonsense", SECRET)).toBeNull();
    expect(parseMetaSignedRequest(null, SECRET)).toBeNull();
    expect(signedRequestFromBody(`signed_request=${encodeURIComponent(good)}`, "application/x-www-form-urlencoded")).toBe(good);
    expect(signedRequestFromBody(JSON.stringify({ signed_request: good }), "application/json")).toBe(good);
    expect(signedRequestFromBody("{bad", "application/json")).toBeNull();
  });

  it("confirmation codes are signed and carry only the time and the count", () => {
    const at = Date.UTC(2026, 11, 5, 6, 30);
    const code = signDeletionCode(3, at);
    expect(code).toMatch(/^[0-9a-z-]+$/);
    expect(verifyDeletionCode(code)).toEqual({ at: new Date(at), accounts: 3 });
    expect(verifyDeletionCode(code.replace(/.$/, (c) => (c === "0" ? "1" : "0")))).toBeNull();
    expect(verifyDeletionCode(code.replace(/^[0-9a-z]+-3-/, (m) => m.replace("-3-", "-9-")))).toBeNull();
    expect(verifyDeletionCode("../../etc")).toBeNull();
    expect(verifyDeletionCode(null)).toBeNull();
  });

  it("a deletion request disconnects that Facebook user's accounts (and only theirs); deauthorize does the same", async () => {
    const [mine] = await t.admin
      .insert(socialAccounts)
      .values({ agencyId, subAccountId, platform: "facebook", externalId: "777", pageId: "777", name: "Gone", encryptedToken: "sealed", metaUserId: "555000" })
      .returning({ id: socialAccounts.id });
    const [theirs] = await t.admin
      .insert(socialAccounts)
      .values({ agencyId, subAccountId, platform: "facebook", externalId: "778", pageId: "778", name: "Stays", encryptedToken: "sealed", metaUserId: "555001" })
      .returning({ id: socialAccounts.id });
    // Not valid: nothing happens.
    expect(await handleMetaDataDeletion(run, signed({ algorithm: "HMAC-SHA256", user_id: "555000" }, "wrong"), "https://crm.test", { secret: SECRET })).toBeNull();
    expect(await t.admin.select({ id: socialAccounts.id }).from(socialAccounts).where(eq(socialAccounts.id, mine!.id))).toHaveLength(1);

    const r = await handleMetaDataDeletion(run, signed({ algorithm: "HMAC-SHA256", user_id: "555000" }), "https://crm.test", { secret: SECRET });
    expect(r!.url).toBe(`https://crm.test/data-deletion?code=${r!.confirmation_code}`);
    expect(verifyDeletionCode(r!.confirmation_code)).toMatchObject({ accounts: 1 });
    expect(await t.admin.select({ id: socialAccounts.id }).from(socialAccounts).where(eq(socialAccounts.id, mine!.id))).toHaveLength(0);
    expect(await t.admin.select({ id: socialAccounts.id }).from(socialAccounts).where(eq(socialAccounts.id, theirs!.id))).toHaveLength(1);
    // Asking again is fine (nothing left).
    expect(verifyDeletionCode((await handleMetaDataDeletion(run, signed({ algorithm: "HMAC-SHA256", user_id: "555000" }), "https://crm.test", { secret: SECRET }))!.confirmation_code)).toMatchObject({ accounts: 0 });

    expect(await handleMetaDeauthorize(run, "x.y", { secret: SECRET })).toEqual({ ok: false, removed: 0 });
    expect(await handleMetaDeauthorize(run, signed({ algorithm: "HMAC-SHA256", user_id: "555001" }), { secret: SECRET })).toEqual({ ok: true, removed: 1 });
    expect(await t.admin.select({ id: socialAccounts.id }).from(socialAccounts).where(eq(socialAccounts.id, theirs!.id))).toHaveLength(0);
    // Only the server can run it.
    expect(await errorOf(as(u.owner, (tx) => tx.execute(sql`select app.social_meta_user_disconnect('555000')`)))).toMatch(/permission/i);
  });
});
