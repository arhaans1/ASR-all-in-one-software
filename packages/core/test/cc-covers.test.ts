import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addModule,
  communityFeed,
  createAgency,
  createCommunity,
  createCourse,
  createSubAccount,
  duplicateCourse,
  duplicateLesson,
  enrollByEmail,
  getCommunity,
  getCourse,
  listCommunities,
  studentCourse,
  updateCommunity,
  updateCourse,
  updateLesson,
} from "../src";

// Community banners and lesson thumbnails (docs/COMMUNITY.md "Banner", docs/COURSES.md "Lesson thumbnails").
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let lessonId: string;
let groupId: string;
let priya: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  await as((tx) => addModule(tx, scope(), courseId, "Start"));
  const moduleId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!.id;
  lessonId = await as((tx) => addLesson(tx, scope(), courseId, moduleId, "Welcome"));
  groupId = await as((tx) => createCommunity(tx, scope(), "Inner circle"));
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  priya = (await t.admin.execute<{ id: string }>(sql`select id from contacts where email = 'priya@example.com' and sub_account_id = ${subAccountId}`))[0]!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community banner", () => {
  it("is set, kept when left out, removed with an empty link, and only takes https links", async () => {
    const base = { name: "Inner circle", description: "", status: "published" as const };
    await as((tx) => updateCommunity(tx, subAccountId, groupId, { ...base, coverImageUrl: "https://cdn.example.com/banner.png" }));
    await as((tx) => updateCommunity(tx, subAccountId, groupId, { ...base, description: "Our circle" }));
    expect((await as((tx) => getCommunity(tx, subAccountId, groupId)))!.coverImageUrl).toBe("https://cdn.example.com/banner.png");
    expect((await as((tx) => listCommunities(tx, subAccountId))).find((c) => c.id === groupId)!.coverImageUrl).toBe("https://cdn.example.com/banner.png");
    await expect(as((tx) => updateCommunity(tx, subAccountId, groupId, { ...base, coverImageUrl: "javascript:alert(1)" }))).rejects.toThrow();
    await as((tx) => updateCommunity(tx, subAccountId, groupId, { ...base, coverImageUrl: "" }));
    expect((await as((tx) => getCommunity(tx, subAccountId, groupId)))!.coverImageUrl).toBeNull();
  });

  it("members see the course group's banner in the portal feed", async () => {
    const group = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!;
    await as((tx) => updateCommunity(tx, subAccountId, group.id, { name: group.name, description: "", status: "published", coverImageUrl: "https://cdn.example.com/group.png" }));
    const feed = await server((tx) => communityFeed(tx, subAccountId, priya, group.id, null));
    expect(feed?.community.cover_image_url).toBe("https://cdn.example.com/group.png");
  });
});

describe("lesson thumbnails", () => {
  it("are saved, kept when left out, copied with the lesson and the course, and shown to students", async () => {
    const lesson = { title: "Welcome", videoUrl: "", body: "", attachments: [] };
    await as((tx) => updateLesson(tx, subAccountId, lessonId, { ...lesson, thumbnailUrl: "https://cdn.example.com/welcome.png" }));
    await as((tx) => updateLesson(tx, subAccountId, lessonId, { ...lesson, body: "Hello" }));
    const stored = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!.lessons[0]!;
    expect(stored.thumbnailUrl).toBe("https://cdn.example.com/welcome.png");
    await expect(as((tx) => updateLesson(tx, subAccountId, lessonId, { ...lesson, thumbnailUrl: "http://x.example.com/a.png" }))).rejects.toThrow();

    await as((tx) => duplicateLesson(tx, { agencyId, subAccountId }, lessonId));
    const copy = await as((tx) => duplicateCourse(tx, scope(), courseId));
    const copied = (await as((tx) => getCourse(tx, subAccountId, copy)))!.modules[0]!.lessons;
    expect(copied.map((l) => l.thumbnailUrl)).toEqual(["https://cdn.example.com/welcome.png", "https://cdn.example.com/welcome.png"]);

    const seen = await server((tx) => studentCourse(tx, subAccountId, priya, courseId));
    expect(seen!.modules[0]!.lessons[0]!.thumbnail_url).toBe("https://cdn.example.com/welcome.png");

    await as((tx) => updateLesson(tx, subAccountId, lessonId, { ...lesson, thumbnailUrl: "" }));
    expect((await as((tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!.lessons[0]!.thumbnailUrl).toBeNull();
  });
});
