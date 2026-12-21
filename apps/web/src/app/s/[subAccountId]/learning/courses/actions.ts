"use server";

import type { Assignment, Quiz } from "@asr/core";
import {
  createAiClient,
  prepareAiRequest,
  recordAiUsage,
  writeQuizQuestions,
  type QuizQuestion,
  addLesson,
  duplicateLesson,
  importLesson,
  reorderCourse,
  addModule,
  buildCourseWithAi,
  createCourse,
  deleteCourse,
  deleteLesson,
  deleteLessonComment,
  deleteModule,
  duplicateCourse,
  enrollByEmail,
  moveItem,
  replyToLessonComment,
  reviewAssignment,
  setBundleCourses,
  setCourseUnlockLevel,
  makeCoursePrivate,
  setEnrollmentStatus,
  updateCourse,
  updateLesson,
  updateModule,
  UserFacingError,
  canManage,
  coursePortalId,
  moveCourseToPortal,
} from "@asr/core";
import { vimeoThumbnail, youtubeThumbnail } from "@asr/core/course-video";
import type { LessonAttachment } from "@asr/core/lesson-images";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { formText, requestOrigin, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { startPortalPreview } from "@/lib/learn-preview";
import { emailPortalLink } from "@/lib/portal-link";
import { learningPortals, portalPickCookie } from "@/lib/learning-portal";
import { asUser, requireModule } from "@/lib/session";

const path = (sub: string, id?: string) => `/s/${sub}/learning/courses${id ? `/${id}` : ""}`;
async function scope(sub: string) {
  const ctx = await requireModule(sub, "courses");
  // New courses go in the community being worked on (docs/MULTI-PORTAL.md "In the CRM").
  const { portal } = await learningPortals(sub);
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId, portalId: portal.id };
}

/**
 * "Use the video's thumbnail" (docs/COURSES.md "Lesson thumbnails"): a YouTube video's own image, or a Vimeo video's from its
 * public oEmbed. Nothing is saved here: the lesson form fills its thumbnail box.
 */
export async function videoThumbnailAction(sub: string, videoUrl: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await scope(sub);
    const url = String(videoUrl).slice(0, 1000);
    const found = youtubeThumbnail(url) ?? (await vimeoThumbnail(url));
    if (!found) throw new UserFacingError("We couldn't get a thumbnail for this video. Upload one or pick one from your Library.");
    return found;
  }, "videoThumbnail");
}

/** "Write questions with AI" (docs/COURSES.md "Quizzes"): questions from the lesson's title and notes; nothing is saved here. */
export async function writeQuizQuestionsAction(sub: string, input: { title: string; notes: string; existing: string[] }): Promise<DataResult<QuizQuestion[]>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    const { credential } = await asUser((tx) => prepareAiRequest(tx, s));
    const ai = createAiClient(credential);
    const r = await writeQuizQuestions(ai, { title: String(input.title).slice(0, 300), notes: String(input.notes).slice(0, 20_000), count: 5, existing: input.existing.map(String).slice(0, 30) });
    await asUser((tx) => recordAiUsage(tx, s, { provider: ai.provider, model: ai.model, feature: "quiz_questions", ...r.usage }));
    return r.questions;
  }, "writeQuizQuestions");
}

export async function createCourseAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const s = await scope(sub);
    id = await asUser((tx) => createCourse(tx, s, formText(form, "title")));
  });
  if (state?.error) return state;
  redirect(path(sub, id));
}

/** "Duplicate" (docs/DUPLICATE.md): a draft copy of the course, opened straight away. */
export async function duplicateCourseAction(sub: string, courseId: string, _: ActionState): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const s = await scope(sub);
    id = await asUser((tx) => duplicateCourse(tx, s, courseId));
    revalidatePath(path(sub));
  });
  if (state?.error) return state;
  redirect(path(sub, id));
}

export async function updateCourseAction(sub: string, courseId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) =>
      updateCourse(tx, sub, courseId, {
        title: formText(form, "title"),
        description: formText(form, "description"),
        coverImageUrl: formText(form, "coverImageUrl"),
        status: formText(form, "status") === "published" ? "published" : "draft",
        certificateEnabled: form.get("certificateEnabled") === "on",
        certificateSigner: formText(form, "certificateSigner"),
        commentsEnabled: form.get("commentsEnabled") === "on",
        lessonsInOrder: form.get("lessonsInOrder") === "on",
        unlockEmails: form.get("unlockEmails") === "on",
        videoCompletion: (["manual", "auto", "required"] as const).find((v) => v === formText(form, "videoCompletion")) ?? "manual",
        completeAtPercent: formText(form, "completeAtPercent") ? Number(formText(form, "completeAtPercent")) : null,
      }),
    );
    revalidatePath(path(sub, courseId));
    return { message: "Course saved." };
  });
}

export async function deleteCourseAction(sub: string, courseId: string, _: ActionState, form?: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteCourse(tx, sub, courseId, { withGroup: form?.get("withGroup") === "on" }));
  });
  if (state?.error) return state;
  redirect(path(sub));
}

type Op =
  | { op: "addModule"; title: string }
  | { op: "updateModule"; id: string; title: string; dripDays: number; dripOn?: string | null; thumbnailUrl?: string }
  | { op: "deleteModule"; id: string }
  | { op: "move"; kind: "module" | "lesson"; id: string; direction: -1 | 1 }
  | { op: "addLesson"; moduleId: string; title: string }
  | { op: "updateLesson"; id: string; title: string; videoUrl: string; thumbnailUrl?: string; body: string; attachments: LessonAttachment[]; quiz?: Quiz | null; assignment?: Assignment | null; freePreview?: boolean }
  | { op: "deleteLesson"; id: string }
  | { op: "reorder"; layout: { id: string; lessons: string[] }[] }
  | { op: "duplicateLesson"; id: string }
  | { op: "importLesson"; moduleId: string; lessonId: string };

/** All content edits from the course builder. */
export async function courseContentAction(sub: string, courseId: string, op: Op): Promise<DataResult<string | null>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    const t = { agencyId: s.agencyId, subAccountId: sub };
    const result = await asUser(async (tx) => {
      switch (op.op) {
        case "addModule":
          await addModule(tx, t, courseId, op.title);
          return null;
        case "updateModule":
          await updateModule(tx, sub, op.id, op);
          return null;
        case "deleteModule":
          await deleteModule(tx, sub, op.id);
          return null;
        case "move":
          await moveItem(tx, sub, op.kind, op.id, op.direction);
          return null;
        case "addLesson":
          return addLesson(tx, t, courseId, op.moduleId, op.title);
        case "updateLesson":
          await updateLesson(tx, sub, op.id, op);
          return null;
        case "deleteLesson":
          await deleteLesson(tx, sub, op.id);
          return null;
        case "reorder":
          await reorderCourse(tx, sub, courseId, op.layout);
          return null;
        case "duplicateLesson":
          return duplicateLesson(tx, t, op.id);
        case "importLesson":
          return importLesson(tx, t, courseId, op.moduleId, op.lessonId);
      }
    });
    revalidatePath(path(sub, courseId));
    return result;
  });
}

export async function enrollAction(sub: string, courseId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const email = formText(form, "email");
    await asUser((tx) => enrollByEmail(tx, s, courseId, { email, name: formText(form, "name") }));
    revalidatePath(path(sub, courseId));
    if (form.get("invite") !== "on") return { message: "Student added. No email was sent: use \"Send sign-in link\" in the list when they're ready." };
    const r = await emailPortalLink(asUser, sub, email, { courseId }, { invite: true, origin: await requestOrigin() });
    return r.status === "sent" ? { message: r.message } : { error: r.message };
  });
}

/** "Preview" in the students list: the portal as this student sees the course, read only. */
export async function previewStudentAction(sub: string, courseId: string, contactId: string): Promise<void> {
  await scope(sub);
  const origin = await requestOrigin();
  // In the course's own community (docs/MULTI-PORTAL.md).
  const portalId = (await asUser((tx) => coursePortalId(tx, sub, courseId))) ?? sub;
  redirect(await startPortalPreview(sub, contactId, `/c/${courseId}`, `${path(sub, courseId)}?tab=students`, origin.startsWith("https:"), portalId));
}

/** "Send sign-in link" in the students list: a fresh 24-hour link, the same one the portal's sign-in form sends. */
export async function studentLinkAction(sub: string, courseId: string, email: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const r = await emailPortalLink(asUser, sub, email, { courseId }, { invite: false, origin: await requestOrigin() });
    return r.status === "sent" ? { message: r.message } : { error: r.message };
  });
}

export async function setEnrollmentAction(sub: string, courseId: string, enrollmentId: string, status: "active" | "revoked", _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => setEnrollmentStatus(tx, sub, enrollmentId, status));
    revalidatePath(path(sub, courseId));
  });
}

export async function replyCommentAction(sub: string, courseId: string, commentId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => replyToLessonComment(tx, s, commentId, formText(form, "body")));
    revalidatePath(path(sub, courseId));
    return { message: "Reply posted." };
  });
}

export async function deleteCommentAction(sub: string, courseId: string, commentId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteLessonComment(tx, sub, commentId));
    revalidatePath(path(sub, courseId));
  });
}

export async function setBundleAction(sub: string, courseId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const ids = form.getAll("courseIds").map(String);
    await asUser((tx) => setBundleCourses(tx, s, courseId, ids));
    revalidatePath(path(sub, courseId));
    revalidatePath(path(sub));
    return { message: ids.length ? "Bundle saved. Its students have the included courses now." : "This is a normal course again." };
  });
}

/** "Who gets this course" → community level (docs/COURSES.md "Who gets a course"). */
export async function setUnlockLevelAction(sub: string, courseId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const level = formText(form, "unlockLevel") ? Number(formText(form, "unlockLevel")) : null;
    await asUser((tx) => setCourseUnlockLevel(tx, sub, courseId, level));
    revalidatePath(path(sub, courseId));
    return { message: level ? `Saved. Members open the course themselves at level ${level}.` : "Saved. No community level opens the course." };
  });
}

/** "Make private": no group gives, shows or unlocks the course and no level opens it. */
export async function makePrivateAction(sub: string, courseId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => makeCoursePrivate(tx, sub, courseId));
    revalidatePath(path(sub, courseId));
    return { message: "The course is private: only people you add, buyers and automations get it." };
  });
}

/** The team's review of a student's assignment answer: approve (completes the lesson) or ask for changes. */
export async function reviewAssignmentAction(sub: string, courseId: string, submissionId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "courses");
    const status = formText(form, "status") === "approved" ? "approved" : "changes";
    await asUser((tx) => reviewAssignment(tx, sub, submissionId, { status, feedback: formText(form, "feedback") }));
    revalidatePath(path(sub, courseId));
  });
}

/** "Build with AI": a draft course outline from a description, with the account's own AI key (docs/COURSES.md "Build with AI"). */
export async function buildCourseWithAiAction(sub: string, input: { description: string }): Promise<DataResult<{ id: string; title: string; summary: string; modules: number; lessons: number }>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    const out = await buildCourseWithAi(asUser, s, input);
    revalidatePath(path(sub));
    return out;
  });
}

/**
 * Moves the course, with its group and its students, to another community (docs/MULTI-PORTAL.md "In the CRM"), and
 * switches the area to it so the course stays in view.
 */
export async function moveCourseAction(sub: string, courseId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(sub, "courses");
    if (!canManage(ctx.level)) throw new UserFacingError("Only account admins can move courses.");
    const portalId = formText(form, "portalId");
    const { moved } = await asUser((tx) => moveCourseToPortal(tx, { agencyId: ctx.agency.id, subAccountId: sub }, courseId, portalId));
    if (!moved) return { message: "It's already in that community." };
    (await cookies()).set(portalPickCookie(sub, portalId));
    revalidatePath(`/s/${sub}/learning`, "layout");
    return { message: "Moved. Its group and students are in that community now." };
  });
}
