"use server";

import { GROUP_COURSE_RULES, setGroupCourse, type GroupCourseRule } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser } from "@/lib/session";
import { requireLearning } from "./access";

/** "Courses in this group" (docs/COURSES.md "Courses in a group"), from a group's settings or a course's. */
export async function setGroupCourseAction(sub: string, communityId: string, courseId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return save(sub, communityId, courseId, form);
}

/** The "Add" row: the group or the course is fixed by the page, the other one is picked. */
export async function addGroupCourseAction(sub: string, fixed: { communityId?: string; courseId?: string }, _: ActionState, form: FormData): Promise<ActionState> {
  const pick = formText(form, "pick");
  if (!pick) return { error: fixed.communityId ? "Pick a course." : "Pick a group." };
  if (!formText(form, "mode")) return { error: "Pick how the group gives it." };
  return save(sub, fixed.communityId ?? pick, fixed.courseId ?? pick, form);
}

async function save(sub: string, communityId: string, courseId: string, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireLearning(sub);
    const mode = GROUP_COURSE_RULES.find((m): m is GroupCourseRule => m === formText(form, "mode")) ?? null;
    const level = formText(form, "level");
    const days = formText(form, "afterDays");
    await asUser((tx) =>
      setGroupCourse(tx, { agencyId: ctx.agency.id, subAccountId: sub }, {
        communityId,
        courseId,
        mode,
        level: level ? Number(level) : null,
        afterDays: days ? Number(days) : null,
        opensOn: formText(form, "opensOn") || null,
      }),
    );
    revalidatePath(`/s/${sub}/learning/community/${communityId}`);
    revalidatePath(`/s/${sub}/learning/courses/${courseId}`);
    return {
      message:
        mode === "included"
          ? "Saved. Everyone in the group has the course now, and people who join later get it too."
          : mode === "after_days"
            ? "Saved. Members get the course that many days after joining the group (anyone already past it has it now)."
            : mode === "on_date"
              ? "Saved. Everyone in the group gets the course on that date."
              : mode === "level"
            ? "Saved. The group's members can unlock it from that level."
            : mode === "paid"
              ? "Saved. The group shows it with its price."
              : "Saved. The group no longer gives this course; anyone who had it only through the group lost it.",
    };
  });
}
