/**
 * "Build with AI" on the Courses page (GHL's course AI builder): the person describes the course; their own AI key
 * (Claude, ChatGPT, Grok or OpenRouter, billed to the client) drafts the title, description, modules and lessons with
 * short lesson notes, and it's saved as a draft course for the person to add videos to and publish.
 * Docs: docs/COURSES.md "Build with AI".
 */
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { createAiClient, type AiClient, type AiCredential } from "./ai";
import { addLesson, addModule, createCourse, getCourse, updateCourse, updateLesson, updateModule } from "./courses";
import { isPermissionDenied, UserFacingError } from "./errors";
import { prepareAiRequest, recordAiUsage, type BrandContext } from "./page-ai";

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
/** `portalId`: the portal (community) the course goes in (docs/MULTI-PORTAL.md); left out, the account's first. */
type Scope = { agencyId: string; subAccountId: string; userId: string; portalId?: string };
export type CourseAiDeps = { ai?: (credential: AiCredential) => AiClient };

export const COURSE_AI_MAX = { modules: 10, lessons: 50 };

export const courseAiInput = z.object({
  description: z.string().trim().min(10, "Describe the course in a sentence or two").max(3000, "Keep the description under 3,000 characters"),
});

/** The instructions (exported for tests). */
export function courseAiPrompt(brand: BrandContext, description: string) {
  const system = `You plan online courses for ${brand.businessName}, a coach or small business (often in India), in a course portal. You return one course outline as JSON.

Known facts about the business (the only facts you may use):
${brand.facts.length ? brand.facts.map((f) => `- ${f.name}: ${f.value}`).join("\n") : "(none given)"}

How to plan:
- A clear promise: a "title" that says the result (under 80 characters) and a "description" of two to four short sentences: who it's for, what they'll be able to do, how it's taught.
- Modules in the order a student learns (usually 3 to 6, at most ${COURSE_AI_MAX.modules}); each has 2 to 6 lessons (at most ${COURSE_AI_MAX.lessons} lessons in all). Start with a short welcome / how to use the course lesson, end with next steps.
- Each lesson has a short, specific "title" and "notes": plain text the coach records from and students read under the video: the goal in one line, then 3 to 6 talking points as lines starting "- ", then one action for the student starting "Action: ". No markdown headings.
- Plain words, warm and practical. Never invent prices, statistics, testimonials, dates or links; where one is needed write a placeholder in square brackets, e.g. "[add your story]".
- Write in the language the description is written in.
- "summary": one or two plain sentences on the outline and what the coach should add (videos, their own examples).`;
  return { system, prompt: `Plan this course: ${description}` };
}

const aiSchema = z.object({
  title: z.string().max(300),
  description: z.string().max(5000),
  summary: z.string().max(2000),
  modules: z.array(z.object({ title: z.string().max(300), lessons: z.array(z.object({ title: z.string().max(300), notes: z.string().max(8000) })).max(30) })).max(30),
});
type AiCourse = z.infer<typeof aiSchema>;

/** Trims and checks the outline; throws a UserFacingError naming the problem (fed back to the AI once). */
export function checkAiCourse(c: AiCourse) {
  const title = c.title.trim().slice(0, 200);
  if (!title) throw new UserFacingError("The course has no title.");
  const modules = c.modules
    .map((m) => ({ title: m.title.trim().slice(0, 200), lessons: m.lessons.map((l) => ({ title: l.title.trim().slice(0, 200), notes: l.notes.trim().slice(0, 8000) })).filter((l) => l.title) }))
    .filter((m) => m.title);
  if (!modules.length) throw new UserFacingError("The course has no modules.");
  if (modules.length > COURSE_AI_MAX.modules) throw new UserFacingError(`Use at most ${COURSE_AI_MAX.modules} modules.`);
  const empty = modules.find((m) => !m.lessons.length);
  if (empty) throw new UserFacingError(`Module "${empty.title}" has no lessons.`);
  const lessons = modules.reduce((n, m) => n + m.lessons.length, 0);
  if (lessons > COURSE_AI_MAX.lessons) throw new UserFacingError(`Use at most ${COURSE_AI_MAX.lessons} lessons in all (this has ${lessons}).`);
  return { title, description: c.description.trim().slice(0, 3000), modules };
}

/**
 * Plans a course from a description: checks the plan's AI limit and loads the client's key (as the person), asks their
 * AI (outside any transaction; once more with the problem if the outline doesn't pass the checks), records the usage,
 * then saves it as a draft course with its modules and lessons.
 */
export async function buildCourseWithAi(run: Runner, scope: Scope, raw: z.input<typeof courseAiInput>, deps: CourseAiDeps = {}) {
  const input = courseAiInput.parse(raw);
  const { credential, brand } = await run(async (tx) => {
    try {
      return await prepareAiRequest(tx, scope);
    } catch (error) {
      if (isPermissionDenied(error)) throw new UserFacingError("Building with AI uses the account's AI key, which needs access to Funnels & Websites. Ask an admin.");
      throw error;
    }
  });
  const ai = deps.ai ? deps.ai(credential) : createAiClient(credential);
  const { system, prompt } = courseAiPrompt(brand, input.description);
  let tokens = { inputTokens: 0, outputTokens: 0 };
  let answer: AiCourse | null = null;
  let checked: ReturnType<typeof checkAiCourse> | null = null;
  let problem = "";
  for (let attempt = 0; attempt < 2 && !checked; attempt++) {
    const ask = attempt === 0 ? prompt : `${prompt}\n\nYour last outline had a problem: ${problem}\nReturn the whole outline again, fixed.`;
    const out: { data: AiCourse; inputTokens: number; outputTokens: number } = await ai.generate({ system, prompt: ask, schema: aiSchema, name: "course" });
    tokens = { inputTokens: tokens.inputTokens + out.inputTokens, outputTokens: tokens.outputTokens + out.outputTokens };
    answer = out.data;
    try {
      checked = checkAiCourse(answer);
    } catch (error) {
      if (!(error instanceof UserFacingError)) throw error;
      problem = error.message;
    }
  }
  await run((tx) => recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "course_builder", ...tokens }));
  if (!checked || !answer) throw new UserFacingError(`The AI's outline didn't pass the checks (${problem}). Try again, or describe it more simply.`);
  const c = checked;
  const id = await run(async (tx) => {
    const courseId = await createCourse(tx, scope, c.title);
    await updateCourse(tx, scope.subAccountId, courseId, { title: c.title, description: c.description, coverImageUrl: "", status: "draft" });
    const t = { agencyId: scope.agencyId, subAccountId: scope.subAccountId };
    // A new course starts with an empty "Module 1": it becomes the first module.
    const starter = (await getCourse(tx, scope.subAccountId, courseId))!.modules[0]!;
    for (const [i, m] of c.modules.entries()) {
      let moduleId = starter.id;
      if (i === 0) await updateModule(tx, scope.subAccountId, starter.id, { title: m.title, dripDays: 0 });
      else {
        await addModule(tx, t, courseId, m.title);
        moduleId = (await getCourse(tx, scope.subAccountId, courseId))!.modules.at(-1)!.id;
      }
      for (const l of m.lessons) {
        const lessonId = await addLesson(tx, t, courseId, moduleId, l.title);
        if (l.notes) await updateLesson(tx, scope.subAccountId, lessonId, { title: l.title, videoUrl: "", body: l.notes, attachments: [] });
      }
    }
    return courseId;
  });
  return { id, title: c.title, summary: answer.summary.trim().slice(0, 600), modules: c.modules.length, lessons: c.modules.reduce((n, m) => n + m.lessons.length, 0) };
}
