"use server";

import {
  answerQuestion,
  createEvergreenCopy,
  createWebinar,
  deleteWebinar,
  disconnectYouTube,
  liveAttendees,
  liveConsole,
  runHostAction,
  updateWebinar,
  UserFacingError,
  zonedLocalToIso,
  type HostAction,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (sub: string, id?: string) => `/s/${sub}/webinars${id ? `/${id}` : ""}`;

export async function createWebinarAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(sub, "webinars");
    id = await asUser((tx) => createWebinar(tx, { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId }, formText(form, "title")));
  });
  if (state?.error) return state;
  redirect(path(sub, id));
}

export type WebinarForm = Omit<Parameters<typeof updateWebinar>[3], "startsAt"> & { startsAtLocal: string };

/** Saves the whole webinar (settings, schedule, room, moments) from the editor. */
export async function saveWebinarAction(sub: string, id: string, input: WebinarForm): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(sub, "webinars");
    const { startsAtLocal, ...rest } = input;
    const tz = rest.timezone || "Asia/Kolkata";
    await asUser((tx) => updateWebinar(tx, sub, id, { ...rest, timezone: tz, startsAt: rest.kind === "live" && startsAtLocal ? zonedLocalToIso(startsAtLocal, tz) : null }));
    revalidatePath(path(sub, id));
    return null;
  });
}

export async function answerQuestionAction(sub: string, webinarId: string, questionId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(sub, "webinars");
    const hide = formText(form, "hide");
    await asUser((tx) => answerQuestion(tx, sub, questionId, hide ? { hidden: hide === "1" } : { answer: formText(form, "answer") }, ctx.userId));
    revalidatePath(path(sub, webinarId));
    return { message: hide ? "Updated." : "Answer sent. The attendee sees it in the room." };
  });
}

export async function deleteWebinarAction(sub: string, id: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await requireModule(sub, "webinars");
    await asUser((tx) => deleteWebinar(tx, sub, id));
  });
  if (state?.error) return state;
  redirect(path(sub));
}

/** The host console's data (polled every few seconds while it's open). */
export async function liveConsoleAction(sub: string, id: string) {
  return runDataAction(async () => {
    await requireModule(sub, "webinars");
    return asUser(async (tx) => {
      const c = await liveConsole(tx, sub, id);
      if (!c) return null;
      const { webinar, ...rest } = c;
      return { ...rest, title: webinar.title, videoUrl: webinar.videoUrl, startsAt: webinar.startsAt?.toISOString() ?? null, attendees: await liveAttendees(tx, id) };
    });
  });
}

/** A host console action. */
export async function hostAction(sub: string, id: string, action: HostAction): Promise<DataResult<string | null>> {
  return runDataAction(async () => {
    const ctx = await requireModule(sub, "webinars");
    await asUser((tx) => runHostAction(tx, { subAccountId: sub, userId: ctx.userId }, id, action));
    return null;
  });
}

/** Removes a YouTube sign-in saved by the old "Connect YouTube" (deleted here, revoked at Google). */
export async function disconnectYouTubeAction(sub: string, id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "webinars");
    await asUser((tx) => disconnectYouTube(tx, sub));
    revalidatePath(path(sub, id));
    return { message: "The old YouTube connection is removed." };
  });
}

export async function evergreenCopyAction(sub: string, id: string, _: ActionState): Promise<ActionState> {
  let copy = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(sub, "webinars");
    copy = await asUser((tx) => createEvergreenCopy(tx, { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId }, id));
  });
  if (state?.error) return state;
  redirect(path(sub, copy));
}
