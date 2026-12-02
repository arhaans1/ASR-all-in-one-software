"use server";

import {
  createCalendar,
  deleteCalendar,
  disconnectCalendar,
  pushAppointment,
  setAppointmentStatus,
  setCalendarStatus,
  updateCalendar,
  updateCalendarNotifications,
  saveCalendarTeam,
  type AppointmentStatus,
  type CalendarInput,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const base = (subAccountId: string) => `/s/${subAccountId}/calendars`;

export async function createCalendarAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "calendars");
    id = await asUser((tx) => createCalendar(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId, timezone: ctx.subAccount.timezone }, formText(form, "name")));
  });
  if (state?.error) return state;
  redirect(`${base(subAccountId)}/${id}`);
}

export async function saveCalendarAction(subAccountId: string, calendarId: string, data: CalendarInput): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "calendars");
    await asUser((tx) => updateCalendar(tx, subAccountId, calendarId, data));
    revalidatePath(base(subAccountId));
    return null;
  });
}

export async function setCalendarStatusAction(subAccountId: string, calendarId: string, status: "active" | "paused"): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "calendars");
    await asUser((tx) => setCalendarStatus(tx, subAccountId, calendarId, status));
    revalidatePath(base(subAccountId));
    return null;
  });
}

export async function deleteCalendarAction(subAccountId: string, calendarId: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await requireModule(subAccountId, "calendars");
    await asUser((tx) => deleteCalendar(tx, subAccountId, calendarId));
  });
  if (state?.error) return state;
  revalidatePath(base(subAccountId));
  redirect(base(subAccountId));
}

export async function setAppointmentStatusAction(subAccountId: string, appointmentId: string, status: AppointmentStatus): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "calendars");
    await asUser((tx) => setAppointmentStatus(tx, subAccountId, appointmentId, status));
    // Keep the connected Google / Outlook calendar in step (adds or removes the event).
    await withService(getDatabase(), (tx) => pushAppointment(tx, appointmentId));
    revalidatePath(base(subAccountId));
    return null;
  });
}

export async function disconnectCalendarSyncAction(subAccountId: string, calendarId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "calendars");
    await asUser((tx) => disconnectCalendar(tx, subAccountId, calendarId));
    revalidatePath(`${base(subAccountId)}/${calendarId}`);
    return { message: "Calendar disconnected." };
  });
}

export async function saveNotificationsAction(subAccountId: string, calendarId: string, data: unknown): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "calendars");
    await asUser((tx) => updateCalendarNotifications(tx, subAccountId, calendarId, data));
    revalidatePath(`${base(subAccountId)}/${calendarId}`);
    return null;
  });
}

export async function saveCalendarTeamAction(subAccountId: string, calendarId: string, data: unknown): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "calendars");
    await asUser((tx) => saveCalendarTeam(tx, { agencyId: ctx.agency.id, subAccountId }, calendarId, data as never));
    revalidatePath(`${base(subAccountId)}/${calendarId}`);
    return null;
  });
}
