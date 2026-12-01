"use server";

import {
  answerQuestion,
  createEvergreenCopy,
  createWebinar,
  createYouTubeLive,
  deleteWebinar,
  disconnectYouTube,
  getWebinar,
  liveAttendees,
  liveConsole,
  parseYouTubeLive,
  runHostAction,
  transitionYouTubeLive,
  updateWebinar,
  UserFacingError,
  youtubeConnection,
  youtubeLiveDetails,
  youtubeStreamStatus,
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
    await asUser((tx) => updateWebinar(tx, sub, id, { ...rest, timezone: tz, startsAt: rest.kind === "live" && startsAtLocal ? localToIso(startsAtLocal, tz) : null }));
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

/** "2026-12-10T19:00" in the webinar's time zone → ISO instant. */
function localToIso(local: string, tz: string) {
  const [d, t] = local.split("T");
  const guess = new Date(`${d}T${t}:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(guess).map((p) => [p.type, p.value]));
  const asIfUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!);
  return new Date(guess.getTime() - (asIfUtc - guess.getTime())).toISOString();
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

/** A host console action. Going live / ending also switches the YouTube broadcast when it was made here (best effort: returns a warning). */
export async function hostAction(sub: string, id: string, action: HostAction): Promise<DataResult<string | null>> {
  return runDataAction(async () => {
    const ctx = await requireModule(sub, "webinars");
    await asUser((tx) => runHostAction(tx, { subAccountId: sub, userId: ctx.userId }, id, action));
    if (action.op !== "start" && action.op !== "end") return null;
    return asUser(async (tx) => {
      const w = await getWebinar(tx, sub, id);
      const live = parseYouTubeLive(w?.youtube);
      if (!live || !(await youtubeConnection(tx, sub))) return null;
      try {
        await transitionYouTubeLive(tx, sub, live, action.op === "start" ? "live" : "complete");
        return null;
      } catch (error) {
        return `The webinar is ${action.op === "start" ? "live in your room" : "ended"}, but YouTube said: ${error instanceof UserFacingError ? error.message : "something went wrong"}${action.op === "start" ? " You can also press Go Live in YouTube Studio." : ""}`;
      }
    });
  });
}

/** The webinar's YouTube live stream details and whether YouTube is receiving the encoder. */
export async function youtubeStatusAction(sub: string, id: string) {
  return runDataAction(async () => {
    const ctx = await requireModule(sub, "webinars");
    if (ctx.level === "user") return null;
    return asUser(async (tx) => {
      const w = await getWebinar(tx, sub, id);
      const live = parseYouTubeLive(w?.youtube);
      const conn = await youtubeConnection(tx, sub);
      if (!live) return { connected: Boolean(conn), channel: conn?.channelTitle ?? null, live: null, status: null };
      const status = conn ? await youtubeStreamStatus(tx, sub, live).catch(() => null) : null;
      return { connected: Boolean(conn), channel: conn?.channelTitle ?? null, live: youtubeLiveDetails(live), status };
    });
  });
}

export async function createYouTubeLiveAction(sub: string, id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "webinars");
    await asUser((tx) => createYouTubeLive(tx, sub, id));
    revalidatePath(path(sub, id));
    return { message: "Your YouTube live stream is ready. The stream link is filled in." };
  });
}

export async function disconnectYouTubeAction(sub: string, id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "webinars");
    await asUser((tx) => disconnectYouTube(tx, sub));
    revalidatePath(path(sub, id));
    return { message: "YouTube disconnected." };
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
