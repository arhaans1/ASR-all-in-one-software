"use server";

import {
  callClientByVoice, deleteVoiceMeetingType, deleteVoiceSchedule, saveVoiceMeetingType, saveVoiceSchedule, sendCallAlert, setVoiceScheduleOn, UserFacingError, zonedTimeToUtc,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

/**
 * Calls the voice Account Manager makes, and the meetings it can book (docs/VOICE-AGENT.md). As the signed-in person:
 * the database decides who may (app.voice_call_client, and RLS on the two tables).
 */

const id = (v: string) => {
  if (!z.uuid().safeParse(v).success) throw new UserFacingError("That isn't there any more.");
  return v;
};
const orNull = (v: string) => v || null;
const hub = (agencyId: string) => `/agency/${agencyId}/chat`;
const number = (v: string) => (v ? Number(v) : null);

export async function voiceCallClientAction(agencyId: string, subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const callId = await asUser((tx) => callClientByVoice(tx, { subAccountId: id(subAccountId), userId: orNull(formText(form, "person")), purpose: formText(form, "purpose") }));
    after(() => sendCallAlert((fn) => withService(getDatabase(), fn), "voice", callId).then(() => undefined));
    revalidatePath(hub(agencyId));
    return { message: "Calling now. The call shows up here." };
  });
}

export async function saveVoiceScheduleAction(agencyId: string, subAccountId: string, scheduleId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const kind = formText(form, "kind") as "weekly" | "before_meeting" | "once";
    const timezone = formText(form, "timezone");
    const [date, time] = formText(form, "at").split("T");
    await asUser((tx, user) =>
      saveVoiceSchedule(
        tx,
        { agencyId, subAccountId: id(subAccountId), userId: user.sub },
        {
          kind, timezone, userId: orNull(formText(form, "person")), purpose: formText(form, "purpose"),
          days: form.getAll("days").map(String) as never, atTime: orNull(formText(form, "atTime")), minutesBefore: number(formText(form, "minutesBefore")),
          at: kind === "once" && date && time ? zonedTimeToUtc(date, time.slice(0, 5), timezone).toISOString() : null,
        },
        scheduleId && id(scheduleId),
      ),
    );
    revalidatePath(hub(agencyId));
    return { message: "Saved." };
  });
}
export async function setVoiceScheduleOnAction(agencyId: string, subAccountId: string, scheduleId: string, on: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => setVoiceScheduleOn(tx, id(subAccountId), id(scheduleId), on));
    revalidatePath(hub(agencyId));
  });
}
export async function deleteVoiceScheduleAction(agencyId: string, subAccountId: string, scheduleId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => deleteVoiceSchedule(tx, id(subAccountId), id(scheduleId)));
    revalidatePath(hub(agencyId));
  });
}

export async function saveVoiceMeetingTypeAction(agencyId: string, typeId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "ai_settings");
    await asUser((tx, user) =>
      saveVoiceMeetingType(
        tx,
        { agencyId, userId: user.sub },
        {
          name: formText(form, "name"), whenToUse: formText(form, "whenToUse"), minutes: Number(formText(form, "minutes")), memberIds: form.getAll("members").map(String),
          days: form.getAll("days").map(String) as never, fromTime: formText(form, "fromTime"), toTime: formText(form, "toTime"), timezone: formText(form, "timezone"),
        },
        typeId && id(typeId),
      ),
    );
    revalidatePath(`/agency/${agencyId}/ai/agents`);
    return { message: "Saved." };
  });
}
export async function deleteVoiceMeetingTypeAction(agencyId: string, typeId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "ai_settings");
    await asUser((tx) => deleteVoiceMeetingType(tx, agencyId, id(typeId)));
    revalidatePath(`/agency/${agencyId}/ai/agents`);
  });
}
