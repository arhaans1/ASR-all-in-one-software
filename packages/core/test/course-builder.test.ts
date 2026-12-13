import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addLesson, addModule, createAgency, createCourse, createSubAccount, duplicateLesson, getCourse, importLesson, listImportableLessons, reorderCourse, updateLesson } from "../src";

// The course builder (docs/COURSES.md "Course builder"): drag and drop saves the whole order, a lesson can change
// module, a stale order is refused, and lessons can be duplicated or imported from another course.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId });
const outline = async (courseId: string) =>
  (await as((tx) => getCourse(tx, subAccountId, courseId)))!.modules.map((m) => [m.title, m.lessons.map((l) => l.title)] as const);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("builder@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr-builder" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Yoga studio" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("course builder", () => {
  it("saves a dragged order, moves a lesson to another module and refuses a stale page", async () => {
    const courseId = await as((tx) => createCourse(tx, { ...scope(), userId: owner }, "Yoga"));
    await as((tx) => addModule(tx, scope(), courseId, "Week 2"));
    const [w1, w2] = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.modules;
    const a = await as((tx) => addLesson(tx, scope(), courseId, w1!.id, "Breathing"));
    const b = await as((tx) => addLesson(tx, scope(), courseId, w1!.id, "Posture"));
    const c = await as((tx) => addLesson(tx, scope(), courseId, w2!.id, "Flow"));

    // Week 2 first; Posture moves into Week 2 above Flow.
    await as((tx) => reorderCourse(tx, subAccountId, courseId, [{ id: w2!.id, lessons: [b, c] }, { id: w1!.id, lessons: [a] }]));
    expect(await outline(courseId)).toEqual([["Week 2", ["Posture", "Flow"]], [w1!.title, ["Breathing"]]]);

    // A layout missing a lesson (someone added one meanwhile) changes nothing.
    await expect(as((tx) => reorderCourse(tx, subAccountId, courseId, [{ id: w1!.id, lessons: [a, b, c] }]))).rejects.toThrow(/changed since this page loaded/);
    await expect(as((tx) => reorderCourse(tx, subAccountId, courseId, [{ id: w2!.id, lessons: [b] }, { id: w1!.id, lessons: [a] }]))).rejects.toThrow(/changed since/);
    expect((await outline(courseId))[0]).toEqual(["Week 2", ["Posture", "Flow"]]);
  });

  it("duplicates a lesson below it and imports one from another course", async () => {
    const courseId = await as((tx) => createCourse(tx, { ...scope(), userId: owner }, "Pilates"));
    const m = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!;
    const first = await as((tx) => addLesson(tx, scope(), courseId, m.id, "Intro"));
    await as((tx) => addLesson(tx, scope(), courseId, m.id, "Core"));
    await as((tx) =>
      updateLesson(tx, subAccountId, first, {
        title: "Intro",
        videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        body: "Welcome",
        attachments: [{ name: "Workbook", url: "https://example.com/w.pdf" }],
        freePreview: true,
      }),
    );
    const copy = await as((tx) => duplicateLesson(tx, scope(), first));
    expect((await outline(courseId))[0]![1]).toEqual(["Intro", "Intro (copy)", "Core"]);
    const copied = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!.lessons.find((l) => l.id === copy)!;
    expect({ video: copied.videoUrl, body: copied.body, files: copied.attachments.length, preview: copied.freePreview }).toEqual({ video: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", body: "Welcome", files: 1, preview: true });

    // Another course imports "Core" at the end of its module.
    const other = await as((tx) => createCourse(tx, { ...scope(), userId: owner }, "Stretching"));
    const om = (await as((tx) => getCourse(tx, subAccountId, other)))!.modules[0]!;
    await as((tx) => addLesson(tx, scope(), other, om.id, "Warm up"));
    const offer = await as((tx) => listImportableLessons(tx, subAccountId, other));
    expect(offer.every((l) => l.courseId !== other)).toBe(true);
    const core = offer.find((l) => l.title === "Core" && l.courseTitle === "Pilates")!;
    await as((tx) => importLesson(tx, scope(), other, om.id, core.id));
    expect((await outline(other))[0]![1]).toEqual(["Warm up", "Core"]);
    // Not into another course's module.
    await expect(as((tx) => importLesson(tx, scope(), other, m.id, core.id))).rejects.toThrow(/Pick a module of this course/);
  });
});
