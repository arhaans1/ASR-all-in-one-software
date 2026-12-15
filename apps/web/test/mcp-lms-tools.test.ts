import { beforeEach, describe, expect, it, vi } from "vitest";

// create_course / update_course / create_community with an in-memory course and community behind the core
// functions: modules and lessons matched by title, the starter module reused, images kept as attachments,
// quizzes mapped, channels added by name, admin-only access.
vi.mock("server-only", () => ({}));
type L = { id: string; moduleId: string; title: string; videoUrl: string | null; body: string | null; attachments: { name: string; url: string }[]; quiz: unknown };
type M = { id: string; title: string; dripDays: number };
let course: { id: string; title: string; status: string; description: string | null; coverImageUrl: string | null; modules: M[]; lessons: L[]; group: { id: string; name: string; status: string } | null } | null;
let community: { id: string; name: string; kind: string; status: string; description: string | null; courseId: string | null; channels: { id: string; name: string; teamOnly: boolean }[] } | null;
const calls: unknown[][] = [];
let n = 0;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listCourses: async () => (course ? [{ id: course.id, title: course.title }] : []),
    getCourse: async (_tx: unknown, _s: string, id: string) =>
      course && course.id === id ? { ...course, portalId: SUB, modules: course.modules.map((m) => ({ ...m, lessons: course!.lessons.filter((l) => l.moduleId === m.id) })) } : null,
    createCourse: async (_tx: unknown, _scope: unknown, title: string) => {
      calls.push(["createCourse", title]);
      course = { id: "c1", title, status: "draft", description: null, coverImageUrl: null, modules: [{ id: "m-starter", title: "Module 1", dripDays: 0 }], lessons: [], group: null };
      return "c1";
    },
    updateCourse: async (_tx: unknown, _s: string, _id: string, input: Record<string, unknown>) => {
      calls.push(["updateCourse", input]);
      Object.assign(course!, { title: input.title, status: input.status });
    },
    addModule: async (_tx: unknown, _t: unknown, _c: string, title: string) => void (calls.push(["addModule", title]), course!.modules.push({ id: `m${++n}`, title, dripDays: 0 })),
    updateModule: async (_tx: unknown, _s: string, id: string, input: { title: string; dripDays: number }) => {
      calls.push(["updateModule", id, input]);
      Object.assign(course!.modules.find((m) => m.id === id)!, input);
    },
    addLesson: async (_tx: unknown, _t: unknown, _c: string, moduleId: string, title: string) => {
      calls.push(["addLesson", moduleId, title]);
      const id = `l${++n}`;
      course!.lessons.push({ id, moduleId, title, videoUrl: null, body: null, attachments: [], quiz: null });
      return id;
    },
    updateLesson: async (_tx: unknown, _s: string, id: string, input: Partial<L>) => {
      calls.push(["updateLesson", id, input]);
      Object.assign(course!.lessons.find((l) => l.id === id)!, input);
    },
    createCourseGroup: async () => void (calls.push(["group"]), (course!.group = { id: "g1", name: "Group", status: "published" })),
    listCommunities: async () => (community ? [{ id: community.id, name: community.name, portalId: SUB }] : []),
    getCommunity: async () => (community ? { ...community, portalId: SUB } : null),
    createCommunity: async (_tx: unknown, _scope: unknown, name: string) => {
      calls.push(["createCommunity", name]);
      community = { id: "k1", name, kind: "group", status: "draft", description: null, courseId: null, channels: [{ id: "ch1", name: "Announcements", teamOnly: true }, { id: "ch2", name: "General", teamOnly: false }] };
      return "k1";
    },
    updateCommunity: async (_tx: unknown, _s: string, _id: string, input: unknown) => void calls.push(["updateCommunity", input]),
    saveChannel: async (_tx: unknown, _t: unknown, _id: string, input: unknown) => void calls.push(["saveChannel", input]),
    linkGroupToCourse: async (_tx: unknown, _s: string, _id: string, courseId: string | null) => void calls.push(["link", courseId]),
    courseAssignmentSubmissions: async () => [
      { id: "s1", lessonId: "l1", lessonTitle: "Step 1", contactId: "k", name: "Asha", email: null, answer: "Done", files: [{ path: "sub/k/f.pdf", name: "Plan.pdf", size: 1200, type: "application/pdf" }], status: "submitted", feedback: null, submittedAt: new Date(), reviewedAt: null },
      { id: "s2", lessonId: "l1", lessonTitle: "Step 1", contactId: "k2", name: "Ravi", email: null, answer: "Ok", files: [], status: "approved", feedback: null, submittedAt: new Date(), reviewedAt: new Date() },
    ],
    courseProgress: async () => ({ students: 4, started: 3, finished: 1, average: 0.41666, lessons: [{ id: "l1", title: "Intro", moduleTitle: "M1", done: 3 }] }),
    courseQuizResults: async () => [{ lessonId: "l1", lessonTitle: "Intro", contactId: "c", name: "Asha", email: null, attempts: 2, best: 80, passed: true, lastAt: new Date() }],
    listCourseComments: async () => [{ id: "t1", lessonId: "l1", lessonTitle: "Intro", body: "Great!", createdAt: new Date(), author: { name: "Asha", team: false, contactId: "c" }, replies: [] }],
    replyToLessonComment: async (_tx: unknown, scope: { subAccountId: string }, id: string, text: string) => (calls.push(["reply", scope.subAccountId, id, text]), "r1"),
    deleteLessonComment: async (_tx: unknown, sub: string, id: string) => void calls.push(["deleteComment", sub, id]),
    reviewAssignment: async (_tx: unknown, sub: string, id: string, input: unknown) => void calls.push(["review", sub, id, input]),
  };
});

const { lmsTools } = await import("../src/lib/mcp/tools-lms");
const SUB = "33333333-2222-4333-8444-555555555555";
const COURSE = "44444444-4444-4444-8444-444444444444";

function setup(level: string, modules = ["courses", "community"], domain?: string) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  // With `domain`, the portal's address (portalUrl reads app.portal_address in a savepoint); without, reading it fails and
  // the links stay on the app's address.
  const tx = domain ? { transaction: async <T,>(fn: (sp: unknown) => Promise<T>) => fn({ execute: async () => [{ a: domain }] }) } : {};
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn(tx),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  lmsTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

const BUILD = {
  sub_account_id: SUB,
  title: "Calm Kids in 21 Days",
  status: "published",
  modules: [
    { title: "Start here", lessons: [{ title: "Welcome", video_url: "https://youtu.be/abc", body: "Hello!", images: ["https://cdn.example.test/m/roadmap.png"] }] },
    {
      title: "The method",
      drip_days: 7,
      lessons: [{ title: "Step 1", attachments: [{ name: "Workbook", url: "https://cdn.example.test/m/workbook.pdf" }], quiz: { questions: [{ prompt: "2+2?", options: ["3", "4"], correct: [1] }], required: true } }],
    },
  ],
  group: true,
};

describe("MCP course and community tools", () => {
  beforeEach(() => {
    calls.length = 0;
    n = 0;
    course = null;
    community = null;
  });

  it("builds a course: details, the starter module renamed, modules with drip, lessons with images and quizzes, a group", async () => {
    const out = (await setup("admin")("create_course")(BUILD)) as Record<string, unknown> & { modules: { id: string; title: string; dripDays: number; lessons: { title: string; hasQuiz: boolean }[] }[] };
    expect(calls.filter((c) => c[0] !== "updateLesson")).toEqual([
      ["createCourse", "Calm Kids in 21 Days"],
      ["updateCourse", expect.objectContaining({ title: "Calm Kids in 21 Days", status: "published" })],
      ["updateModule", "m-starter", { title: "Start here", dripDays: 0 }],
      ["addLesson", "m-starter", "Welcome"],
      ["addModule", "The method"],
      ["updateModule", "m2", { title: "The method", dripDays: 7 }],
      ["addLesson", "m2", "Step 1"],
      ["group"],
    ]);
    const lessons = calls.filter((c) => c[0] === "updateLesson").map((c) => c[2]);
    expect(lessons[0]).toEqual({ title: "Welcome", videoUrl: "https://youtu.be/abc", body: "Hello!", attachments: [{ name: "Image 1", url: "https://cdn.example.test/m/roadmap.png" }] });
    expect(lessons[1]).toMatchObject({ attachments: [{ name: "Workbook", url: "https://cdn.example.test/m/workbook.pdf" }], quiz: { questions: [{ id: "q1", prompt: "2+2?", options: ["3", "4"], correct: [1] }], passPercent: 70, required: true } });
    expect(out).toMatchObject({ created: true, id: "c1", status: "published", adminUrl: `https://crm.example.test/s/${SUB}/learning/courses/c1`, portalUrl: `https://crm.example.test/learn/${SUB}/c/c1`, group: { id: "g1", portalUrl: `https://crm.example.test/learn/${SUB}/community/g1` } });
    expect(out.modules.map((m) => [m.title, m.dripDays, m.lessons.map((l) => l.title)])).toEqual([["Start here", 0, ["Welcome"]], ["The method", 7, ["Step 1"]]]);
  });

  it("running the same build again changes nothing it doesn't need to and adds no duplicates", async () => {
    const create = setup("admin")("create_course");
    await create(BUILD);
    calls.length = 0;
    const out = (await create({ ...BUILD, title: "calm kids in 21 days", modules: [{ title: "start here", lessons: [{ title: "welcome", body: "Hello again" }] }] })) as { created: boolean };
    expect(out.created).toBe(false);
    // Matched by title in any case (the new spelling is kept); the lesson keeps its video and image, with the new text.
    expect(calls).toEqual([
      ["updateCourse", expect.objectContaining({ title: "calm kids in 21 days" })],
      ["updateModule", "m-starter", { title: "start here", dripDays: 0 }],
      ["updateLesson", expect.any(String), { title: "welcome", videoUrl: "https://youtu.be/abc", body: "Hello again", attachments: [{ name: "Image 1", url: "https://cdn.example.test/m/roadmap.png" }] }],
    ]);
  });

  it("update_course publishes and leaves content alone when no modules are passed", async () => {
    await setup("admin")("create_course")({ title: "Course" });
    calls.length = 0;
    await setup("owner")("update_course")({ course_id: "c1", status: "published" });
    expect(calls).toEqual([["updateCourse", expect.objectContaining({ title: "Course", status: "published" })]]);
    await expect(setup("owner")("update_course")({ course_id: COURSE, status: "draft" })).rejects.toThrow("No course with that id");
  });

  it("creates a community with extra channels and a course link; re-running only adds what's missing", async () => {
    const create = setup("admin")("create_community");
    const out = await create({ name: "Inner Circle", status: "published", channels: [{ name: "announcements" }, { name: "Q&A" }], course_id: COURSE });
    expect(calls).toEqual([
      ["createCommunity", "Inner Circle"],
      ["updateCommunity", { name: "Inner Circle", description: "", status: "published" }],
      ["saveChannel", { name: "Q&A", teamOnly: false }],
      ["link", COURSE],
    ]);
    expect(out).toMatchObject({ created: true, id: "k1", adminUrl: `https://crm.example.test/s/${SUB}/learning/community/k1`, portalUrl: `https://crm.example.test/learn/${SUB}/community/k1` });
    calls.length = 0;
    community!.courseId = COURSE;
    expect(await create({ name: "inner circle", channels: [{ name: "General", team_only: true }], course_id: COURSE })).toMatchObject({ created: false });
    expect(calls).toEqual([["saveChannel", { id: "ch2", name: "General", teamOnly: true }]]);
  });

  it("portal links are at the portal's own address, like the emails", async () => {
    const at = (domain: string) => setup("admin", undefined, domain);
    const out = await at("https://lp.example.test/learn/calm-kids")("create_community")({ name: "Inner Circle", status: "published" });
    expect(out).toMatchObject({ adminUrl: `https://crm.example.test/s/${SUB}/learning/community/k1`, portalUrl: "https://lp.example.test/learn/calm-kids/community/k1" });
    expect(await at("https://learn.example.test")("list_communities")({})).toEqual([{ id: "k1", name: "Inner Circle", portalId: SUB, portalUrl: "https://learn.example.test/community/k1" }]);
    const built = await at("/learn/calm-kids")("create_course")(BUILD);
    expect(built).toMatchObject({ adminUrl: `https://crm.example.test/s/${SUB}/learning/courses/c1`, portalUrl: "https://crm.example.test/learn/calm-kids/c/c1", group: { portalUrl: "https://crm.example.test/learn/calm-kids/community/g1" } });
    expect(await setup("admin")("list_communities")({})).toEqual([{ id: "k1", name: "Inner Circle", portalId: SUB, portalUrl: `https://crm.example.test/learn/${SUB}/community/k1` }]);
  });

  it("is admin-only and needs the module, like the app", async () => {
    await expect(setup("user")("create_course")({ title: "X" })).rejects.toThrow("Only admins can change courses.");
    await expect(setup("user")("create_community")({ name: "X" })).rejects.toThrow("Only admins can change the community settings.");
    await expect(setup("admin", ["courses"])("create_community")({ name: "X" })).rejects.toThrow("isn't turned on for you");
    expect(calls).toEqual([]);
  });
});

describe("MCP assignment review tools", () => {
  beforeEach(() => {
    calls.length = 0;
    course = { id: COURSE, title: "Course", status: "published", description: null, coverImageUrl: null, modules: [], lessons: [], group: null };
  });

  it("lists answers (optionally waiting ones) with the Assignments tab link", async () => {
    const out = (await setup("user")("list_assignment_submissions")({ course_id: COURSE, status: "submitted" })) as { submissions: { id: string; files: unknown[] }[]; url: string };
    expect(out.submissions.map((s) => s.id)).toEqual(["s1"]);
    // Files by name, size and type; their storage paths stay out (the team downloads them in the app).
    expect(out.submissions[0]!.files).toEqual([{ name: "Plan.pdf", size: 1200, type: "application/pdf" }]);
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/learning/courses/${COURSE}?tab=assignments`);
    await expect(setup("user")("list_assignment_submissions")({ course_id: SUB })).rejects.toThrow(/No course/);
    await expect(setup("user", ["community"])("list_assignment_submissions")({ course_id: COURSE })).rejects.toThrow(/isn't turned on/);
  });

  it("approves or asks for changes", async () => {
    await setup("admin")("review_assignment")({ submission_id: "11111111-1111-4111-8111-111111111111", decision: "changes", feedback: "Add an example" });
    expect(calls[0]).toEqual(["review", SUB, "11111111-1111-4111-8111-111111111111", { status: "changes", feedback: "Add an example" }]);
  });
});

describe("MCP course progress", () => {
  beforeEach(() => {
    course = { id: COURSE, title: "Course", status: "published", description: null, coverImageUrl: null, modules: [], lessons: [], group: null };
  });

  it("returns progress, drop-off per lesson and quiz results with the Progress tab link", async () => {
    const out = (await setup("user")("get_course_progress")({ course_id: COURSE })) as { average: number; lessons: unknown[]; quizResults: { best: number }[]; url: string };
    expect(out.average).toBe(0.417);
    expect(out.lessons).toHaveLength(1);
    expect(out.quizResults[0]!.best).toBe(80);
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/learning/courses/${COURSE}?tab=progress`);
    await expect(setup("user")("get_course_progress")({ course_id: SUB })).rejects.toThrow(/No course/);
  });
});

describe("MCP lesson comment tools", () => {
  beforeEach(() => {
    calls.length = 0;
    course = { id: COURSE, title: "Course", status: "published", description: null, coverImageUrl: null, modules: [], lessons: [], group: null };
  });

  it("lists a course's comments with the Comments tab link, replies and deletes", async () => {
    const out = (await setup("user")("list_lesson_comments")({ course_id: COURSE })) as { threads: { id: string }[]; url: string };
    expect(out.threads.map((t) => t.id)).toEqual(["t1"]);
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/learning/courses/${COURSE}?tab=comments`);
    await expect(setup("user")("list_lesson_comments")({ course_id: SUB })).rejects.toThrow(/No course/);
    expect(await setup("user")("reply_lesson_comment")({ comment_id: "t1", text: "Thanks!" })).toEqual({ id: "r1" });
    await setup("user")("delete_lesson_comment")({ comment_id: "t1" });
    expect(calls).toEqual([["reply", SUB, "t1", "Thanks!"], ["deleteComment", SUB, "t1"]]);
    await expect(setup("user", ["community"])("reply_lesson_comment")({ comment_id: "t1", text: "x" })).rejects.toThrow(/isn't turned on/);
  });
});
