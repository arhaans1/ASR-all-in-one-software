"use server";

import { setGroupCourse } from "@asr/core";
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
    const mode = formText(form, "mode");
    const level = formText(form, "level");
    await asUser((tx) =>
      setGroupCourse(tx, { agencyId: ctx.agency.id, subAccountId: sub }, {
        communityId,
        courseId,
        mode: mode === "included" || mode === "level" || mode === "paid" ? mode : null,
        level: level ? Number(level) : null,
      }),
    );
    revalidatePath(`/s/${sub}/learning/community/${communityId}`);
    revalidatePath(`/s/${sub}/learning/courses/${courseId}`);
    return {
      message:
        mode === "included"
          ? "Saved. Everyone in the group has the course now, and people who join later get it too."
          : mode === "level"
            ? "Saved. The group's members can unlock it from that level."
            : mode === "paid"
              ? "Saved. The group shows it with its price."
              : "Saved. The group no longer gives this course; anyone who had it only through the group lost it.",
    };
  });
}
