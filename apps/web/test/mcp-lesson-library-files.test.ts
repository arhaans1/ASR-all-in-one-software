import { beforeEach, describe, expect, it, vi } from "vitest";

// Library files as lesson downloads through MCP (docs/COURSES.md "Library files as downloads"): create_lesson and
// update_lesson take library_file_id next to web links and keep the file by id; the lesson and get_course show each
// download with the file's current name, and "deleted" once it's gone from the Library. The account check itself is
// updateLesson's (checkLessonFiles, tested in packages/core/test/lesson-files.test.ts): its refusal reaches the caller.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const COURSE = "22222222-2222-4333-8444-555555555555";
const M1 = "33333333-2222-4333-8444-555555555551";
const L1 = "44444444-2222-4333-8444-555555555551";
const NEW_L = "44444444-2222-4333-8444-555555555559";
const PDF = "88888888-2222-4333-8444-555555555551";
const GONE = "88888888-2222-4333-8444-555555555552";
const FOREIGN = "88888888-2222-4333-8444-555555555553";
type Att = { name: string; url: string } | { name: string; file_id: string };
type L = { id: string; title: string; videoUrl: string | null; thumbnailUrl: string | null; body: string | null; attachments: Att[]; quiz: null; assignment: null; freePreview: boolean };
const calls: { name: string; args: unknown[] }[] = [];
let modules: { id: string; title: string; dripDays: number; dripOn: string | null; thumbnailUrl: string | null; lessons: L[] }[] = [];
const lesson = (id: string, title: string, over: Partial<L> = {}): L => ({ id, title, videoUrl: null, thumbnailUrl: null, body: null, attachments: [], quiz: null, assignment: null, freePreview: false, ...over });

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getCourse: async (_tx: unknown, _sub: string, id: string) => (id === COURSE ? { id: COURSE, modules, bundleCourseIds: [], inBundles: [] } : null),
    listStudents: async () => [],
    addLesson: async (_tx: unknown, _scope: unknown, _course: string, module: string, title: string) => {
      modules.find((m) => m.id === module)!.lessons.push(lesson(NEW_L, title));
      return NEW_L;
    },
    updateLesson: async (_tx: unknown, _sub: string, id: string, input: { title: string; attachments: Att[] }) => {
      calls.push({ name: "updateLesson", args: [id, input] });
      if (input.attachments.some((a) => "file_id" in a && a.file_id === FOREIGN)) throw new real.UserFacingError("That Library file isn't in this client account's Library (or was deleted). Pick a file from this account's Library.");
      Object.assign(modules.flatMap((m) => m.lessons).find((x) => x.id === id)!, { title: input.title, attachments: input.attachments });
    },
    lessonFileInfo: async (_tx: unknown, sub: string, ids: string[]) => {
      calls.push({ name: "lessonFileInfo", args: [sub, ids] });
      return Object.fromEntries(
        ids.map((id) => [id, id === PDF ? { id, name: "Bonus workbook.pdf", mime: "application/pdf", type: "PDF", folderId: null, deleted: false } : { id, name: "Old.pdf", mime: "application/pdf", type: "PDF", folderId: null, deleted: true }]),
      );
    },
  };
});

const { lmsTools } = await import("../src/lib/mcp/tools-lms");
const { moreTools } = await import("../src/lib/mcp/tools-more");

function setup(register: typeof lmsTools | typeof moreTools) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules: ["courses"], features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  register(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const saved = () => (calls.filter((c) => c.name === "updateLesson").at(-1)!.args[1] as { attachments: Att[] }).attachments;

beforeEach(() => {
  calls.length = 0;
  modules = [{ id: M1, title: "Start", dripDays: 0, dripOn: null, thumbnailUrl: null, lessons: [lesson(L1, "Welcome", { attachments: [{ name: "Picture", url: "https://x.test/p.png" }] })] }];
});

describe("Library files as lesson downloads through MCP", () => {
  it("attaches a Library PDF by id next to a web link, keeping the lesson's pictures", async () => {
    const out = (await setup(lmsTools)("update_lesson")({ course_id: COURSE, lesson_id: L1, attachments: [{ library_file_id: PDF }, { name: "Guide", url: "https://x.test/guide" }] })) as { lesson: { downloads: unknown[] } };
    expect(saved()).toEqual([{ name: "", file_id: PDF }, { name: "Guide", url: "https://x.test/guide" }, { name: "Picture", url: "https://x.test/p.png" }]);
    expect(out.lesson.downloads).toEqual([
      { kind: "library", name: "Bonus workbook.pdf", libraryFileId: PDF, fileName: "Bonus workbook.pdf", type: "PDF", mime: "application/pdf", status: "ok" },
      { kind: "link", name: "Guide", url: "https://x.test/guide" },
      { kind: "link", name: "Picture", url: "https://x.test/p.png" },
    ]);
  });

  it("adds a lesson with a labelled Library worksheet", async () => {
    await setup(lmsTools)("create_lesson")({ course_id: COURSE, module_id: M1, title: "Day 1", attachments: [{ name: "Worksheet", library_file_id: PDF }] });
    expect(saved()).toEqual([{ name: "Worksheet", file_id: PDF }]);
  });

  it("refuses a download with both a link and a Library id, a link without a name, and another account's file", async () => {
    const update = setup(lmsTools)("update_lesson");
    await expect(update({ course_id: COURSE, lesson_id: L1, attachments: [{ name: "x", url: "https://x.test/a.pdf", library_file_id: PDF }] })).rejects.toThrow(/not both/);
    await expect(update({ course_id: COURSE, lesson_id: L1, attachments: [{ url: "https://x.test/a.pdf" }] })).rejects.toThrow(/name the link/);
    await expect(update({ course_id: COURSE, lesson_id: L1, attachments: [{}] })).rejects.toThrow(/url .* or a library_file_id/);
    await expect(update({ course_id: COURSE, lesson_id: L1, attachments: [{ library_file_id: FOREIGN }] })).rejects.toThrow(/isn't in this client account's Library/);
    expect(modules[0]!.lessons[0]!.attachments).toEqual([{ name: "Picture", url: "https://x.test/p.png" }]);
  });

  it("get_course shows each lesson's downloads, flagging a file deleted from the Library", async () => {
    modules[0]!.lessons[0]!.attachments = [{ name: "Workbook", file_id: PDF }, { name: "", file_id: GONE }];
    const c = (await setup(moreTools)("get_course")({ course_id: COURSE })) as { modules: { lessons: { downloads: { status?: string; warning?: string; name: string }[] }[] }[] };
    const downloads = c.modules[0]!.lessons[0]!.downloads;
    expect(downloads.map((d) => [d.name, d.status])).toEqual([["Workbook", "ok"], ["Old.pdf", "deleted"]]);
    expect(downloads[1]!.warning).toMatch(/File deleted from Library/);
    expect(calls.find((x) => x.name === "lessonFileInfo")!.args).toEqual([SUB, [PDF, GONE]]);
  });
});
