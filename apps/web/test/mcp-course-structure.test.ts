import { beforeEach, describe, expect, it, vi } from "vitest";

// Deleting and moving course content, bundles and students' access, with the core functions replaced: admins only,
// ids must belong to the named course, and what each tool passes on.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const COURSE = "22222222-2222-4333-8444-555555555555";
const M1 = "33333333-2222-4333-8444-555555555551";
const M2 = "33333333-2222-4333-8444-555555555552";
const L1 = "44444444-2222-4333-8444-555555555551";
const ENR = "55555555-2222-4333-8444-555555555555";
const OTHER = "66666666-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
let modules = [
  { id: M1, title: "Start", lessons: [{ id: L1, title: "Welcome" }] },
  { id: M2, title: "Next", lessons: [] },
];
const rec =
  (name: string) =>
  async (...args: unknown[]) => {
    calls.push({ name, args });
  };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getCourse: async (_tx: unknown, _sub: string, id: string) => (id === COURSE ? { id: COURSE, modules, bundleCourseIds: [OTHER] } : null),
    deleteCourse: rec("deleteCourse"),
    deleteModule: rec("deleteModule"),
    deleteLesson: rec("deleteLesson"),
    moveItem: rec("moveItem"),
    setBundleCourses: rec("setBundleCourses"),
    setEnrollmentStatus: rec("setEnrollmentStatus"),
    listStudents: async () => [{ id: ENR }],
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
  modules = [
    { id: M1, title: "Start", lessons: [{ id: L1, title: "Welcome" }] },
    { id: M2, title: "Next", lessons: [] },
  ];
});

describe("MCP course structure", () => {
  it("is for admins, on courses of this account", async () => {
    await expect(setup("user")("delete_course")({ course_id: COURSE })).rejects.toThrow(/Only admins/);
    await expect(setup()("delete_course")({ course_id: OTHER })).rejects.toThrow(/No course/);
    await setup()("delete_course")({ course_id: COURSE });
    expect(called("deleteCourse")[0]!.args.slice(1)).toEqual([SUB, COURSE, { withGroup: undefined }]);
    await setup()("delete_course")({ course_id: COURSE, delete_group: true });
    expect(called("deleteCourse").at(-1)!.args.slice(1)).toEqual([SUB, COURSE, { withGroup: true }]);
  });

  it("deletes a module or lesson of the course and keeps one module", async () => {
    await setup()("delete_course_content")({ course_id: COURSE, kind: "lesson", id: L1 });
    expect(called("deleteLesson")[0]!.args.slice(1)).toEqual([SUB, L1]);
    await expect(setup()("delete_course_content")({ course_id: COURSE, kind: "lesson", id: M2 })).rejects.toThrow(/No lesson/);
    await setup()("delete_course_content")({ course_id: COURSE, kind: "module", id: M2 });
    expect(called("deleteModule")[0]!.args.slice(1)).toEqual([SUB, M2]);
    modules = [modules[0]!];
    await expect(setup()("delete_course_content")({ course_id: COURSE, kind: "module", id: M1 })).rejects.toThrow(/at least one module/);
  });

  it("moves content by steps and returns the outline", async () => {
    const out = (await setup()("move_course_content")({ course_id: COURSE, kind: "module", id: M2, direction: "up", steps: 2 })) as { modules: { id: string }[] };
    expect(called("moveItem").map((c) => c.args.slice(1))).toEqual([
      [SUB, "module", M2, -1],
      [SUB, "module", M2, -1],
    ]);
    expect(out.modules.map((m) => m.id)).toEqual([M1, M2]);
    await expect(setup()("move_course_content")({ course_id: COURSE, kind: "lesson", id: OTHER, direction: "down" })).rejects.toThrow(/No lesson/);
  });

  it("sets a bundle's courses and a student's access", async () => {
    const out = (await setup()("set_bundle_courses")({ bundle_id: COURSE, course_ids: [OTHER] })) as { bundleCourseIds: string[] };
    expect(called("setBundleCourses")[0]!.args.slice(1)).toEqual([{ agencyId: "a", subAccountId: SUB }, COURSE, [OTHER]]);
    expect(out.bundleCourseIds).toEqual([OTHER]);
    await setup()("set_student_access")({ course_id: COURSE, enrollment_id: ENR, access: "revoked" });
    expect(called("setEnrollmentStatus")[0]!.args.slice(1)).toEqual([SUB, ENR, "revoked"]);
    await expect(setup()("set_student_access")({ course_id: COURSE, enrollment_id: OTHER, access: "active" })).rejects.toThrow(/No student/);
  });
});
