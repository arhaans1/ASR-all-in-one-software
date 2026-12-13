import { beforeEach, describe, expect, it, vi } from "vitest";

// One module or lesson at a time by id (create_module, update_module, create_lesson, update_lesson), with the core
// functions replaced: admins only, ids must belong to the named course, Library file ids become their address, and
// only what's passed changes.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const COURSE = "22222222-2222-4333-8444-555555555555";
const M1 = "33333333-2222-4333-8444-555555555551";
const L1 = "44444444-2222-4333-8444-555555555551";
const NEW_M = "33333333-2222-4333-8444-555555555559";
const NEW_L = "44444444-2222-4333-8444-555555555559";
const VID = "77777777-2222-4333-8444-555555555551";
const IMG = "77777777-2222-4333-8444-555555555552";
const OTHER = "66666666-2222-4333-8444-555555555555";
type L = { id: string; title: string; videoUrl: string | null; thumbnailUrl: string | null; body: string | null; attachments: { name: string; url: string }[]; quiz: null; assignment: null; freePreview: boolean };
type M = { id: string; title: string; dripDays: number; dripOn: string | null; thumbnailUrl: string | null; lessons: L[] };
const calls: { name: string; args: unknown[] }[] = [];
let modules: M[] = [];
const lesson = (id: string, title: string, over: Partial<L> = {}): L => ({ id, title, videoUrl: null, thumbnailUrl: null, body: null, attachments: [], quiz: null, assignment: null, freePreview: false, ...over });

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getCourse: async (_tx: unknown, _sub: string, id: string) => (id === COURSE ? { id: COURSE, modules } : null),
    addModule: async (_tx: unknown, scope: unknown, course: string, title: string) => {
      calls.push({ name: "addModule", args: [scope, course, title] });
      modules.push({ id: NEW_M, title, dripDays: 0, dripOn: null, thumbnailUrl: null, lessons: [] });
      return NEW_M;
    },
    updateModule: async (_tx: unknown, _sub: string, id: string, input: { title: string; dripDays: number; dripOn?: string | null; thumbnailUrl?: string }) => {
      calls.push({ name: "updateModule", args: [id, input] });
      const m = modules.find((x) => x.id === id)!;
      Object.assign(m, { title: input.title, dripDays: input.dripDays }, input.dripOn !== undefined ? { dripOn: input.dripOn } : {}, input.thumbnailUrl !== undefined ? { thumbnailUrl: input.thumbnailUrl || null } : {});
    },
    addLesson: async (_tx: unknown, _scope: unknown, course: string, module: string, title: string) => {
      calls.push({ name: "addLesson", args: [course, module, title] });
      modules.find((m) => m.id === module)!.lessons.push(lesson(NEW_L, title));
      return NEW_L;
    },
    updateLesson: async (_tx: unknown, _sub: string, id: string, input: { title: string; videoUrl: string; thumbnailUrl?: string; body: string }) => {
      calls.push({ name: "updateLesson", args: [id, input] });
      const l = modules.flatMap((m) => m.lessons).find((x) => x.id === id)!;
      Object.assign(l, { title: input.title, videoUrl: input.videoUrl || null, body: input.body || null }, input.thumbnailUrl !== undefined ? { thumbnailUrl: input.thumbnailUrl || null } : {});
    },
    libraryMediaUrl: async (_tx: unknown, _sub: string, id: string, kind: string) => {
      calls.push({ name: "libraryMediaUrl", args: [id, kind] });
      if (id === VID && kind === "video") return "https://media.example.test/lesson.mp4";
      if (id === IMG && kind === "image") return "https://media.example.test/cover.webp";
      throw new real.UserFacingError(`No ${kind} with that id in this account's Library.`);
    },
  };
});

const { lmsTools } = await import("../src/lib/mcp/tools-lms");

function setup(level = "admin") {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules: ["courses"], features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  lmsTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  modules = [{ id: M1, title: "Start", dripDays: 2, dripOn: null, thumbnailUrl: null, lessons: [lesson(L1, "Welcome", { videoUrl: "https://youtu.be/abc", body: "Hello", attachments: [{ name: "Notes", url: "https://x.test/n.pdf" }] })] }];
});

describe("MCP course content by id", () => {
  it("is for admins, on modules and lessons of the named course", async () => {
    await expect(setup("user")("create_module")({ course_id: COURSE, title: "X" })).rejects.toThrow(/Only admins/);
    await expect(setup()("create_module")({ course_id: OTHER, title: "X" })).rejects.toThrow(/No course/);
    await expect(setup()("update_module")({ course_id: COURSE, module_id: OTHER, title: "X" })).rejects.toThrow(/No module/);
    await expect(setup()("create_lesson")({ course_id: COURSE, module_id: OTHER, title: "X" })).rejects.toThrow(/No module/);
    await expect(setup()("update_lesson")({ course_id: COURSE, lesson_id: OTHER, title: "X" })).rejects.toThrow(/No lesson/);
    expect(called("addModule").length + called("addLesson").length + called("updateModule").length + called("updateLesson").length).toBe(0);
  });

  it("adds a module with drip and a Library image, and returns its id", async () => {
    const out = (await setup()("create_module")({ course_id: COURSE, title: "Week 2", drip_days: 7, thumbnail_library_file_id: IMG })) as { moduleId: string; module: { dripDays: number; thumbnailUrl: string } };
    expect(out.moduleId).toBe(NEW_M);
    expect(out.module).toMatchObject({ title: "Week 2", dripDays: 7, thumbnailUrl: "https://media.example.test/cover.webp" });
    expect(called("updateModule")[0]!.args).toEqual([NEW_M, { title: "Week 2", dripDays: 7, thumbnailUrl: "https://media.example.test/cover.webp" }]);
    // A plain new module needs no second save.
    calls.length = 0;
    await setup()("create_module")({ course_id: COURSE, title: "Week 3" });
    expect(called("updateModule")).toHaveLength(0);
  });

  it("renames a module and changes only what's passed", async () => {
    await setup()("update_module")({ course_id: COURSE, module_id: M1, title: "Getting started" });
    expect(called("updateModule")[0]!.args).toEqual([M1, { title: "Getting started", dripDays: 2 }]);
    await setup()("update_module")({ course_id: COURSE, module_id: M1, drip_on: "2027-01-05", thumbnail_url: "" });
    expect(called("updateModule")[1]!.args).toEqual([M1, { title: "Getting started", dripDays: 2, dripOn: "2027-01-05", thumbnailUrl: "" }]);
    // Nothing passed: nothing saved.
    await setup()("update_module")({ course_id: COURSE, module_id: M1 });
    expect(called("updateModule")).toHaveLength(2);
  });

  it("adds a lesson with a Library video, text and thumbnail", async () => {
    const out = (await setup()("create_lesson")({ course_id: COURSE, module_id: M1, title: "Day 1", video_library_file_id: VID, body: "Watch this", thumbnail_library_file_id: IMG })) as { lesson: { id: string; moduleId: string; videoUrl: string } };
    expect(called("addLesson")[0]!.args).toEqual([COURSE, M1, "Day 1"]);
    expect(called("updateLesson")[0]!.args[1]).toMatchObject({ title: "Day 1", videoUrl: "https://media.example.test/lesson.mp4", thumbnailUrl: "https://media.example.test/cover.webp", body: "Watch this", attachments: [] });
    expect(out.lesson).toMatchObject({ id: NEW_L, moduleId: M1, videoUrl: "https://media.example.test/lesson.mp4" });
  });

  it("refuses a Library id of the wrong kind, or both a link and a Library id, before saving", async () => {
    await expect(setup()("create_lesson")({ course_id: COURSE, module_id: M1, title: "Day 1", video_library_file_id: IMG })).rejects.toThrow(/No video/);
    await expect(setup()("update_lesson")({ course_id: COURSE, lesson_id: L1, video_url: "https://youtu.be/x", video_library_file_id: VID })).rejects.toThrow(/not both/);
    expect(called("addLesson")).toHaveLength(0);
    expect(called("updateLesson")).toHaveLength(0);
  });

  it("renames a lesson and keeps its video, text and downloads", async () => {
    const out = (await setup()("update_lesson")({ course_id: COURSE, lesson_id: L1, title: "Start here" })) as { lesson: { title: string; videoUrl: string } };
    expect(called("updateLesson")[0]!.args).toEqual([L1, { title: "Start here", videoUrl: "https://youtu.be/abc", body: "Hello", attachments: [{ name: "Notes", url: "https://x.test/n.pdf" }] }]);
    expect(out.lesson).toMatchObject({ title: "Start here", videoUrl: "https://youtu.be/abc" });
    await setup()("update_lesson")({ course_id: COURSE, lesson_id: L1, video_library_file_id: VID, free_preview: true });
    expect(called("updateLesson")[1]!.args[1]).toMatchObject({ title: "Start here", videoUrl: "https://media.example.test/lesson.mp4", body: "Hello", freePreview: true });
  });
});
