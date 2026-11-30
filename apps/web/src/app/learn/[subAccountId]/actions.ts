"use server";

import { sendStudentLink, setLessonDone } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requestOrigin, type ActionState } from "@/lib/actions";
import { currentStudent, LEARN_COOKIE } from "@/lib/learn";

const recent = new Map<string, number[]>();

export async function requestLinkAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const email = String(form.get("email") ?? "").trim();
  const ip = ((await headers()).get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  const key = `${subAccountId}:${ip}`;
  const hits = (recent.get(key) ?? []).filter((t) => Date.now() - t < 600_000);
  if (hits.length >= 5) return { error: "Too many requests. Please try again in a few minutes." };
  recent.set(key, [...hits, Date.now()]);
  if (recent.size > 5000) recent.clear();
  try {
    const origin = await requestOrigin();
    await withService(getDatabase(), (tx) => sendStudentLink(tx, subAccountId, email, origin));
  } catch (error) {
    console.error("student link failed", error);
  }
  return { ok: true, message: "If that email has access, a sign-in link is on its way. Check your inbox (and spam)." };
}

export async function setLessonDoneAction(subAccountId: string, courseId: string, lessonId: string, done: boolean): Promise<void> {
  const contactId = await currentStudent(subAccountId);
  if (!contactId) redirect(`/learn/${subAccountId}`);
  await withService(getDatabase(), (tx) => setLessonDone(tx, subAccountId, contactId, lessonId, done));
  revalidatePath(`/learn/${subAccountId}/c/${courseId}`);
}

export async function signOutAction(subAccountId: string): Promise<void> {
  (await cookies()).delete({ name: LEARN_COOKIE, path: `/learn/${subAccountId}` });
  redirect(`/learn/${subAccountId}`);
}
