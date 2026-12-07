import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addLesson, createAgency, createCourse, createSubAccount, enrollByEmail, getCourse, saveVideoPosition, studentCourse, studentLesson, updateCourse, videoEndTrackable } from "../src";

// Completing lessons with the video (docs/COURSES.md "Completing with the video").
let t: TestDb;
let owner: string;
let subAccountId: string;
let courseId: string;
let contactId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const details = { title: "Conceive Naturally", description: "", coverImageUrl: "", status: "published" as const };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  const scope = { agencyId, subAccountId, userId: owner };
  courseId = await as((tx) => createCourse(tx, scope, "Conceive Naturally"));
  const course = (await as((tx) => getCourse(tx, subAccountId, courseId)))!;
  await as((tx) => addLesson(tx, { agencyId, subAccountId }, courseId, course.modules[0]!.id, "A"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, details));
  contactId = await as((tx) => enrollByEmail(tx, scope, courseId, { email: "priya@example.com", name: "Priya Shah" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Lessons with a video", () => {
  it("is saved on the course and given to the student's portal", async () => {
    const outline = async () => (await withService(t.admin, (tx) => studentCourse(tx, subAccountId, contactId, courseId)))!;
    expect((await as((tx) => getCourse(tx, subAccountId, courseId)))!.videoCompletion).toBe("manual");
    expect((await outline()).video_completion).toBe("manual");
    await as((tx) => updateCourse(tx, subAccountId, courseId, { ...details, videoCompletion: "required" }));
    expect((await outline()).video_completion).toBe("required");
    // Leaving it out keeps it; a wrong value is refused.
    await as((tx) => updateCourse(tx, subAccountId, courseId, details));
    expect((await outline()).video_completion).toBe("required");
    await expect(as((tx) => updateCourse(tx, subAccountId, courseId, { ...details, videoCompletion: "always" as "auto" }))).rejects.toThrow();
  });

  it("follows only players that report the end", () => {
    expect(videoEndTrackable("https://youtu.be/dQw4w9WgXcQ")).toBe(true);
    expect(videoEndTrackable("https://cdn.example.com/lesson.mp4")).toBe(true);
    expect(videoEndTrackable("https://vimeo.com/76979871")).toBe(false);
    expect(videoEndTrackable("https://www.loom.com/share/abc123")).toBe(false);
    expect(videoEndTrackable(null)).toBe(false);
  });
});

describe("Picking up where they left off", () => {
  it("saves the student's place in the video and starts there next time", async () => {
    const lessonId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!.lessons[0]!.id;
    const save = (pos: number, dur: number | null) => withService(t.admin, (tx) => saveVideoPosition(tx, subAccountId, contactId, lessonId, pos, dur));
    const resumeAt = async () => (await withService(t.admin, (tx) => studentLesson(tx, subAccountId, contactId, lessonId)))!.resume_at;
    expect(await resumeAt()).toBe(0);
    expect(await save(125.7, 600.2)).toBe(true);
    expect(await resumeAt()).toBe(125);
    // The first 10 seconds and the last 15 start from the beginning.
    await save(6, 600);
    expect(await resumeAt()).toBe(0);
    await save(590, 600);
    expect(await resumeAt()).toBe(0);
    // Past the end is kept at the end; no length reported keeps the last one.
    await save(9999, 600);
    const [row] = await t.admin.execute<{ position_seconds: number; duration_seconds: number }>(sql`select position_seconds, duration_seconds from lesson_video_positions where lesson_id = ${lessonId}`);
    expect(row).toEqual({ position_seconds: 600, duration_seconds: 600 });
    await save(300, null);
    expect(await resumeAt()).toBe(300);
    // Someone without the course, or another account's lesson: nothing saved.
    expect(await withService(t.admin, (tx) => saveVideoPosition(tx, subAccountId, owner, lessonId, 50, 600))).toBe(false);
    // The team can read it.
    const seen = await as((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from lesson_video_positions`));
    expect(seen[0]!.n).toBe(1);
  });
});
