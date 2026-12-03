import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  communityFeed,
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
