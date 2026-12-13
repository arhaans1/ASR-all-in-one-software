import { assignmentSubmissions, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  assignmentSubmissionFiles,
  courseAssignmentSubmissions,
  createAgency,
  createCourse,
  createSubAccount,
  enrollByEmail,
  getCourse,
  reviewAssignment,
  setLessonDone,
  storedAssignment,
  studentCourse,
  studentLesson,
  submitAssignment,
  updateCourse,
  updateLesson,
} from "../src";

// Course assignments (GHL memberships' assignments): a written answer the team approves or sends back.
let t: TestDb;
let owner: string;
let viewer: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let lessonId: string;
let contactId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const lesson = () => server((tx) => studentLesson(tx, subAccountId, contactId, lessonId));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  outsider = await t.createUser("outsider@example.com");
  await as(outsider, (tx) => createAgency(tx, { name: "Other", slug: "other" }));
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: viewer, role: "user", modules: ["courses"] });
  // Can open courses but not edit them.
  await t.admin.execute(sql`insert into membership_overrides (membership_id, permission_key, effect)
    select id, 'courses.edit', 'deny' from memberships where user_id = ${viewer} and sub_account_id = ${subAccountId}
    on conflict (membership_id, permission_key) do update set effect = 'deny'`);
  const scope = { agencyId, subAccountId, userId: owner };
  courseId = await as(owner, (tx) => createCourse(tx, scope, "Conceive Naturally"));
  const course = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!;
  lessonId = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, course.modules[0]!.id, "Your cycle"));
  await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { title: "Conceive Naturally", description: "", coverImageUrl: "", status: "published" }));
  contactId = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "priya@example.com", name: "Priya Shah" }));
});

afterAll(async () => {
  await t?.cleanup();
});

const save = (assignment: { prompt: string; required: boolean; files?: boolean } | null) =>
  as(owner, (tx) => updateLesson(tx, subAccountId, lessonId, { title: "Your cycle", videoUrl: "", body: "", attachments: [], assignment }));

describe("Course assignments", () => {
  it("are saved on the lesson; students see the prompt", async () => {
    expect(storedAssignment({ prompt: "", required: true })).toBeNull();
    expect(await server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, "Hello"))).toBeNull();
    await save({ prompt: "Write down your last three cycle lengths.", required: true });
    expect((await lesson())?.assignment).toEqual({ prompt: "Write down your last three cycle lengths.", required: true, files: false, submission: null });
  });

  it("a required assignment completes the lesson only when the team approves it", async () => {
    expect(await server((tx) => setLessonDone(tx, subAccountId, contactId, lessonId, true))).toBe(false);
    await expect(server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, "   "))).rejects.toThrow("Write your answer first");
    expect(await server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, "28, 30 and 29 days"))).toEqual({ status: "submitted", removed: [] });
    // Waiting for review: it can't be rewritten yet.
    await expect(server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, "Changed"))).rejects.toThrow("waiting for review");

    const [row] = await as(owner, (tx) => courseAssignmentSubmissions(tx, courseId));
    expect(row).toMatchObject({ lessonTitle: "Your cycle", contactId, name: "Priya Shah", answer: "28, 30 and 29 days", files: [], status: "submitted", reviewedAt: null });

    // Viewing courses isn't enough to review, and the team can't touch the answer itself.
    await expect(as(viewer, (tx) => reviewAssignment(tx, subAccountId, row!.id, { status: "approved" }))).rejects.toThrow("Edit courses");
    await expect(as(owner, (tx) => tx.update(assignmentSubmissions).set({ answer: "forged" }).where(eq(assignmentSubmissions.id, row!.id)))).rejects.toThrow();
    await expect(as(owner, (tx) => reviewAssignment(tx, subAccountId, row!.id, { status: "changes" }))).rejects.toThrow("Tell the student what to change");

    await as(owner, (tx) => reviewAssignment(tx, subAccountId, row!.id, { status: "changes", feedback: "Add the dates too." }));
    let mine = (await lesson())?.assignment?.submission;
    expect(mine).toMatchObject({ status: "changes", feedback: "Add the dates too." });
    expect((await lesson())?.completed).toBe(false);
    const [bell] = await t.admin.execute<{ n: { items: { kind: string; status: string; text: string }[] } }>(sql`select app.student_notifications(${subAccountId}, ${contactId}) as n`);
    expect(bell!.n.items.find((i) => i.kind === "assignment")).toMatchObject({ status: "changes", text: "Add the dates too." });

    // Handed in again, then approved: the lesson is complete and the answer is locked.
    await server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, "28 (1 Oct), 30 (29 Oct), 29 (28 Nov)"));
    mine = (await lesson())?.assignment?.submission;
    expect(mine).toMatchObject({ status: "submitted", answer: "28 (1 Oct), 30 (29 Oct), 29 (28 Nov)", feedback: "Add the dates too." });
    await as(owner, (tx) => reviewAssignment(tx, subAccountId, row!.id, { status: "approved", feedback: "" }));
    expect(await lesson()).toMatchObject({ completed: true, assignment: { submission: { status: "approved", feedback: null } } });
    const course = await server((tx) => studentCourse(tx, subAccountId, contactId, courseId));
    expect(course?.modules[0]?.lessons[0]?.completed).toBe(true);
    await expect(server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, "again"))).rejects.toThrow("already approved");
    const [reviewed] = await t.admin.select({ by: assignmentSubmissions.reviewedBy }).from(assignmentSubmissions).where(eq(assignmentSubmissions.id, row!.id));
    expect(reviewed?.by).toBe(owner);
  });

  it("an optional assignment leaves Mark as complete working", async () => {
    await save({ prompt: "Optional reflection.", required: false });
    expect(await server((tx) => setLessonDone(tx, subAccountId, contactId, lessonId, false))).toBe(true);
    expect(await server((tx) => setLessonDone(tx, subAccountId, contactId, lessonId, true))).toBe(true);
    await save(null);
    expect((await lesson())?.assignment).toBeNull();
  });

  it("files: only when the lesson takes them, only the student's own paths, up to 3; replaced files are reported", async () => {
    await t.admin.execute(sql`delete from assignment_submissions`);
    const own = (ext: string) => `${subAccountId}/${contactId}/${randomUUID()}.${ext}`;
    const file = (path: string, name = "plan.pdf") => ({ path, name, size: 1200, type: path.endsWith(".webp") ? "image/webp" : "application/pdf" });
    const hand = (answer: string, files: ReturnType<typeof file>[]) => server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, answer, files));

    await save({ prompt: "Upload your plan.", required: false });
    await expect(hand("", [file(own("pdf"))])).rejects.toThrow("This assignment takes a written answer only");
    await save({ prompt: "Upload your plan.", required: false, files: true });
    expect((await lesson())?.assignment).toMatchObject({ files: true, submission: null });

    // Another student's folder, another account's, a made-up name or a type the bucket doesn't keep: refused.
    const other = randomUUID();
    await expect(hand("", [file(`${subAccountId}/${other}/${randomUUID()}.pdf`)])).rejects.toThrow();
    await expect(hand("", [file(`${randomUUID()}/${contactId}/${randomUUID()}.pdf`)])).rejects.toThrow();
    await expect(hand("", [file(`${subAccountId}/${contactId}/../x.pdf`)])).rejects.toThrow();
    await expect(hand("", [{ ...file(own("pdf")), type: "text/html" }])).rejects.toThrow();
    await expect(hand("", [{ ...file(own("pdf")), size: 20 * 1024 * 1024 }])).rejects.toThrow();
    await expect(hand("", [file(own("pdf")), file(own("pdf")), file(own("pdf")), file(own("pdf"))])).rejects.toThrow("Attach up to 3 files");
    const twice = own("pdf");
    await expect(hand("", [file(twice), file(twice)])).rejects.toThrow();
    expect(await t.admin.select().from(assignmentSubmissions)).toEqual([]);

    // Files alone are an answer.
    const a = own("pdf");
    const b = own("webp");
    expect(await hand("", [file(a, "Plan.pdf"), file(b, "Chart.webp")])).toEqual({ status: "submitted", removed: [] });
    expect((await lesson())?.assignment?.submission).toMatchObject({ answer: "", files: [file(a, "Plan.pdf"), file(b, "Chart.webp")] });
    const [row] = await as(owner, (tx) => courseAssignmentSubmissions(tx, courseId));
    expect(row?.files.map((f) => f.name)).toEqual(["Plan.pdf", "Chart.webp"]);

    // The team reads them (RLS) but can't change them; the storage rule lets the account's team read the folder.
    expect(await as(viewer, (tx) => assignmentSubmissionFiles(tx, subAccountId, row!.id))).toHaveLength(2);
    expect(await as(outsider, (tx) => assignmentSubmissionFiles(tx, subAccountId, row!.id))).toBeNull();
    await expect(as(owner, (tx) => tx.update(assignmentSubmissions).set({ files: [] }).where(eq(assignmentSubmissions.id, row!.id)))).rejects.toThrow();
    const canRead = (userId: string) => as(userId, (tx) => tx.execute<{ ok: boolean }>(sql`select app.has_module(app.attachment_path_sub(${a}), 'courses') as ok`)).then((r) => r[0]!.ok);
    expect(await canRead(viewer)).toBe(true);
    expect(await canRead(outsider)).toBe(false);

    // Sent back: the student keeps one file and adds another; the dropped one is reported for removal.
    await as(owner, (tx) => reviewAssignment(tx, subAccountId, row!.id, { status: "changes", feedback: "Add your notes." }));
    const c = own("docx");
    expect(await hand("Notes added.", [file(a, "Plan.pdf"), { ...file(c, "Notes.docx"), type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }])).toEqual({ status: "submitted", removed: [b] });

    // The jobs tick's sweep: assignment files a day old that no answer lists (the test database has no Storage, so a
    // stand-in storage.objects table is enough for the function).
    await t.admin.execute(sql`create schema if not exists storage`);
    await t.admin.execute(sql`create table if not exists storage.objects (bucket_id text, name text, created_at timestamptz default now())`);
    await t.admin.execute(sql`insert into storage.objects (bucket_id, name, created_at) values
      ('assignment-files', ${a}, now() - interval '2 days'), ('assignment-files', ${b}, now() - interval '2 days'),
      ('assignment-files', ${c}, now() - interval '2 days'), ('assignment-files', ${own("pdf")}, now() - interval '1 hour'),
      ('media', ${`${subAccountId}/community/x.webp`}, now() - interval '2 days')`);
    const swept = await server((tx) => tx.execute<{ bucket_id: string; name: string }>(sql`select * from app.orphan_storage_files(100)`));
    expect(swept.map((r) => [r.bucket_id, r.name])).toEqual([["assignment-files", b]]);
  });
});
