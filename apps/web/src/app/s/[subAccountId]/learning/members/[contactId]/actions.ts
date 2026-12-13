"use server";

import { teamLessonProgress, teamResetCourse, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { asUser } from "@/lib/session";
import { requireLearning } from "../../access";

// Member detail's team actions (docs/COURSES.md "Member detail"): app.team_lesson_progress and app.team_reset_course
// check "Edit courses and give access", write the audit log and add a contact note.

const pages = (sub: string, contactId: string) => [`/s/${sub}/learning/members/${contactId}`, `/s/${sub}/learning/members`, `/s/${sub}/contacts/${contactId}`];

export async function lessonProgressAction(sub: string, contactId: string, lessonId: string, action: "complete" | "reset", _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireLearning(sub);
    const ok = await asUser((tx) => teamLessonProgress(tx, sub, contactId, lessonId, action));
    if (!ok) throw new UserFacingError("They don't have this course now.");
    for (const p of pages(sub, contactId)) revalidatePath(p);
    return { message: action === "complete" ? "Lesson marked complete" : "Lesson reset" };
  });
}

export async function resetCourseAction(sub: string, contactId: string, courseId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireLearning(sub);
    const n = await asUser((tx) => teamResetCourse(tx, sub, contactId, courseId));
    if (n == null) throw new UserFacingError("They don't have this course now.");
    for (const p of pages(sub, contactId)) revalidatePath(p);
    return { message: `Course reset (${n} completed ${n === 1 ? "lesson" : "lessons"} cleared)` };
  });
}
