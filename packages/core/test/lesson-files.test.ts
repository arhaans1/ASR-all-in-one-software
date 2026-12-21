import { contacts, courseEnrollments, courseLessons, courses, mediaAssets, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addModule,
  createAgency,
  createCourse,
  createLibraryFolder,
  createSubAccount,
  describeLessonDownloads,
  getCourse,
  LESSON_FILE_LINK_SECONDS,
  lessonFileInfo,
  lessonFileLink,
  lessonFilesForPage,
  moveLibraryFiles,
  pickLibraryMedia,
  renameLibraryFile,
  studentLessonFiles,
  updateLesson,
} from "../src";
import { downloadFileName, isLibraryAttachment, shownAttachments } from "../src/lesson-images";

/**
 * Library files as lesson downloads (docs/COURSES.md "Library files as downloads"): kept by id, only from the lesson's
 * own account, opened only by members who can open the lesson, through a fresh short-lived link, and still working
 * after the file is renamed or moved. A deleted file is flagged for the team and left out for members.
 */

let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
let otherSub: string;
let courseId: string;
let moduleId: string;
let lessonId: string;
let previewLessonId: string;
let student: string;
let stranger: string;
let otherStudent: string;
let pdf: string;
let image: string;
let foreignPdf: string;
let video: string;

const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

async function file(account: string, name: string, mime = "application/pdf") {
  const doc = !mime.startsWith("image/") && !mime.startsWith("video/");
  const [row] = await t.admin
    .insert(mediaAssets)
    .values({ agencyId, subAccountId: account, name, bucket: doc ? "library" : "media", path: `${account}/${doc ? "docs" : "other"}/${crypto.randomUUID()}-${name}`, mime, sizeBytes: 10 })
    .returning({ id: mediaAssets.id });
  return row!.id;
}

const lesson = (attachments: unknown[], id = lessonId) => as((tx) => updateLesson(tx, sub, id, { title: "Worksheets", videoUrl: "", body: "", attachments: attachments as never }));
const stored = async (id = lessonId) => (await t.admin.select({ a: courseLessons.attachments }).from(courseLessons).where(eq(courseLessons.id, id)))[0]!.a;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Client Co" }));
  otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Other Co" }));
  courseId = await as((tx) => createCourse(tx, { agencyId, subAccountId: sub, userId: owner }, "Bonus course"));
  await t.admin.update(courses).set({ status: "published" }).where(eq(courses.id, courseId));
  moduleId = (await as((tx) => getCourse(tx, sub, courseId)))!.modules[0]!.id;
  lessonId = await as((tx) => addLesson(tx, { agencyId, subAccountId: sub }, courseId, moduleId, "Worksheets"));
  const m2 = await as((tx) => addModule(tx, { agencyId, subAccountId: sub }, courseId, "Free"));
  previewLessonId = await as((tx) => addLesson(tx, { agencyId, subAccountId: sub }, courseId, m2, "Taster"));
  const people = await t.admin
    .insert(contacts)
    .values([
      { agencyId, subAccountId: sub, firstName: "Enrolled", email: "enrolled@example.com" },
      { agencyId, subAccountId: sub, firstName: "Not enrolled", email: "stranger@example.com" },
      { agencyId, subAccountId: otherSub, firstName: "Other account", email: "other@example.com" },
    ])
    .returning({ id: contacts.id });
  [student, stranger, otherStudent] = people.map((p) => p.id) as [string, string, string];
  await t.admin.insert(courseEnrollments).values({ agencyId, subAccountId: sub, courseId, contactId: student });
  pdf = await file(sub, "Workbook.pdf");
  image = await file(sub, "Cheat sheet.png", "image/png");
  video = await file(sub, "Intro.mp4", "video/mp4");
  foreignPdf = await file(otherSub, "Their secrets.pdf");
});

afterAll(async () => {
  await t?.cleanup();
});

describe("attaching Library files to a lesson", () => {
  it("keeps the file by id next to web links", async () => {
    await lesson([{ name: "Workbook", file_id: pdf }, { name: "", file_id: image }, { name: "Site", url: "https://example.com/guide" }]);
    expect(await stored()).toEqual([{ name: "Workbook", file_id: pdf }, { name: "", file_id: image }, { name: "Site", url: "https://example.com/guide" }]);
  });

  it("refuses another client account's file, even for someone who can open both", async () => {
    await expect(lesson([{ name: "Leak", file_id: foreignPdf }])).rejects.toThrow(/isn't in this client account's Library/);
    expect((await stored()).some((a) => "file_id" in a && a.file_id === foreignPdf)).toBe(false);
  });

  it("refuses files that aren't documents or pictures, and ids that aren't files", async () => {
    await expect(lesson([{ name: "Video", file_id: video }])).rejects.toThrow(/can't be a download/);
    await expect(lesson([{ name: "Nothing", file_id: crypto.randomUUID() }])).rejects.toThrow(/isn't in this client account's Library/);
    await expect(lesson([{ name: "Bad", file_id: "not-an-id" }])).rejects.toThrow();
  });
});

describe("the Library picker for downloads", () => {
  it("offers this account's documents and images, by id, but not videos or other accounts' files", async () => {
    const page = await as((tx) => pickLibraryMedia(tx, sub, { kind: "download" }));
    const ids = page.files.map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining([pdf, image]));
    expect(ids).not.toContain(video);
    expect(ids).not.toContain(foreignPdf);
    expect(page.files.find((f) => f.id === pdf)?.url).toBeNull();
    // Other pickers still offer public media only.
    expect((await as((tx) => pickLibraryMedia(tx, sub, { kind: "media" }))).files.map((f) => f.id)).not.toContain(pdf);
  });
});

describe("members opening a lesson's Library files", () => {
  it("gives the enrolled member the live files the lesson lists, and nobody else", async () => {
    await lesson([{ name: "Workbook", file_id: pdf }, { name: "", file_id: image }]);
    const files = await service((tx) => studentLessonFiles(tx, sub, student, lessonId));
    expect(Object.keys(files ?? {}).sort()).toEqual([image, pdf].sort());
    expect(files![pdf]).toMatchObject({ name: "Workbook.pdf", mime: "application/pdf", bucket: "library", storage: "supabase" });
    // Not enrolled, another account's contact, the lesson asked for under another account: nothing.
    expect(await service((tx) => studentLessonFiles(tx, sub, stranger, lessonId))).toBeNull();
    expect(await service((tx) => studentLessonFiles(tx, sub, otherStudent, lessonId))).toBeNull();
    expect(await service((tx) => studentLessonFiles(tx, otherSub, otherStudent, lessonId))).toBeNull();
    // The page gets names and types only, never where the file is kept.
    expect(lessonFilesForPage(files)[pdf]).toEqual({ name: "Workbook.pdf", mime: "application/pdf" });
  });

  it("never returns another account's file, even if a lesson row was written with its id", async () => {
    await t.admin.update(courseLessons).set({ attachments: [{ name: "Leak", file_id: foreignPdf }, { name: "Workbook", file_id: pdf }] }).where(eq(courseLessons.id, lessonId));
    expect(Object.keys((await service((tx) => studentLessonFiles(tx, sub, student, lessonId))) ?? {})).toEqual([pdf]);
  });

  it("keeps working after the file is renamed or moved to another folder, under its new name", async () => {
    await lesson([{ name: "", file_id: pdf }]);
    const folder = await as((tx) => createLibraryFolder(tx, { agencyId, subAccountId: sub, userId: owner }, { parentId: null, name: "Bonuses" }));
    await as((tx) => renameLibraryFile(tx, sub, pdf, "Bonus workbook v2.pdf"));
    await as((tx) => moveLibraryFiles(tx, sub, [pdf], folder.id));
    const files = await service((tx) => studentLessonFiles(tx, sub, student, lessonId));
    expect(files?.[pdf]?.name).toBe("Bonus workbook v2.pdf");
    expect(shownAttachments(await stored(), lessonFilesForPage(files), (id) => `/f?file=${id}`)).toEqual([
      { key: `f0:${pdf}`, name: "Bonus workbook v2.pdf", href: `/f?file=${pdf}`, image: false, library: true, type: "PDF" },
    ]);
    const info = await as((tx) => lessonFileInfo(tx, sub, [pdf]));
    expect(info[pdf]).toMatchObject({ name: "Bonus workbook v2.pdf", folderId: folder.id, deleted: false, type: "PDF" });
  });

  it("leaves a deleted file out for members and flags it for the team", async () => {
    await lesson([{ name: "Workbook", file_id: pdf }, { name: "Site", url: "https://example.com/guide" }]);
    await t.admin.update(mediaAssets).set({ deletedAt: new Date() }).where(eq(mediaAssets.id, pdf));
    const files = await service((tx) => studentLessonFiles(tx, sub, student, lessonId));
    expect(files).toEqual({});
    expect(shownAttachments(await stored(), lessonFilesForPage(files), (id) => id).map((a) => a.name)).toEqual(["Site"]);
    const info = await as((tx) => lessonFileInfo(tx, sub, [pdf]));
    expect(describeLessonDownloads(await stored(), info)[0]).toMatchObject({ kind: "library", libraryFileId: pdf, status: "deleted", warning: expect.stringMatching(/File deleted from Library/) });
    // The team can still save the lesson (the file it already had stays, to replace later), but can't add it again elsewhere.
    await lesson([{ name: "Workbook", file_id: pdf }]);
    await expect(lesson([{ name: "Workbook", file_id: pdf }], previewLessonId)).rejects.toThrow(/was deleted/);
    await t.admin.update(mediaAssets).set({ deletedAt: null }).where(eq(mediaAssets.id, pdf));
  });

  it("opens a free preview lesson's files for any of the account's contacts", async () => {
    await lesson([{ name: "Taster sheet", file_id: image }], previewLessonId);
    expect(await service((tx) => studentLessonFiles(tx, sub, stranger, previewLessonId))).toBeNull();
    await t.admin.update(courseLessons).set({ freePreview: true }).where(eq(courseLessons.id, previewLessonId));
    expect(Object.keys((await service((tx) => studentLessonFiles(tx, sub, stranger, previewLessonId))) ?? {})).toEqual([image]);
    expect(await service((tx) => studentLessonFiles(tx, sub, otherStudent, previewLessonId))).toBeNull();
  });

  it("is for the portal's server only", async () => {
    const code = async (p: Promise<unknown>) => p.then(() => null, (e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code);
    expect(await code(as((tx) => tx.execute(sql`select app.student_lesson_files(${sub}, ${student}, ${lessonId})`)))).toBe("42501");
    expect(await code(withAnon(t.admin, (tx) => tx.execute(sql`select app.student_lesson_files(${sub}, ${student}, ${lessonId})`)))).toBe("42501");
  });
});

describe("the download link", () => {
  it("is a fresh short-lived signed link: documents download under their current name, pictures open in place", async () => {
    const calls: unknown[] = [];
    const store = (kind: "media" | "library", storage: string) => ({
      signedUrl: async (path: string, seconds: number, download?: string) => (calls.push({ kind, storage, path, seconds, download }), `https://signed/${path}`),
    });
    expect(await lessonFileLink({ name: "Workbook", mime: "application/pdf", bucket: "library", storage: "r2", path: "s/docs/a.pdf" }, store)).toBe("https://signed/s/docs/a.pdf");
    await lessonFileLink({ name: "Sheet.png", mime: "image/png", bucket: "media", storage: "supabase", path: "s/other/b.png" }, store);
    expect(calls).toEqual([
      { kind: "library", storage: "r2", path: "s/docs/a.pdf", seconds: LESSON_FILE_LINK_SECONDS, download: "Workbook.pdf" },
      { kind: "media", storage: "supabase", path: "s/other/b.png", seconds: LESSON_FILE_LINK_SECONDS, download: undefined },
    ]);
    expect(LESSON_FILE_LINK_SECONDS).toBeLessThanOrEqual(600);
  });

  it("names files cleanly", () => {
    expect(downloadFileName("Workbook", "application/pdf")).toBe("Workbook.pdf");
    expect(downloadFileName("Workbook.PDF", "application/pdf")).toBe("Workbook.PDF");
    expect(downloadFileName('Plan "Q1"/final', "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe("Plan Q1 final.xlsx");
    expect(downloadFileName("photo.jpeg", "image/jpeg")).toBe("photo.jpeg");
    expect(downloadFileName("  ", "application/vnd.ms-powerpoint")).toBe("download.ppt");
    expect(isLibraryAttachment({ name: "x", file_id: pdf })).toBe(true);
    expect(isLibraryAttachment({ name: "x", url: "https://example.com/a.pdf" })).toBe(false);
  });
});
