import { memberships, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  communityFeed,
  communityImagePathFromUrl,
  avatarImagePath,
  compressAvatarImage,
  compressCommunityImage,
  deleteOwnPost,
  deletePost,
  removeCommunityImage,
  removePostImage,
  setMembershipOverride,
  communityPost,
  createAgency,
  createCourse,
  createMemberPost,
  createSubAccount,
  createTeamPost,
  enrollByEmail,
  ensureGeneralCommunity,
  getPost,
  listPosts,
  postImageUrl,
  updateCourse,
  updatePost,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let generalId: string;
let priya: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const IMAGE = "https://abc.supabase.co/storage/v1/object/public/media/x/launch.png";

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  const courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  priya = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  generalId = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${generalId}`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("images on team posts", () => {
  it("are saved with the post and shown in the team and member feeds", async () => {
    const feed = (await server((tx) => communityFeed(tx, subAccountId, priya, generalId, null)))!;
    const channelId = feed.channels.find((c) => !c.team_only)!.id;
    const withImage = await as((tx) => createTeamPost(tx, scope(), generalId, { channelId, title: "Launch day", body: "See you there", imageUrl: ` ${IMAGE} ` }));
    const plain = await as((tx) => createTeamPost(tx, scope(), generalId, { channelId, title: "", body: "No picture", imageUrl: "" }));

    expect((await as((tx) => getPost(tx, subAccountId, withImage)))!.imageUrl).toBe(IMAGE);
    const team = await as((tx) => listPosts(tx, generalId));
    expect(Object.fromEntries(team.map((p) => [p.id, p.imageUrl]))).toEqual({ [withImage]: IMAGE, [plain]: null });

    const posts = (await server((tx) => communityFeed(tx, subAccountId, priya, generalId, null)))!.posts;
    expect(posts.find((p) => p.id === withImage)!.image_url).toBe(IMAGE);
    expect(posts.find((p) => p.id === plain)!.image_url).toBeNull();
    expect((await server((tx) => communityPost(tx, subAccountId, priya, withImage)))!.image_url).toBe(IMAGE);

    // Members' own posts have no image.
    const mine = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "Hi", body: "Hello" }));
    expect((await server((tx) => communityPost(tx, subAccountId, priya, mine)))!.image_url).toBeNull();
  });

  it("accept only plain https links", async () => {
    expect(postImageUrl("")).toBeNull();
    expect(postImageUrl(null)).toBeNull();
    for (const bad of ["http://example.com/a.png", "javascript:alert(1)", "data:image/png;base64,AAAA", "https://example.com/a b.png", `https://example.com/${"a".repeat(1000)}`, 'https://x.com/"onerror="x']) {
      expect(() => postImageUrl(bad)).toThrow("https://");
    }
    const channelId = (await server((tx) => communityFeed(tx, subAccountId, priya, generalId, null)))!.channels[0]!.id;
    await expect(as((tx) => createTeamPost(tx, scope(), generalId, { channelId, title: "", body: "x", imageUrl: "javascript:alert(1)" }))).rejects.toThrow("https://");
  });
});

describe("images on member posts", () => {
  const upload = (contact = priya) => `https://abc.supabase.co/storage/v1/object/public/media/${subAccountId}/community/${contact}/a1b2.webp`;
  const channel = async () => (await server((tx) => communityFeed(tx, subAccountId, priya, generalId, null)))!.channels.find((c) => !c.team_only)!.id;

  it("are re-encoded as WebP, at most 1600 px, metadata dropped; over 5 MB or not an image is refused", async () => {
    const big = await sharp({ create: { width: 3200, height: 2000, channels: 3, background: "#e11d48" } }).withMetadata({ exif: { IFD0: { Copyright: "secret" } } }).jpeg().toBuffer();
    const out = await compressCommunityImage(big);
    expect(out).toMatchObject({ width: 1600, height: 1000 });
    const meta = await sharp(out.data).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.exif).toBeUndefined();
    await expect(compressCommunityImage(Buffer.alloc(5 * 1024 * 1024 + 1))).rejects.toThrow("up to 5 MB");
    await expect(compressCommunityImage(Buffer.from("<svg onload=alert(1)></svg>"))).rejects.toThrow("isn't an image");
    await expect(compressCommunityImage(Buffer.from("%PDF-1.4 not an image"))).rejects.toThrow("isn't an image");
  });

  it("profile photos are cropped to a 400 px WebP square in the member's own folder; the same checks apply", async () => {
    const wide = await sharp({ create: { width: 1200, height: 600, channels: 3, background: "#2563eb" } }).png().toBuffer();
    const meta = await sharp(await compressAvatarImage(wide)).metadata();
    expect(meta).toMatchObject({ format: "webp", width: 400, height: 400 });
    await expect(compressAvatarImage(Buffer.from("<svg onload=alert(1)></svg>"))).rejects.toThrow("isn't an image");
    await expect(compressAvatarImage(Buffer.alloc(5 * 1024 * 1024 + 1))).rejects.toThrow("up to 5 MB");
    expect(avatarImagePath(subAccountId, priya)).toMatch(new RegExp(`^${subAccountId}/community/${priya}/avatar-[0-9a-f-]{36}\\.webp$`));
    expect(communityImagePathFromUrl(`https://abc.supabase.co/storage/v1/object/public/media/${avatarImagePath(subAccountId, priya)}`, subAccountId)).toContain("/avatar-");
  });

  it("post instantly with the image (text optional); only images the server stored for this account are accepted", async () => {
    const channelId = await channel();
    const id = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "", imageUrl: upload() }));
    expect((await server((tx) => communityPost(tx, subAccountId, priya, id)))!.image_url).toBe(upload());
    await expect(server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "hi", imageUrl: "https://evil.example/x.png" }))).rejects.toThrow();
    await expect(server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "hi", imageUrl: IMAGE }))).rejects.toThrow();
    await expect(server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "", body: " " }))).rejects.toThrow("Write something");
    // Their own delete hands back the image so the server can remove the file.
    expect(await server((tx) => deleteOwnPost(tx, subAccountId, priya, id))).toBe(upload());
    const plain = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "text only" }));
    expect(await server((tx) => deleteOwnPost(tx, subAccountId, priya, plain))).toBe("");
    expect(await server((tx) => deleteOwnPost(tx, subAccountId, priya, plain))).toBeNull();
  });

  it("only this account's community images are ever removed from storage", async () => {
    expect(communityImagePathFromUrl(upload(), subAccountId)).toBe(`${subAccountId}/community/${priya}/a1b2.webp`);
    expect(communityImagePathFromUrl(IMAGE, subAccountId)).toBeNull();
    expect(communityImagePathFromUrl(upload().replace(subAccountId, "11111111-2222-4333-8444-555555555555"), subAccountId)).toBeNull();
    expect(communityImagePathFromUrl(`https://abc.supabase.co/storage/v1/object/public/media/${subAccountId}/community/..%2F..%2Fx.png`, subAccountId)).toBeNull();
    const removed: string[] = [];
    const store = { put: async () => "", remove: async (p: string) => void removed.push(p) };
    expect(await removeCommunityImage(IMAGE, subAccountId, store)).toBe(false);
    expect(await removeCommunityImage(upload(), subAccountId, store)).toBe(true);
    expect(removed).toEqual([`${subAccountId}/community/${priya}/a1b2.webp`]);
  });

  it("moderators (admins, and staff with Moderate the community) delete any post or remove its image; other staff can't", async () => {
    const channelId = await channel();
    const mod = await t.createUser("mod@example.com");
    const helper = await t.createUser("helper@example.com");
    await t.admin.insert(subAccountMembers).values([
      { agencyId, subAccountId, userId: mod, role: "user", modules: ["community"] },
      { agencyId, subAccountId, userId: helper, role: "user", modules: ["community"] },
    ]);
    const membershipOf = async (userId: string) => (await t.admin.select().from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.subAccountId, subAccountId))))[0]!.id;
    await as(async (tx) => setMembershipOverride(tx, await membershipOf(mod), "community.moderate", "allow"));
    await as(async (tx) => setMembershipOverride(tx, await membershipOf(helper), "community.moderate", "deny"));
    const asUser = <T>(id: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: id }, fn);

    const a = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "with picture", imageUrl: upload() }));
    const b = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "another", imageUrl: upload() }));
    // Staff without the permission: nothing happens.
    expect(await asUser(helper, (tx) => deletePost(tx, subAccountId, a))).toBeNull();
    await expect(asUser(helper, (tx) => removePostImage(tx, subAccountId, a))).rejects.toThrow("Only moderators");
    expect((await as((tx) => getPost(tx, subAccountId, a)))!.imageUrl).toBe(upload());
    // The moderator removes one image and deletes the other post; the admin can too.
    expect(await asUser(mod, (tx) => removePostImage(tx, subAccountId, a))).toBe(upload());
    expect((await as((tx) => getPost(tx, subAccountId, a)))!).toMatchObject({ imageUrl: null, body: "with picture" });
    expect(await asUser(mod, (tx) => deletePost(tx, subAccountId, b))).toBe(upload());
    expect(await as((tx) => getPost(tx, subAccountId, b))).toBeNull();
    expect(await as((tx) => deletePost(tx, subAccountId, a))).toBeNull(); // no image left
    expect(await as((tx) => getPost(tx, subAccountId, a))).toBeNull();
  });
});

describe("editing a post", () => {
  it("moderators, admins and the team member who wrote it edit text, image and channel; other staff can't", async () => {
    const channelId = (await server((tx) => communityFeed(tx, subAccountId, priya, generalId, null)))!.channels.find((c) => !c.team_only)!.id;
    const editor = await t.createUser("editor@example.com");
    const other = await t.createUser("other@example.com");
    await t.admin.insert(subAccountMembers).values([
      { agencyId, subAccountId, userId: editor, role: "user", modules: ["community"] },
      { agencyId, subAccountId, userId: other, role: "user", modules: ["community"] },
    ]);
    // Staff can moderate by default; both of these can't, so only writing the post lets them edit it.
    for (const userId of [editor, other]) {
      const [m] = await t.admin.select().from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.subAccountId, subAccountId)));
      await as((tx) => setMembershipOverride(tx, m!.id, "community.moderate", "deny"));
    }
    const asUser = <T>(id: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: id }, fn);
    const mine = await asUser(editor, (tx) => createTeamPost(tx, { agencyId, subAccountId, userId: editor }, generalId, { channelId, title: "Draft", body: "First words", imageUrl: IMAGE }));

    // Only what's passed changes; the writer can edit their own post.
    expect(await asUser(editor, (tx) => updatePost(tx, subAccountId, mine, { body: "Better words" }))).toBeNull();
    expect(await as((tx) => getPost(tx, subAccountId, mine))).toMatchObject({ title: "Draft", body: "Better words", imageUrl: IMAGE });
    // Other staff without Moderate can't.
    await expect(asUser(other, (tx) => updatePost(tx, subAccountId, mine, { body: "Hijacked" }))).rejects.toThrow("Only moderators, account admins or the post's writer");
    // The admin replaces the image (the old address comes back for removal), clears the title, and the channel must be in this community.
    expect(await as((tx) => updatePost(tx, subAccountId, mine, { title: "", imageUrl: "" }))).toBe(IMAGE);
    expect(await as((tx) => getPost(tx, subAccountId, mine))).toMatchObject({ title: null, body: "Better words", imageUrl: null });
    await expect(as((tx) => updatePost(tx, subAccountId, mine, { channelId: "00000000-0000-4000-8000-000000000000" }))).rejects.toThrow("isn't in this post's community");
    await expect(as((tx) => updatePost(tx, subAccountId, mine, { imageUrl: "http://plain.example/x.png" }))).rejects.toThrow("https://");
    await expect(as((tx) => updatePost(tx, subAccountId, mine, { body: "  " }))).rejects.toThrow();
  });
});
