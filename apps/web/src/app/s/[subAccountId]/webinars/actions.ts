"use server";

import { createWebinar, deleteWebinar, updateWebinar } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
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

export async function updateWebinarAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "webinars");
    const kind = formText(form, "kind") === "live" ? "live" : "evergreen";
    const startsLocal = formText(form, "startsAt");
    const tz = formText(form, "timezone") || "Asia/Kolkata";
    await asUser((tx) =>
      updateWebinar(tx, sub, id, {
        title: formText(form, "title"),
        description: formText(form, "description"),
        kind,
        status: formText(form, "status") === "published" ? "published" : "draft",
        videoUrl: formText(form, "videoUrl"),
        durationMinutes: Number(formText(form, "durationMinutes") || 60),
        timezone: tz,
        startsAt: kind === "live" && startsLocal ? localToIso(startsLocal, tz) : null,
        dailyTimes: formText(form, "dailyTimes").split(/[,\s]+/).filter(Boolean),
        offerLabel: formText(form, "offerLabel"),
        offerUrl: formText(form, "offerUrl"),
        offerAtMinute: Number(formText(form, "offerAtMinute") || 0),
        replayHours: Number(formText(form, "replayHours") || 24),
        tags: formText(form, "tags").split(",").map((t) => t.trim()).filter(Boolean),
      }),
    );
    revalidatePath(path(sub, id));
    return { message: "Webinar saved." };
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
