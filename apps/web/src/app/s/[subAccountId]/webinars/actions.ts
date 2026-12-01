"use server";

import { answerQuestion, createWebinar, deleteWebinar, updateWebinar } from "@asr/core";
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
